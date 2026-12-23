import { createServer, type Server } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { WebSocketServer } from "ws";
import { Hub, RELAY_VERSION } from "./hub.js";
import { AuthStore, createAuthEndpoints, clientIpOf, disposeChallengeSweeper, IPBanStore, verifySessionToken } from "./auth.js";
import { dataDirDefault, RelayStore } from "./store.js";
import { MemoryStore } from "./memory.js";
import { createMemoryEndpoints } from "./memoryEndpoints.js";
import { TokenHubStore } from "./tokenHubStore.js";
import { createTokenHubEndpoints } from "./tokenHubEndpoints.js";
import { DecisionHubStore } from "./decisionHubStore.js";
import { createDecisionHubEndpoints } from "./decisionHubEndpoints.js";
import { ImageGenHubStore } from "./imageGenHubStore.js";
import { createImageGenHubEndpoints } from "./imageGenHubEndpoints.js";
import { McpHubStore } from "./mcpHubStore.js";
import { createMcpHubEndpoints } from "./mcpHubEndpoints.js";
import { S3HubStore } from "./s3HubStore.js";
import { createS3HubEndpoints } from "./s3HubEndpoints.js";
import { SkillHubStore } from "./skillHubStore.js";
import { createSkillHubEndpoints } from "./skillHubEndpoints.js";
import { decryptEntry, encryptEntry } from "./memoryCipherNode.js";
import { MAX_WS_PAYLOAD_BYTES } from "./protocol.js";

export interface RelayHandle {
  server: Server;
  hub: Hub;
  store: RelayStore;
  memory: MemoryStore;
  tokenHub: TokenHubStore;
  decisionHub: DecisionHubStore;
  imageGenHub: ImageGenHubStore;
  mcpHub: McpHubStore;
  s3Hub: S3HubStore;
  skillHub: SkillHubStore;
  authStore: AuthStore;
  banStore: IPBanStore;
  port: number;
  close(): Promise<void>;
}

export interface StartOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  publicDir?: string;
  basePath?: string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
  ".txt": "text/plain; charset=utf-8",
};

function serveStatic(publicDir: string, pathname: string, res: import("node:http").ServerResponse): boolean {
  const root = resolve(publicDir);
  let target = normalize(join(root, pathname === "/" ? "index.html" : pathname));
  if (!target.startsWith(root + sep) && target !== root) return false;
  if (!existsSync(target)) {
    target = join(root, "index.html");
    if (!existsSync(target)) return false;
  }
  if (statSync(target).isDirectory()) target = join(target, "index.html");
  const body = readFileSync(target);
  res.writeHead(200, {
    "content-type": MIME[extname(target)] ?? "application/octet-stream",
    "cache-control": target.endsWith("index.html") ? "no-cache" : "public, max-age=300",
  });
  res.end(body);
  return true;
}

