import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  commandTouchesControlPlane,
  isPluginDataPathOutsideOwner,
  isProtectedControlPlanePath,
} from "../tools/policy/controlPlane.js";
import { listTools } from "../tools/registry.js";
import { parsePluginLlmCompleteRequest } from "./llmBridge.js";
import {
  PLUGIN_RPC_ERROR_CODES,
  normalizePluginDockBadgeCount,
  type PluginBrowserOpenRequest,
  type PluginBrowserOpenResult,
  type PluginBrowserSendSignalRequest,
  type PluginBrowserSendSignalResult,
  type PluginBrowserTabInfo,
  type PluginCallbackEvent,
  type PluginCocoContextHints,
  type PluginCocoEmitEventResult,
  type PluginCocoReplyHint,
  type PluginCocoWakeEvent,
  type PluginCocoWakeUrgency,
  type PluginHostEnvironment,
  type PluginLlmCompleteRequest,
  type PluginLlmCompleteResponse,
  type PluginLogEntry,
  type PluginLogLevel,
  type PluginOpenSurfaceRequest,
  type PluginPermission,
  type PluginPermissionDecision,
  type PluginRpcErrorCode,
  type PluginSessionCallbackResult,
  type PluginSetDockBadgeResult,
} from "./types.js";

const MAX_BODY_BYTES = 512 * 1024; // 512 KiB
const MAX_CALLBACK_PAYLOAD_BYTES = 64 * 1024; // 64 KiB
const MAX_CALLBACK_TEXT_LEN = 64 * 1024;
const MAX_CALLBACK_FIELD_LEN = 128;
const MAX_LOG_MESSAGE_LEN = 4 * 1024;
const MAX_LOG_EVENT_LEN = 64;
const MAX_LOG_DATA_BYTES = 16 * 1024; // 16 KiB

export class PluginRpcError extends Error {
  readonly code: PluginRpcErrorCode;

  constructor(code: PluginRpcErrorCode, message: string) {
    super(message);
    this.name = "PluginRpcError";
    this.code = code;
  }
}

export type PluginHostPermissionCheck = (
  pluginDir: string,
  permission: PluginPermission,
) => {
  declared: boolean;
  decision: PluginPermissionDecision;
  workspaceIds: string[];
};

export type PluginHostPorts = {
  isHeadless?: boolean;
  getEnvironment?: () => PluginHostEnvironment;
  writeLog?: (entry: PluginLogEntry) => void;
  getActiveWorkspaceId?: () => string | null;
  getActiveWorkspacePath?: () => string | null;
  getSessionWorkspaceId?: (sessionId: string) => string | null | undefined;
  readMemory?: (params: {
    pluginDir: string;
    scope: "user" | "project" | "all";
    workspaceId?: string;
  }) => Promise<unknown>;
  writeMemory?: (params: {
    pluginDir: string;
    scope: "user" | "project";
    content: string;
    section?: string;
    workspaceId?: string;
  }) => Promise<unknown>;
  readSession?: (params: {
    pluginDir: string;
    sessionId?: string;
    query?: string;
    limit?: number;
  }) => Promise<unknown>;
  wakeSession?: (params: {
    pluginDir: string;
    sessionId?: string;
    workspaceId?: string;
    text: string;
    fullPermissions: false; // Always false — never inherit Bypass!
  }) => Promise<unknown>;
  deliverSessionCallback?: (params: {
    event: PluginCallbackEvent;
    fullPermissions: false; // Always false — never inherit Bypass!
  }) => Promise<PluginSessionCallbackResult>;
  emitCocoEvent?: (params: {
    event: PluginCocoWakeEvent;
  }) => Promise<PluginCocoEmitEventResult>;
  callBuiltinTool?: (params: {
    pluginDir: string;
    toolName: string;
    arguments: Record<string, unknown>;
    workspacePath?: string;
  }) => Promise<unknown>;
  getAssignedLlmProviderId?: (pluginDir: string) => string | null;
  completeLlm?: (params: {
    pluginDir: string;
    llmProviderId: string | null;
    request: PluginLlmCompleteRequest;
  }) => Promise<PluginLlmCompleteResponse>;
  notify?: (params: {
    pluginDir: string;
    channel: "toast" | "coco";
    title: string;
    body: string;
    sessionId?: string;
  }) => Promise<unknown>;
  openSurface?: (req: PluginOpenSurfaceRequest) => Promise<void>;
  setDockBadge?: (params: {
    pluginDir: string;
    count: number;
    entrypointId?: string;
  }) => PluginSetDockBadgeResult | Promise<PluginSetDockBadgeResult>;
  listBrowserTabs?: (params: {
    pluginDir: string;
    urlPatterns?: string[];
  }) => Promise<PluginBrowserTabInfo[]> | PluginBrowserTabInfo[];
  openBrowserTab?: (params: {
    pluginDir: string;
    request: PluginBrowserOpenRequest;
  }) => Promise<PluginBrowserOpenResult>;
  sendBrowserSignal?: (params: {
    pluginDir: string;
    request: PluginBrowserSendSignalRequest;
  }) => Promise<PluginBrowserSendSignalResult>;
  confirmPluginAction?: (params: {
    pluginDir: string;
    permission: PluginPermission;
    summary: string;
    detail?: Record<string, unknown>;
  }) => Promise<boolean>;
};

