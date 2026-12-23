import type { Readable, Writable } from "node:stream";
import type { JsonObject, JsonValue } from "../shared/jsonTypes.js";

export type JsonRpcId = string | number;

export type JsonRpcErrorObject = {
  code: number;
  message: string;
  data?: JsonValue;
};

export class AcpRpcError extends Error {
  readonly code: number;
  readonly data?: JsonValue;

  constructor(code: number, message: string, data?: JsonValue) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export class AcpTransportClosedError extends Error {
  constructor(message = "ACP transport closed") {
    super(message);
    this.name = "AcpTransportClosedError";
  }
}

export type IncomingNotification = {
  method: string;
  params: unknown;
};

export type IncomingRequest = {
  id: JsonRpcId;
  method: string;
  params: unknown;
};

export type IncomingRequestHandler = (
  req: IncomingRequest,
) => Promise<unknown>;

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
  signal?: AbortSignal;
};

export type JsonRpcTransportOptions = {
  input: Readable;
  output: Writable;
  defaultTimeoutMs?: number;
  onDiagnosticLine?: (line: string) => void;
};

/**
 * Bidirectional NDJSON JSON-RPC 2.0 transport over stdio streams.
 * Tolerates responses omitting `"jsonrpc": "2.0"` (e.g. Codex `app-server`).
 */
export class JsonRpcStdioTransport {
  private readonly input: Readable;
  private readonly output: Writable;
  private readonly defaultTimeoutMs: number;
  private readonly onDiagnosticLine: ((line: string) => void) | undefined;

  private nextId = 1;
  private buffer = "";
  private closed = false;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private readonly notificationListeners = new Set<(n: IncomingNotification) => void>();
  private readonly closeListeners = new Set<(reason?: string) => void>();
  private requestHandler: IncomingRequestHandler | null = null;

  constructor(options: JsonRpcTransportOptions) {
    this.input = options.input;
    this.output = options.output;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
    this.onDiagnosticLine = options.onDiagnosticLine;

    this.input.on("data", this.handleData);
    this.input.on("end", this.handleStreamEnd);
    this.input.on("error", this.handleStreamError);
    this.output.on("error", this.handleStreamError);
  }

  get isClosed(): boolean {
    return this.closed;
  }

  onNotification(listener: (n: IncomingNotification) => void): () => void {
    this.notificationListeners.add(listener);
    return () => {
      this.notificationListeners.delete(listener);
    };
  }

  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  setRequestHandler(handler: IncomingRequestHandler | null): void {
    this.requestHandler = handler;
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return;
    const payload: Record<string, unknown> = {
      jsonrpc: "2.0",
      method,
    };
    if (params !== undefined) payload.params = params;
    this.writeLine(payload);
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new AcpTransportClosedError());
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new Error(`ACP request "${method}" aborted`));
    }

    const id = this.nextId++;
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const entry: PendingRequest = {
        resolve: resolve as (v: unknown) => void,
        reject,
      };

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          cleanupAbort();
          reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        entry.timer.unref?.();
      }

      const cleanupAbort = () => {
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener("abort", entry.onAbort);
        }
      };

      if (options?.signal) {
        entry.signal = options.signal;
        entry.onAbort = () => {
          if (!this.pending.delete(id)) return;
          if (entry.timer) clearTimeout(entry.timer);
          cleanupAbort();
          reject(new Error(`ACP request "${method}" aborted`));
        };
        options.signal.addEventListener("abort", entry.onAbort, { once: true });
      }

      this.pending.set(id, entry);

      const payload: Record<string, unknown> = {
        jsonrpc: "2.0",
        id,
        method,
      };
      if (params !== undefined) payload.params = params;

      try {
        this.writeLine(payload);
      } catch (err) {
        this.pending.delete(id);
        if (entry.timer) clearTimeout(entry.timer);
        cleanupAbort();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(reason?: string): void {
    if (this.closed) return;
    this.closed = true;

    this.input.off("data", this.handleData);
    this.input.off("end", this.handleStreamEnd);
    this.input.off("error", this.handleStreamError);
    this.output.off("error", this.handleStreamError);

    const err = new AcpTransportClosedError(reason ?? "ACP transport closed");
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      entry.reject(err);
    }
    this.pending.clear();

    for (const listener of this.closeListeners) {
      try {
        listener(reason);
      } catch {
        // Ignore listener errors during close.
      }
    }
  }

  private writeLine(payload: Record<string, unknown>): void {
    const line = `${JSON.stringify(payload)}\n`;
    this.output.write(line, "utf8");
  }

  private readonly handleData = (chunk: Buffer | string): void => {
    if (this.closed) return;
    this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newlineIdx = this.buffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const rawLine = this.buffer.slice(0, newlineIdx).replace(/\r$/, "").trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (rawLine.length > 0) {
        this.processLine(rawLine);
      }
      newlineIdx = this.buffer.indexOf("\n");
    }
  };

  private readonly handleStreamEnd = (): void => {
    this.close("ACP stdout stream ended");
  };

  private readonly handleStreamError = (err: Error): void => {
    this.close(`ACP stream error: ${err.message}`);
  };

  private processLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.onDiagnosticLine?.(line);
      return;
    }

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.onDiagnosticLine?.(line);
      return;
    }

    const msg = parsed as Record<string, unknown>;
    const hasId =
      typeof msg.id === "number" || typeof msg.id === "string";
    const hasMethod = typeof msg.method === "string";

    // 1. Response to an outgoing request
    if (hasId && !hasMethod) {
      const id = msg.id as JsonRpcId;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (entry.timer) clearTimeout(entry.timer);
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>;
        const code = typeof errObj.code === "number" ? errObj.code : -32603;
        const message =
          typeof errObj.message === "string" ? errObj.message : "ACP RPC error";
        entry.reject(
          new AcpRpcError(code, message, errObj.data as JsonValue | undefined),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 2. Incoming reverse request from CLI agent (e.g. session/request_permission)
    if (hasId && hasMethod) {
      const id = msg.id as JsonRpcId;
      const method = msg.method as string;
      const params = msg.params;
      void this.handleIncomingRequest({ id, method, params });
      return;
    }

    // 3. Notification from CLI agent (e.g. session/update)
    if (hasMethod) {
      const notification: IncomingNotification = {
        method: msg.method as string,
        params: msg.params,
      };
      for (const listener of this.notificationListeners) {
        try {
          listener(notification);
        } catch {
          // Keep processing subsequent listeners.
        }
      }
      return;
    }

    this.onDiagnosticLine?.(line);
  }

  private async handleIncomingRequest(req: IncomingRequest): Promise<void> {
    if (!this.requestHandler) {
      this.sendErrorResponse(req.id, -32601, `Method not handled: ${req.method}`);
      return;
    }
    try {
      const result = await this.requestHandler(req);
      if (this.closed) return;
      this.writeLine({
        jsonrpc: "2.0",
        id: req.id,
        result: result === undefined ? null : (result as JsonObject | JsonValue),
      });
    } catch (err) {
      if (this.closed) return;
      if (err instanceof AcpRpcError) {
        this.sendErrorResponse(req.id, err.code, err.message, err.data);
      } else {
        this.sendErrorResponse(
          req.id,
          -32603,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  private sendErrorResponse(
    id: JsonRpcId,
    code: number,
    message: string,
    data?: JsonValue,
  ): void {
    const error: Record<string, unknown> = { code, message };
    if (data !== undefined) error.data = data;
    this.writeLine({ jsonrpc: "2.0", id, error });
  }
}
