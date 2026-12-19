import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { LarryMemoryMcpServer } from "./index.js";

describe("LarryMemoryMcpServer", () => {
  it("enforces bearer auth and serves initialize, tools/list, save_note, get_context, and search_history", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "jb-mem-mcp-"));
    const notes: string[] = [];
    const srv = new LarryMemoryMcpServer({
      loadUserMemory: async () => ({
        profile: "Prefers strict TypeScript and minimalist UI.",
        updatedAt: Date.now(),
        empty: false,
      }),
      loadProjectMemory: async (ws) => ({
        workspacePath: ws,
        body: notes.join("\n"),
        updatedAt: Date.now(),
        empty: notes.length === 0,
        filePath: join(ws, "PROJECT_MEMORY.md"),
      }),
      saveProjectNote: async (_ws, note) => {
        notes.push(note);
      },
      searchHistory: (query) =>
        query.includes("acp")
          ? [
              {
                sessionId: "s1",
                title: "Wire ACP bridge",
                engine: "antigravity",
                updatedAt: 1_700_000_000_000,
                snippet: "Bridged session/request_permission",
              },
            ]
          : [],
    });

    try {
      const configs = await srv.buildAcpMcpServerConfig(tmp, "native");
      assert.equal(configs.length, 1);
      const httpCfg = configs[0]!;
      assert.equal(httpCfg.type, "http");
      if (httpCfg.type !== "http") return;

      // WSL skips loopback HTTP config gracefully
      assert.deepEqual(await srv.buildAcpMcpServerConfig(tmp, "wsl"), []);

      // 1) Unauthorized rejected
      const unauth = await fetch(httpCfg.url, { method: "POST", body: "{}" });
      assert.equal(unauth.status, 401);

      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: httpCfg.headers![0]!.value,
      };

      // 2) initialize
      const initRes = await fetch(httpCfg.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      assert.equal(initRes.status, 200);
      const initBody = (await initRes.json()) as { result: { serverInfo: { name: string } } };
      assert.equal(initBody.result.serverInfo.name, "larry-memory");

      // 3) tools/list
      const listRes = await fetch(httpCfg.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      const listBody = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
      assert.equal(listBody.result.tools.length, 4);

      // 4) save_note -> get_context
      await fetch(httpCfg.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "larry_memory_save_note", arguments: { note: "Use NDJSON stdio for ACP." } },
        }),
      });

      const ctxRes = await fetch(httpCfg.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "larry_memory_get_context", arguments: {} },
        }),
      });
      const ctxBody = (await ctxRes.json()) as { result: { content: Array<{ text: string }> } };
      assert.match(ctxBody.result.content[0]!.text, /Prefers strict TypeScript/);
      assert.match(ctxBody.result.content[0]!.text, /Use NDJSON stdio for ACP/);

      // 5) search_history
      const histRes = await fetch(httpCfg.url, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "larry_memory_search_history", arguments: { query: "acp" } },
        }),
      });
      const histBody = (await histRes.json()) as { result: { content: Array<{ text: string }> } };
      assert.match(histBody.result.content[0]!.text, /Wire ACP bridge/);
    } finally {
      await srv.close();
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {}
    }
  });
});