const BLOCKED_PLUGIN_CALL_TOOLS = new Set([
  "request_full_permissions",
  "create_mcp_server",
  "update_mcp_server",
  "delete_mcp_server",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPluginLogLevel(value: unknown): value is PluginLogLevel {
  return (
    value === "debug" ||
    value === "info" ||
    value === "warn" ||
    value === "error"
  );
}

function redactLogValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactLogValue);
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      const lower = key.toLowerCase();
      if (
        lower.includes("apikey") ||
        lower.includes("api_key") ||
        lower.includes("secret") ||
        lower === "authorization" ||
        lower === "password" ||
        lower === "token"
      ) {
        out[key] = "[redacted]";
      } else {
        out[key] = redactLogValue(child);
      }
    }
    return out;
  }
  return value;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function readJsonBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.byteLength;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Request body exceeds 512 KiB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function extractPathArgs(args: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const key of ["path", "filePath", "targetPath", "cwd", "directory", "dir"]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      paths.push(val.trim());
    }
  }
  return paths;
}

export class PluginHostRpcServer {
  private server: Server | null = null;
  private url: string | null = null;
  private readonly tokensByPlugin = new Map<string, string>();
  private readonly pluginsByToken = new Map<string, string>();
  private ports: PluginHostPorts = {};
  private permissionCheck: PluginHostPermissionCheck = () => ({
    declared: false,
    decision: "deny",
    workspaceIds: [],
  });
  private onPluginActivity: ((pluginDir: string) => void) | null = null;

  configure(options: {
    ports: PluginHostPorts;
    permissionCheck: PluginHostPermissionCheck;
    onPluginActivity?: (pluginDir: string) => void;
  }): void {
    this.ports = options.ports;
    this.permissionCheck = options.permissionCheck;
    this.onPluginActivity = options.onPluginActivity ?? null;
  }

  getUrl(): string | null {
    return this.url;
  }

  issueToken(pluginDir: string): string {
    const existing = this.tokensByPlugin.get(pluginDir);
    if (existing) return existing;
    const token = randomBytes(32).toString("hex");
    this.tokensByPlugin.set(pluginDir, token);
    this.pluginsByToken.set(token, pluginDir);
    return token;
  }

  revokeToken(pluginDir: string): void {
    const existing = this.tokensByPlugin.get(pluginDir);
    if (existing) {
      this.tokensByPlugin.delete(pluginDir);
      this.pluginsByToken.delete(existing);
    }
  }