export async function startRelay(options: StartOptions = {}): Promise<RelayHandle> {
  const host = options.host ?? process.env.RELAY_HOST ?? "127.0.0.1";
  const port = options.port ?? Number(process.env.RELAY_PORT ?? 8788);
  const dataDir = options.dataDir ?? dataDirDefault();
  const publicDir = options.publicDir ?? process.env.RELAY_PUBLIC_DIR ?? join(process.cwd(), "public");
  const rawBase = options.basePath ?? process.env.RELAY_BASE_PATH ?? "";
  const basePath = rawBase === "/" || rawBase === "" ? "" : `/${rawBase.replace(/^\/+|\/+$/g, "")}`;
  const stripBase = (pathname: string): string | null => {
    if (!basePath) return pathname;
    if (pathname === basePath) return "/";
    if (pathname.startsWith(basePath + "/")) return pathname.slice(basePath.length);
    return pathname.startsWith("/") ? pathname : null;
  };

  const store = new RelayStore(dataDir);
  const authStore = new AuthStore(dataDir);
  const banStore = new IPBanStore(dataDir);
  const memory = new MemoryStore(dataDir);
  const tokenHub = new TokenHubStore(dataDir);
  const decisionHub = new DecisionHubStore(dataDir);
  const imageGenHub = new ImageGenHubStore(dataDir);
  const mcpHub = new McpHubStore(dataDir);
  const s3Hub = new S3HubStore(dataDir);
  const skillHub = new SkillHubStore(dataDir);
  const authEndpoints = createAuthEndpoints(authStore, banStore, (actor, action, detail) => {
    store.appendAudit({ ts: Date.now(), actor, action, detail });
  });
  const memoryEndpoints = createMemoryEndpoints({
    memory,
    keys: store,
    version: RELAY_VERSION,
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const hub = new Hub({
    store,
    onKeyRotated: (keyId, oldKey, newKey) => {
      if (!memory.available) return;
      try {
        const stats = memory.reEncryptAll(
          oldKey,
          newKey,
          (docId, projectKey, env) => {
            try {
              return decryptEntry(oldKey, docId, projectKey, env);
            } catch {
              return null;
            }
          },
          (docId, projectKey, plaintext) => encryptEntry(newKey, docId, projectKey, plaintext),
        );
        store.appendAudit({
          ts: Date.now(),
          actor: "relay",
          action: "memoryRekey",
          detail: `key ${keyId.slice(0, 8)} · re-encrypted ${stats.reEncrypted} · skipped ${stats.skipped}`,
        });
      } catch (err) {
        store.appendAudit({
          ts: Date.now(),
          actor: "relay",
          action: "memoryRekey",
          detail: `failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    },
  });
  const tokenHubEndpoints = createTokenHubEndpoints({
    tokenHub,
    isDeviceOnline: (deviceId) => hub.isDeviceOnline(deviceId),
    callDevice: (deviceId, action, payload) => hub.callDevice(deviceId, action, payload),
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const decisionHubEndpoints = createDecisionHubEndpoints({
    decisionHub,
    isDeviceOnline: (deviceId) => hub.isDeviceOnline(deviceId),
    callDevice: (deviceId, action, payload) => hub.callDevice(deviceId, action, payload),
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const imageGenHubEndpoints = createImageGenHubEndpoints({
    imageGenHub,
    isDeviceOnline: (deviceId) => hub.isDeviceOnline(deviceId),
    callDevice: (deviceId, action, payload) => hub.callDevice(deviceId, action, payload),
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const mcpHubEndpoints = createMcpHubEndpoints({
    mcpHub,
    isDeviceOnline: (deviceId) => hub.isDeviceOnline(deviceId),
    callDevice: (deviceId, action, payload) => hub.callDevice(deviceId, action, payload),
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const s3HubEndpoints = createS3HubEndpoints({
    s3Hub,
    isDeviceOnline: (deviceId) => hub.isDeviceOnline(deviceId),
    callDevice: (deviceId, action, payload) => hub.callDevice(deviceId, action, payload),
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const skillHubEndpoints = createSkillHubEndpoints({
    skillHub,
    isDeviceOnline: (deviceId) => hub.isDeviceOnline(deviceId),
    callDevice: (deviceId, action, payload) => hub.callDevice(deviceId, action, payload),
    onAudit: (actor, action, detail) => {
      store.appendAudit({ ts: Date.now(), actor, action, detail });
    },
  });
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = stripBase(decodeURIComponent(url.pathname));
      if (pathname === null) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      const clientIp = clientIpOf(req);
      if (banStore.isBanned(clientIp)) {
        banStore.noteRejected(clientIp, pathname);
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "ip_banned" }));
        return;
      }
      if (await authEndpoints.handle(pathname, req, res)) return;
      if (await memoryEndpoints.handle(pathname, req, res)) return;
      if (await tokenHubEndpoints.handle(pathname, req, res)) return;
      if (await decisionHubEndpoints.handle(pathname, req, res)) return;
      if (await imageGenHubEndpoints.handle(pathname, req, res)) return;
      if (await mcpHubEndpoints.handle(pathname, req, res)) return;
      if (await s3HubEndpoints.handle(pathname, req, res)) return;
      if (await skillHubEndpoints.handle(pathname, req, res)) return;
      if (pathname === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, version: RELAY_VERSION }));
        return;
      }
      if (req.method === "GET" && serveStatic(publicDir, pathname, res)) return;
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    })().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "internal" }));
      }
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const stripped = stripBase(url.pathname);
    if (stripped === "/ws/device" || stripped === "/ws/viewer") {
      const clientIp = clientIpOf(req);
      if (banStore.isBanned(clientIp)) {
        banStore.noteRejected(clientIp, `ws ${stripped}`);
        socket.destroy();
        return;
      }
      console.log(`[jellybot-relay] ws connect path=${stripped} ip=${clientIp}`);
      req.url = stripped + url.search;
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    } else {
      socket.destroy();
    }
  });
  hub.attach(wss);

  await new Promise<void>((resolvePromise) => server.listen(port, host, resolvePromise));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr !== null ? addr.port : port;

  return {
    server,
    hub,
    store,
    memory,
    tokenHub,
    decisionHub,
    imageGenHub,
    mcpHub,
    s3Hub,
    skillHub,
    authStore,
    banStore,
    port: actualPort,
    close: async () => {
      disposeChallengeSweeper();
      hub.dispose();
      wss.close();
      memory.close();
      tokenHub.close();
      decisionHub.close();
      imageGenHub.close();
      mcpHub.close();
      s3Hub.close();
      skillHub.close();
      server.closeAllConnections?.();
      server.closeIdleConnections?.();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export function main(): void {
  startRelay()
    .then((relay) => {
      console.log(`[jellybot-relay] v${RELAY_VERSION} listening on 127.0.0.1:${relay.port}`);
      console.log(`[jellybot-relay] data dir: ${relay.store.dataDir}`);
      console.log(`[jellybot-relay] web console login: ${relay.authStore.username} (auth.json)`);
      console.log(
        relay.memory.available
          ? `[jellybot-relay] memory sync: enabled (${relay.memory.memoryDbPath})`
          : `[jellybot-relay] memory sync: DISABLED — ${relay.memory.unavailableReason}`,
      );
      console.log(
        relay.tokenHub.available
          ? `[jellybot-relay] token hub: encrypted (${relay.tokenHub.dbPath})`
          : `[jellybot-relay] token hub: DISABLED — ${relay.tokenHub.unavailableReason}`,
      );
      console.log(
        relay.decisionHub.available
          ? `[jellybot-relay] decision hub: encrypted (${relay.decisionHub.dbPath})`
          : `[jellybot-relay] decision hub: DISABLED — ${relay.decisionHub.unavailableReason}`,
      );
      console.log(
        relay.imageGenHub.available
          ? `[jellybot-relay] image gen hub: encrypted (${relay.imageGenHub.dbPath})`
          : `[jellybot-relay] image gen hub: DISABLED — ${relay.imageGenHub.unavailableReason}`,
      );
      console.log(
        relay.mcpHub.available
          ? `[jellybot-relay] mcp hub: encrypted (${relay.mcpHub.dbPath})`
          : `[jellybot-relay] mcp hub: DISABLED — ${relay.mcpHub.unavailableReason}`,
      );
      console.log(
        relay.s3Hub.available
          ? `[jellybot-relay] s3 hub: encrypted (${relay.s3Hub.dbPath})`
          : `[jellybot-relay] s3 hub: DISABLED — ${relay.s3Hub.unavailableReason}`,
      );
      console.log(
        relay.skillHub.available
          ? `[jellybot-relay] skill hub: encrypted (${relay.skillHub.dbPath})`
          : `[jellybot-relay] skill hub: DISABLED — ${relay.skillHub.unavailableReason}`,
      );
      for (const k of relay.store.keySummaries()) {
        console.log(`[jellybot-relay] key "${k.name}" ••••${k.keyTail} (${k.deviceCount} devices)`);
      }
    })
    .catch((err) => {
      console.error("[jellybot-relay] fatal:", err);
      process.exit(1);
    });
}

if (process.argv[1]?.endsWith("index.js") || process.argv[1]?.endsWith("index.ts")) {
  main();
}
