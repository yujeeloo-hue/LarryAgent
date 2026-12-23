import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AcpMcpServerConfig, CliAgentRuntimeMode } from "../../acp/types.js";
import {
  handleLarryMemoryToolCall,
  LARRY_MEMORY_MCP_TOOLS,
  type LarryMemoryMcpDeps,
} from "./tools.js";

const MCP_PROTOCOL_VERSION = "2025-03-26";
const MAX_BODY_BYTES = 512 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Local loopback-only Streamable HTTP MCP server exposing Larry Agent's shared
 * user & project memory to ACP CLI agents (`Antigravity`, `Cursor`, `Codex`).
 * Bound strictly to `127.0.0.1` with a per-session random Bearer token.
 */
export class LarryMemoryMcpServer {
  private readonly deps: LarryMemoryMcpDeps;
  private readonly token: string;
  private server: Server | null = null;
  private port: number | null = null;
  private starting: Promise<void> | null = null;

  constructor(deps: LarryMemoryMcpDeps = {}) {
    this.deps = deps;
    this.token = randomBytes(32).toString("hex");
  }

  get bearerToken(): string {
    return this.token;
  }

  get url(): string | null {
    return this.port !== null ? `http://127.0.0.1:${this.port}/mcp` : null;
  }

  async ensureStarted(): Promise<string> {
    if (this.port !== null) return `http://127.0.0.1:${this.port}/mcp`;
    if (this.starting) {
      await this.starting;
      return `http://127.0.0.1:${this.port!}/mcp`;
    }

    this.starting = new Promise<void>((resolve, reject) => {
      const srv = createServer((req, res) => {
        void this.handleHttp(req, res);
      });
      srv.once("error", (err) => {
        this.starting = null;
        reject(err);
      });
      srv.listen(0, "127.0.0.1", () => {
        const addr = srv.address();
        if (!addr || typeof addr === "string") {
          srv.close();
          this.starting = null;
          reject(new Error("Failed to bind Larry Memory MCP server port"));
          return;
        }
        this.server = srv;
        this.port = addr.port;
        this.starting = null;
        resolve();
      });
    });

    await this.starting;
    return `http://127.0.0.1:${this.port!}/mcp`;
  }

  async buildAcpMcpServerConfig(
    workspacePath: string,
    runtime: CliAgentRuntimeMode = "native",
  ): Promise<AcpMcpServerConfig[]> {
    // Under WSL2 NAT, loopback 127.0.0.1 on Windows host may be unreachable from WSL guests;
    // skip HTTP injection under WSL rather than risking connection timeouts on session/new.
    if (runtime === "wsl") return [];
    const baseUrl = await this.ensureStarted();
    const scopedUrl = `${baseUrl}?cwd=${encodeURIComponent(workspacePath)}`;
    return [
      {
        type: "http",
        name: "larry-memory",
        url: scopedUrl,
        headers: [{ name: "Authorization", value: `Bearer ${this.token}` }],
      },
    ];
  }

  async close(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.port = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      srv.closeAllConnections?.();
    });
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization ?? "";
    const expected = `Bearer ${this.token}`;
    if (header.length !== expected.length) return false;
    try {
      return timingSafeEqual(Buffer.from(header, "utf8"), Buffer.from(expected, "utf8"));
    } catch {
      return false;
    }
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.isAuthorized(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }

    const parsedUrl = new URL(req.url ?? "/mcp", "http://127.0.0.1");
    if (parsedUrl.pathname !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }

    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ name: "larry-memory", status: "ok" }));
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    let rawBody = "";
    try {
      rawBody = await readBody(req, MAX_BODY_BYTES);
    } catch {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Payload too large" }));
      return;
    }

    let rpc: unknown;
    try {
      rpc = JSON.parse(rawBody);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      );
      return;
    }

    if (!isRecord(rpc) || typeof rpc.method !== "string") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid Request" },
        }),
      );
      return;
    }

    const id = rpc.id ?? null;
    const isNotification = !("id" in rpc);
    const defaultCwd = parsedUrl.searchParams.get("cwd") ?? "";

    if (rpc.method === "notifications/initialized" || isNotification) {
      res.writeHead(202);
      res.end();
      return;
    }

    if (rpc.method === "initialize") {
      sendJsonRpcResult(res, id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "larry-memory", version: "1.0.0" },
      });
      return;
    }

    if (rpc.method === "ping") {
      sendJsonRpcResult(res, id, {});
      return;
    }

    if (rpc.method === "tools/list") {
      sendJsonRpcResult(res, id, { tools: LARRY_MEMORY_MCP_TOOLS });
      return;
    }

    if (rpc.method === "tools/call") {
      const params = isRecord(rpc.params) ? rpc.params : {};
      const toolName = typeof params.name === "string" ? params.name : "";
      const toolArgs = isRecord(params.arguments) ? params.arguments : {};
      const result = await handleLarryMemoryToolCall(
        toolName,
        toolArgs,
        defaultCwd,
        this.deps,
      );
      sendJsonRpcResult(res, id, result);
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${rpc.method}` },
      }),
    );
  }
}

function sendJsonRpcResult(res: ServerResponse, id: unknown, result: unknown): void {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Body too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