  async ensureStarted(): Promise<string> {
    if (this.url && this.server) return this.url;
    const srv = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        srv.off("error", reject);
        resolve();
      });
    });
    const addr = srv.address() as AddressInfo;
    this.server = srv;
    this.url = `http://127.0.0.1:${addr.port}/rpc`;
    return this.url;
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.url = null;
    this.tokensByPlugin.clear();
    this.pluginsByToken.clear();
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private authenticateHeader(auth: string | undefined): string | null {
    if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return null;
    const provided = Buffer.from(auth.slice(7).trim(), "utf8");
    if (provided.byteLength === 0) return null;
    for (const [token, pluginDir] of this.pluginsByToken) {
      const expected = Buffer.from(token, "utf8");
      if (
        expected.byteLength === provided.byteLength &&
        timingSafeEqual(expected, provided)
      ) {
        return pluginDir;
      }
    }
    return null;
  }

  async handleRpcRequest(input: {
    authorization?: string | undefined;
    rawBody: string;
  }): Promise<{ status: number; body: Record<string, unknown> }> {
    const pluginDir = this.authenticateHeader(input.authorization);
    if (!pluginDir) {
      return {
        status: 401,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
            message: "Unauthorized plugin token",
          },
        },
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(input.rawBody) as unknown;
    } catch {
      return {
        status: 400,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            message: "Invalid JSON-RPC payload",
          },
        },
      };
    }

    if (!isRecord(parsed) || typeof parsed.method !== "string") {
      return {
        status: 400,
        body: {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            message: "Missing JSON-RPC method",
          },
        },
      };
    }

    const id = parsed.id ?? null;
    const params = isRecord(parsed.params) ? parsed.params : {};
    this.onPluginActivity?.(pluginDir);

    try {
      const result = await this.dispatchMethod(pluginDir, parsed.method, params);
      return { status: 200, body: { jsonrpc: "2.0", id, result } };
    } catch (err) {
      if (err instanceof PluginRpcError) {
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id,
            error: { code: err.code, message: err.message },
          },
        };
      }
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          error: {
            code: PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            message: err instanceof Error ? err.message : String(err),
          },
        },
      };
    }
  }

  private async handleHttp(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && reqUrl.pathname === "/health") {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method !== "POST" || reqUrl.pathname !== "/rpc") {
      sendJson(res, 404, { error: "Not found" });
      return;
    }

    const auth = req.headers.authorization;
    if (!this.authenticateHeader(auth)) {
      sendJson(res, 401, {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
          message: "Unauthorized plugin token",
        },
      });
      return;
    }

    let rawText: string;
    try {
      rawText = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 413, {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
          message: err instanceof Error ? err.message : "Body too large",
        },
      });
      return;
    }

    const handled = await this.handleRpcRequest({
      authorization: auth,
      rawBody: rawText,
    });
    sendJson(res, handled.status, handled.body);
  }

  private async enforcePermission(
    pluginDir: string,
    permission: PluginPermission,
    summary: string,
    detail?: Record<string, unknown>,
  ): Promise<{ workspaceIds: string[] }> {
    const check = this.permissionCheck(pluginDir, permission);
    if (!check.declared) {
      throw new PluginRpcError(
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
        `Permission "${permission}" is not declared by plugin "${pluginDir}".`,
      );
    }
    if (check.decision === "deny") {
      throw new PluginRpcError(
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
        `Permission "${permission}" is denied for plugin "${pluginDir}".`,
      );
    }
    if (check.decision === "ask") {
      if (!this.ports.confirmPluginAction) {
        throw new PluginRpcError(
          PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
          `Permission "${permission}" requires user confirmation, but no interactive prompt is available.`,
        );
      }
      const approved = await this.ports.confirmPluginAction({
        pluginDir,
        permission,
        summary,
        ...(detail ? { detail } : {}),
      });
      if (!approved) {
        throw new PluginRpcError(
          PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
          `User rejected "${permission}" request from plugin "${pluginDir}".`,
        );
      }
    }
    return { workspaceIds: check.workspaceIds };
  }

  private assertWorkspaceInScope(
    allowedWorkspaceIds: readonly string[],
    targetWorkspaceId?: string,
  ): void {
    if (allowedWorkspaceIds.length === 0) return;
    const effectiveWs =
      targetWorkspaceId?.trim() || this.ports.getActiveWorkspaceId?.() || "";
    if (!effectiveWs || !allowedWorkspaceIds.includes(effectiveWs)) {
      throw new PluginRpcError(
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
        `Workspace "${effectiveWs || "(none)"}" is outside this plugin's configured scope.`,
      );
    }
  }

  async dispatchMethod(
    pluginDir: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    switch (method) {
      case "memory.read": {
        const { workspaceIds } = await this.enforcePermission(
          pluginDir,
          "memory.read",
          `Plugin "${pluginDir}" wants to read memory.`,
        );
        const scope =
          params.scope === "user" || params.scope === "project"
            ? params.scope
            : "all";
        const wsId =
          typeof params.workspaceId === "string" ? params.workspaceId : undefined;
        if (scope !== "user") {
          this.assertWorkspaceInScope(workspaceIds, wsId);
        }
        if (!this.ports.readMemory) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Memory read port is unavailable.",
          );
        }
        return this.ports.readMemory({
          pluginDir,
          scope,
          ...(wsId ? { workspaceId: wsId } : {}),
        });
      }

      case "memory.write": {
        const content =
          typeof params.content === "string" ? params.content : "";
        if (!content.trim()) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "memory.write requires non-empty content.",
          );
        }
        const scope = params.scope === "user" ? "user" : "project";
        const wsId =
          typeof params.workspaceId === "string" ? params.workspaceId : undefined;
        const { workspaceIds } = await this.enforcePermission(
          pluginDir,
          "memory.write",
          `Plugin "${pluginDir}" wants to update ${scope} memory.`,
          { scope },
        );
        if (scope === "project") {
          this.assertWorkspaceInScope(workspaceIds, wsId);
        }
        if (!this.ports.writeMemory) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Memory write port is unavailable.",
          );
        }
        const section =
          typeof params.section === "string" ? params.section : undefined;
        return this.ports.writeMemory({
          pluginDir,
          scope,
          content,
          ...(section ? { section } : {}),
          ...(wsId ? { workspaceId: wsId } : {}),
        });
      }

      case "session.read": {
        await this.enforcePermission(
          pluginDir,
          "session.read",
          `Plugin "${pluginDir}" wants to read session history.`,
        );
        if (!this.ports.readSession) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Session read port is unavailable.",
          );
        }
        const sessionId =
          typeof params.sessionId === "string" ? params.sessionId : undefined;
        const query =
          typeof params.query === "string" ? params.query : undefined;
        const limit =
          typeof params.limit === "number" && Number.isFinite(params.limit)
            ? Math.max(1, Math.min(100, Math.floor(params.limit)))
            : undefined;
        return this.ports.readSession({
          pluginDir,
          ...(sessionId ? { sessionId } : {}),
          ...(query ? { query } : {}),
          ...(limit !== undefined ? { limit } : {}),
        });
      }

      case "session.wake": {
        const text = typeof params.text === "string" ? params.text.trim() : "";
        if (!text) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "session.wake requires non-empty text.",
          );
        }
        const sessionId =
          typeof params.sessionId === "string" && params.sessionId.trim()
            ? params.sessionId.trim()
            : undefined;
        const workspaceId =
          typeof params.workspaceId === "string" && params.workspaceId.trim()
            ? params.workspaceId.trim()
            : undefined;
        const { workspaceIds } = await this.enforcePermission(
          pluginDir,
          "session.wake",
          sessionId
            ? `Plugin "${pluginDir}" wants to send a message to session ${sessionId}.`
            : `Plugin "${pluginDir}" wants to start a new session.`,
          { sessionId, workspaceId, textPreview: text.slice(0, 160) },
        );
        this.assertWorkspaceInScope(workspaceIds, workspaceId);
        if (!this.ports.wakeSession) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Session wake port is unavailable.",
          );
        }
        return this.ports.wakeSession({
          pluginDir,
          text,
          fullPermissions: false,
          ...(sessionId ? { sessionId } : {}),
          ...(workspaceId ? { workspaceId } : {}),
        });
      }

      case "session.callback": {
        const sessionId =
          typeof params.sessionId === "string"
            ? params.sessionId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : "";
        if (!sessionId) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "session.callback requires non-empty sessionId.",
          );
        }

        const eventName =
          typeof params.event === "string" && params.event.trim()
            ? params.event.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : undefined;
        const toolName =
          typeof params.toolName === "string" && params.toolName.trim()
            ? params.toolName.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : undefined;
        const callbackId =
          typeof params.callbackId === "string" && params.callbackId.trim()
            ? params.callbackId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : randomUUID();
        const toolCallId =
          typeof params.toolCallId === "string" && params.toolCallId.trim()
            ? params.toolCallId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : undefined;
        const text =
          typeof params.text === "string" && params.text.trim()
            ? params.text.trim().slice(0, MAX_CALLBACK_TEXT_LEN)
            : undefined;

        let payload: Record<string, unknown> | undefined;
        if (params.payload !== undefined) {
          if (!isRecord(params.payload)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "session.callback payload must be a JSON object.",
            );
          }
          const serialized = JSON.stringify(params.payload);
          if (Buffer.byteLength(serialized, "utf8") > MAX_CALLBACK_PAYLOAD_BYTES) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "session.callback payload exceeds 64 KiB limit.",
            );
          }
          payload = JSON.parse(serialized) as Record<string, unknown>;
        }

        if (!text && !payload) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "session.callback requires non-empty text or payload.",
          );
        }

        const isError = params.isError === true;
        const trigger = params.trigger !== false;

        const targetWorkspaceId = this.ports.getSessionWorkspaceId
          ? this.ports.getSessionWorkspaceId(sessionId)
          : undefined;
        if (this.ports.getSessionWorkspaceId && targetWorkspaceId === null) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            `Unknown target session: ${sessionId}`,
          );
        }

        const { workspaceIds } = await this.enforcePermission(
          pluginDir,
          "session.wake",
          `Plugin "${pluginDir}" wants to deliver a callback event${eventName ? ` "${eventName}"` : ""} to session ${sessionId}.`,
          {
            sessionId,
            callbackId,
            ...(eventName ? { event: eventName } : {}),
            ...(toolName ? { toolName } : {}),
            ...(text ? { textPreview: text.slice(0, 160) } : {}),
          },
        );
        if (typeof targetWorkspaceId === "string") {
          this.assertWorkspaceInScope(workspaceIds, targetWorkspaceId);
        }

        if (!this.ports.deliverSessionCallback) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Session callback port is unavailable.",
          );
        }

        return this.ports.deliverSessionCallback({
          fullPermissions: false,
          event: {
            pluginDir,
            sessionId,
            callbackId,
            ...(eventName ? { event: eventName } : {}),
            ...(toolName ? { toolName } : {}),
            ...(toolCallId ? { toolCallId } : {}),
            ...(payload ? { payload } : {}),
            ...(text ? { text } : {}),
            isError,
            trigger,
            timestamp: Date.now(),
          },
        });
      }

      case "coco.emitEvent": {
        const eventName =
          typeof params.event === "string" && params.event.trim()
            ? params.event.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : "event";
        const eventId =
          typeof params.eventId === "string" && params.eventId.trim()
            ? params.eventId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : randomUUID();
        const urgency: PluginCocoWakeUrgency =
          params.urgency === "heartbeat" ? "heartbeat" : "immediate";
        const title =
          typeof params.title === "string" && params.title.trim()
            ? params.title.trim().slice(0, 240)
            : undefined;
        const text =
          typeof params.text === "string" && params.text.trim()
            ? params.text.trim().slice(0, MAX_CALLBACK_TEXT_LEN)
            : undefined;

        let payload: Record<string, unknown> | undefined;
        if (params.payload !== undefined) {
          if (!isRecord(params.payload)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "coco.emitEvent payload must be a JSON object.",
            );
          }
          const serialized = JSON.stringify(params.payload);
          if (Buffer.byteLength(serialized, "utf8") > MAX_CALLBACK_PAYLOAD_BYTES) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "coco.emitEvent payload exceeds 64 KiB limit.",
            );
          }
          payload = JSON.parse(serialized) as Record<string, unknown>;
        }

        if (!text && !payload) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "coco.emitEvent requires non-empty text or payload.",
          );
        }

        let reply: PluginCocoReplyHint | undefined;
        if (params.reply !== undefined) {
          if (!isRecord(params.reply)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "coco.emitEvent reply must be a JSON object.",
            );
          }
          const supported = params.reply.supported === true;
          const conversationId =
            typeof params.reply.conversationId === "string"
              ? params.reply.conversationId.trim().slice(0, 256)
              : "";
          if (supported && !conversationId) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "coco.emitEvent reply.conversationId is required when reply.supported is true.",
            );
          }
          if (conversationId) {
            const mode =
              params.reply.mode === "expected"
                ? "expected"
                : params.reply.mode === "optional"
                  ? "optional"
                  : undefined;
            const replyToMessageId =
              typeof params.reply.replyToMessageId === "string" &&
              params.reply.replyToMessageId.trim()
                ? params.reply.replyToMessageId.trim().slice(0, 256)
                : undefined;
            const senderName =
              typeof params.reply.senderName === "string" &&
              params.reply.senderName.trim()
                ? params.reply.senderName.trim().slice(0, 128)
                : undefined;
            const hints =
              typeof params.reply.hints === "string" && params.reply.hints.trim()
                ? params.reply.hints.trim().slice(0, 500)
                : undefined;
            reply = {
              supported,
              conversationId,
              ...(mode ? { mode } : {}),
              ...(replyToMessageId ? { replyToMessageId } : {}),
              ...(senderName ? { senderName } : {}),
              ...(hints ? { hints } : {}),
            };
          }
        }

        let contextHints: PluginCocoContextHints | undefined;
        if (params.contextHints !== undefined) {
          if (!isRecord(params.contextHints)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "coco.emitEvent contextHints must be a JSON object.",
            );
          }
          const tools = Array.isArray(params.contextHints.tools)
            ? [
                ...new Set(
                  params.contextHints.tools
                    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
                    .map((t) => t.trim().slice(0, MAX_CALLBACK_FIELD_LEN)),
                ),
              ].slice(0, 16)
            : undefined;
          let args: Record<string, unknown> | undefined;
          if (params.contextHints.args !== undefined) {
            if (!isRecord(params.contextHints.args)) {
              throw new PluginRpcError(
                PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
                "coco.emitEvent contextHints.args must be a JSON object.",
              );
            }
            const serializedArgs = JSON.stringify(params.contextHints.args);
            if (Buffer.byteLength(serializedArgs, "utf8") > 8 * 1024) {
              throw new PluginRpcError(
                PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
                "coco.emitEvent contextHints.args exceeds 8 KiB limit.",
              );
            }
            args = JSON.parse(serializedArgs) as Record<string, unknown>;
          }
          if ((tools && tools.length > 0) || args) {
            contextHints = {
              ...(tools && tools.length > 0 ? { tools } : {}),
              ...(args ? { args } : {}),
            };
          }
        }

        await this.enforcePermission(
          pluginDir,
          "coco.wake",
          `Plugin "${pluginDir}" wants to push an event${eventName ? ` "${eventName}"` : ""} to CoCo.`,
          {
            event: eventName,
            eventId,
            ...(title ? { title } : {}),
            ...(text ? { textPreview: text.slice(0, 160) } : {}),
          },
        );

        if (!this.ports.emitCocoEvent) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "CoCo event port is unavailable.",
          );
        }

        return this.ports.emitCocoEvent({
          event: {
            pluginDir,
            event: eventName,
            eventId,
            urgency,
            ...(title ? { title } : {}),
            ...(text ? { text } : {}),
            ...(payload ? { payload } : {}),
            ...(reply ? { reply } : {}),
            ...(contextHints ? { contextHints } : {}),
            timestamp: Date.now(),
          },
        });
      }

      case "tools.list": {
        await this.enforcePermission(
          pluginDir,
          "tools.invoke",
          `Plugin "${pluginDir}" wants to list built-in tools.`,
        );
        const tools = listTools()
          .filter(
            (t) =>
              !BLOCKED_PLUGIN_CALL_TOOLS.has(t.definition.name) &&
              !t.definition.name.startsWith("plugin__"),
          )
          .map((t) => ({
            name: t.definition.name,
            description: t.definition.description,
            parameters: t.definition.parameters,
          }));
        return { tools };
      }

      case "tools.call": {
        const toolName =
          typeof params.name === "string" ? params.name.trim() : "";
        const toolArgs = isRecord(params.arguments) ? params.arguments : {};
        if (!toolName) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "tools.call requires tool name.",
          );
        }
        if (
          BLOCKED_PLUGIN_CALL_TOOLS.has(toolName) ||
          toolName.startsWith("plugin__")
        ) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
            `Tool "${toolName}" cannot be invoked by a plugin.`,
          );
        }

        // Hard-block plugin RPC touching control plane or other plugins' ${PLUGIN_DATA}!
        const wsPath = this.ports.getActiveWorkspacePath?.() ?? undefined;
        for (const p of extractPathArgs(toolArgs)) {
          if (isProtectedControlPlanePath(p, wsPath).protected) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
              "Plugin RPC is strictly forbidden from accessing plugin control-plane files.",
            );
          }
          if (isPluginDataPathOutsideOwner(p, pluginDir, wsPath)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
              "Plugin RPC cannot access another plugin's data directory.",
            );
          }
        }
        if (typeof toolArgs.command === "string") {
          if (commandTouchesControlPlane(toolArgs.command).protected) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
              "Plugin RPC shell command cannot touch plugin control-plane files.",
            );
          }
        }

        await this.enforcePermission(
          pluginDir,
          "tools.invoke",
          `Plugin "${pluginDir}" wants to invoke built-in tool "${toolName}".`,
          { toolName, arguments: toolArgs },
        );

        if (!this.ports.callBuiltinTool) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Built-in tool invocation port is unavailable.",
          );
        }
        return this.ports.callBuiltinTool({
          pluginDir,
          toolName,
          arguments: toolArgs,
          ...(wsPath ? { workspacePath: wsPath } : {}),
        });
      }

      case "llm.complete": {
        let request: PluginLlmCompleteRequest;
        try {
          request = parsePluginLlmCompleteRequest(params);
        } catch (err) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            err instanceof Error ? err.message : "Invalid llm.complete request.",
          );
        }

        await this.enforcePermission(
          pluginDir,
          "llm.invoke",
          `Plugin "${pluginDir}" wants to run an AI completion using its assigned LLM.`,
          {
            messageCount: request.messages.length,
            ...(request.tools?.length ? { toolCount: request.tools.length } : {}),
            ...(request.responseFormat
              ? { responseFormat: request.responseFormat.type }
              : {}),
          },
        );

        if (!this.ports.completeLlm) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Assigned LLM port is unavailable.",
          );
        }
        const llmProviderId = this.ports.getAssignedLlmProviderId?.(pluginDir) ?? null;
        return this.ports.completeLlm({
          pluginDir,
          llmProviderId,
          request,
        });
      }

      case "notify": {
        const title =
          typeof params.title === "string" && params.title.trim()
            ? params.title.trim()
            : pluginDir;
        const body = typeof params.body === "string" ? params.body.trim() : "";
        if (!body) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "notify requires non-empty body.",
          );
        }
        const channel = params.channel === "coco" ? "coco" : "toast";
        await this.enforcePermission(
          pluginDir,
          "notify",
          `Plugin "${pluginDir}" wants to send a ${channel} notification.`,
        );
        if (!this.ports.notify) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Notification port is unavailable.",
          );
        }
        const sessionId =
          typeof params.sessionId === "string" ? params.sessionId : undefined;
        return this.ports.notify({
          pluginDir,
          channel,
          title,
          body,
          ...(sessionId ? { sessionId } : {}),
        });
      }

      case "env.get": {
        if (!this.ports.getEnvironment) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Host environment port is unavailable.",
          );
        }
        return this.ports.getEnvironment();
      }

      case "log.write": {
        const rawMessage =
          typeof params.message === "string" ? params.message.trim() : "";
        if (!rawMessage) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "log.write requires non-empty message.",
          );
        }
        const message = rawMessage.slice(0, MAX_LOG_MESSAGE_LEN);
        const level: PluginLogLevel = isPluginLogLevel(params.level)
          ? params.level
          : "info";
        const rawEvent =
          typeof params.event === "string" ? params.event.trim() : "";
        const event = rawEvent
          ? rawEvent.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, MAX_LOG_EVENT_LEN)
          : undefined;

        let data: Record<string, unknown> | undefined;
        if (params.data !== undefined) {
          if (!isRecord(params.data)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "log.write data must be a JSON object.",
            );
          }
          const serialized = JSON.stringify(params.data);
          if (Buffer.byteLength(serialized, "utf8") > MAX_LOG_DATA_BYTES) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "log.write data exceeds 16 KiB limit.",
            );
          }
          data = redactLogValue(
            JSON.parse(serialized) as Record<string, unknown>,
          ) as Record<string, unknown>;
        }

        if (!this.ports.writeLog) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Host log port is unavailable.",
          );
        }
        this.ports.writeLog({
          pluginDir,
          level,
          message,
          ...(event ? { event } : {}),
          ...(data ? { data } : {}),
        });
        return { ok: true };
      }

      case "ui.open": {
        if (this.ports.isHeadless === true || !this.ports.openSurface) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "UI surfaces are unavailable in headless mode.",
          );
        }
        const surfaceType =
          params.surfaceType === "window"
            ? "window"
            : params.surfaceType === "global"
              ? "global"
              : "aux_pane";
        const entrypointId =
          typeof params.entrypointId === "string" && params.entrypointId.trim()
            ? params.entrypointId.trim()
            : undefined;
        const toolArgs = isRecord(params.toolArgs) ? params.toolArgs : undefined;
        await this.ports.openSurface({
          dir: pluginDir,
          surfaceType,
          ...(entrypointId ? { entrypointId } : {}),
          ...(toolArgs ? { toolArgs } : {}),
        });
        return { ok: true };
      }

      case "ui.setBadge": {
        if (!this.ports.setDockBadge) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Dock badge port is unavailable.",
          );
        }
        const count = normalizePluginDockBadgeCount(params.count);
        if (count === null) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "ui.setBadge requires a finite numeric count (0 or null to hide).",
          );
        }
        const rawEntrypointId =
          typeof params.entrypointId === "string" ? params.entrypointId.trim() : "";
        if (rawEntrypointId.length > MAX_CALLBACK_FIELD_LEN) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "ui.setBadge entrypointId is too long.",
          );
        }
        return this.ports.setDockBadge({
          pluginDir,
          count,
          ...(rawEntrypointId ? { entrypointId: rawEntrypointId } : {}),
        });
      }

      case "browser.listTabs": {
        await this.enforcePermission(
          pluginDir,
          "browser.inject",
          `Plugin "${pluginDir}" wants to inspect matching built-in browser tabs.`,
        );
        if (!this.ports.listBrowserTabs) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Built-in browser tab listing port is unavailable.",
          );
        }
        const urlPatterns = Array.isArray(params.urlPatterns)
          ? params.urlPatterns
              .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
              .map((v) => v.trim())
              .slice(0, 32)
          : undefined;
        const tabs = await this.ports.listBrowserTabs({
          pluginDir,
          ...(urlPatterns && urlPatterns.length > 0 ? { urlPatterns } : {}),
        });
        return { tabs };
      }

      case "browser.open": {
        const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
        if (!rawUrl) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "browser.open requires a non-empty http(s) url.",
          );
        }
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(rawUrl);
        } catch {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            `Invalid browser.open url: ${rawUrl}`,
          );
        }
        if (
          (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") ||
          !parsedUrl.hostname
        ) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            `Disallowed browser.open url protocol: ${parsedUrl.protocol}`,
          );
        }
        const sessionId =
          typeof params.sessionId === "string" && params.sessionId.trim()
            ? params.sessionId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : undefined;
        const reuseHosts = Array.isArray(params.reuseHosts)
          ? params.reuseHosts
              .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
              .map((v) => v.trim().toLowerCase())
              .slice(0, 16)
          : undefined;
        const reveal = typeof params.reveal === "boolean" ? params.reveal : true;
        const focus = typeof params.focus === "boolean" ? params.focus : true;

        await this.enforcePermission(
          pluginDir,
          "browser.inject",
          `Plugin "${pluginDir}" wants to open ${parsedUrl.origin} in the built-in browser.`,
          {
            url: parsedUrl.href,
            ...(sessionId ? { sessionId } : {}),
          },
        );
        if (!this.ports.openBrowserTab) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Built-in browser open port is unavailable.",
          );
        }
        return this.ports.openBrowserTab({
          pluginDir,
          request: {
            url: parsedUrl.href,
            ...(sessionId ? { sessionId } : {}),
            ...(reuseHosts && reuseHosts.length > 0 ? { reuseHosts } : {}),
            reveal,
            focus,
          },
        });
      }

      case "browser.sendSignal": {
        const injectionId =
          typeof params.injectionId === "string" ? params.injectionId.trim().slice(0, 64) : "";
        const command =
          typeof params.command === "string" ? params.command.trim().slice(0, 64) : "";
        if (!injectionId || !command) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "browser.sendSignal requires non-empty injectionId and command.",
          );
        }
        const tabId =
          typeof params.tabId === "string" && params.tabId.trim()
            ? params.tabId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : undefined;
        const sessionId =
          typeof params.sessionId === "string" && params.sessionId.trim()
            ? params.sessionId.trim().slice(0, MAX_CALLBACK_FIELD_LEN)
            : undefined;
        const timeoutMs =
          typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
            ? Math.max(500, Math.min(30_000, Math.floor(params.timeoutMs)))
            : undefined;

        let payload: Record<string, unknown> | undefined;
        if (params.payload !== undefined) {
          if (!isRecord(params.payload)) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "browser.sendSignal payload must be a JSON object.",
            );
          }
          const serialized = JSON.stringify(params.payload);
          if (Buffer.byteLength(serialized, "utf8") > MAX_CALLBACK_PAYLOAD_BYTES) {
            throw new PluginRpcError(
              PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
              "browser.sendSignal payload exceeds 64 KiB limit.",
            );
          }
          payload = JSON.parse(serialized) as Record<string, unknown>;
        }

        await this.enforcePermission(
          pluginDir,
          "browser.inject",
          `Plugin "${pluginDir}" wants to send command "${command}" to injected script "${injectionId}".`,
          {
            injectionId,
            command,
            ...(tabId ? { tabId } : {}),
          },
        );
        if (!this.ports.sendBrowserSignal) {
          throw new PluginRpcError(
            PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
            "Built-in browser signal port is unavailable.",
          );
        }
        return this.ports.sendBrowserSignal({
          pluginDir,
          request: {
            injectionId,
            command,
            ...(tabId ? { tabId } : {}),
            ...(sessionId ? { sessionId } : {}),
            ...(payload ? { payload } : {}),
            ...(timeoutMs !== undefined ? { timeoutMs } : {}),
          },
        });
      }

      default:
        throw new PluginRpcError(
          PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
          `Unknown Host RPC method: ${method}`,
        );
    }
  }
}
