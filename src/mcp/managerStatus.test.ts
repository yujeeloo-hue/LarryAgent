import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { addNotificationListener } from "../events/notificationCenter.js";
import type { McpServerConfig } from "../toolsConfig/types.js";
import { McpManager } from "./manager.js";

const repoRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

type StatusEvent = {
  eventName: string;
  params: {
    serverId?: unknown;
    serverName?: unknown;
    status?: unknown;
    errorMessage?: unknown;
  };
  sender: unknown;
};

function collectStatusEvents(): {
  events: StatusEvent[];
  unsubscribe: () => void;
} {
  const events: StatusEvent[] = [];
  const unsubscribe = addNotificationListener((event) => {
    if (event.eventName === "mcp/server_status") {
      events.push(event as StatusEvent);
    }
  });
  return { events, unsubscribe };
}

test("connect failure posts connecting → error with errorMessage (sender = manager)", async () => {
  const manager = new McpManager();
  const { events, unsubscribe } = collectStatusEvents();
  try {
    const config: McpServerConfig = {
      id: "srv-fail",
      name: "Fail",
      enabled: true,
      transport: { type: "stdio", command: "/nonexistent/jellybot-test-command" },
    };
    await manager.reconcile([config]);
    assert.equal(events.length, 2);
    assert.deepEqual(events[0]?.params, {
      serverId: "srv-fail",
      serverName: "Fail",
      status: "connecting",
    });
    assert.equal(events[1]?.params.status, "error");
    assert.equal(
      typeof events[1]?.params.errorMessage,
      "string",
    );
    assert.strictEqual(events[1]?.sender, manager);
  } finally {
    unsubscribe();
    await manager.reconcile([]);
  }
});

test("connect success posts connecting → connected; disable posts disconnected", { timeout: 30000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "jb-mcp-status-"));
  const sdk = join(
    repoRoot,
    "node_modules",
    "@modelcontextprotocol",
    "sdk",
    "dist",
    "esm",
  );
  const sdkUrl = (file: string): string => pathToFileURL(join(sdk, file)).href;
  const script = join(dir, "server.mjs");
  await writeFile(
    script,
    [
      `import { Server } from ${JSON.stringify(sdkUrl("server/index.js"))};`,
      `import { StdioServerTransport } from ${JSON.stringify(sdkUrl("server/stdio.js"))};`,
      `import { ListToolsRequestSchema } from ${JSON.stringify(sdkUrl("types.js"))};`,
      `const server = new Server({ name: "status-test", version: "0.0.0" }, { capabilities: { tools: {} } });`,
      `server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "probe", description: "Probe tool", inputSchema: { type: "object", properties: {} } }] }));`,
      `await server.connect(new StdioServerTransport());`,
      `setInterval(() => {}, 1 << 30); // keep the stdio server alive`,
    ].join("\n"),
    "utf8",
  );
  const manager = new McpManager();
  const { events, unsubscribe } = collectStatusEvents();
  try {
    const config: McpServerConfig = {
      id: "srv-ok",
      name: "Ok",
      enabled: true,
      transport: { type: "stdio", command: process.execPath, args: [script] },
    };
    await manager.reconcile([config]);
    assert.deepEqual(
      events.map((e) => e.params.status),
      ["connecting", "connected"],
    );
    assert.deepEqual(events[1]?.params, {
      serverId: "srv-ok",
      serverName: "Ok",
      status: "connected",
    });
    const runtime = manager.getRuntime("srv-ok");
    assert.ok(
      runtime?.tools.some((tool) => tool.description.startsWith("[Ok] Probe tool")),
      "discovered tool description must carry the configured server display name",
    );
    await manager.setEnabled("srv-ok", false);
    assert.equal(events.length, 3);
    assert.deepEqual(events[2]?.params, {
      serverId: "srv-ok",
      serverName: "Ok",
      status: "disconnected",
    });
  } finally {
    unsubscribe();
    await manager.reconcile([]);
    await rm(dir, { recursive: true, force: true });
  }
});

test("HTTP SSE fallback times out cleanly instead of deadlocking when GET stream sends no endpoint", { timeout: 10_000 }, async () => {
  const server = createServer((req, res) => {
    if (req.method === "POST") {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not Found");
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(": keep-alive\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const manager = new McpManager({
    retryBaseMs: 60_000,
    retryMaxMs: 60_000,
    httpConnectTimeoutMs: 500,
    sseConnectTimeoutMs: 250,
  });
  try {
    await manager.reconcile([{
      id: "sse-hang",
      name: "Hang",
      enabled: true,
      transport: { type: "http", url: `http://127.0.0.1:${port}/mcp` },
    }]);
    const runtime = manager.getRuntime("sse-hang");
    assert.equal(runtime?.status, "error");
    assert.match(runtime?.errorMessage ?? "", /timed out/i);
  } finally {
    await manager.reconcile([]);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("HTTP connect skips SSE fallback when Streamable HTTP fails with 503", { timeout: 10_000 }, async () => {
  let getRequests = 0;
  const server = createServer((req, res) => {
    if (req.method === "GET") getRequests += 1;
    res.writeHead(503, { "content-type": "text/plain" });
    res.end("Editor starting");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const manager = new McpManager({
    retryBaseMs: 60_000,
    retryMaxMs: 60_000,
    httpConnectTimeoutMs: 500,
    sseConnectTimeoutMs: 250,
  });
  try {
    await manager.reconcile([{
      id: "http-503",
      name: "Starting",
      enabled: true,
      transport: { type: "http", url: `http://127.0.0.1:${port}/mcp` },
    }]);
    assert.equal(manager.getRuntime("http-503")?.status, "error");
    assert.equal(getRequests, 0);
  } finally {
    await manager.reconcile([]);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
