import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { configureControlPlaneRoot } from "../tools/policy/controlPlane.js";
import { PluginHostRpcServer } from "./hostRpc.js";
import { PLUGIN_RPC_ERROR_CODES, type PluginPermission, type PluginPermissionDecision } from "./types.js";

async function rpcCall(
  server: PluginHostRpcServer,
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  return server.handleRpcRequest({
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    rawBody: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

describe("PluginHostRpcServer", () => {
  it("enforces Bearer auth, flat permissions, control-plane hard blocks, fullPermissions:false, and headless ui.open", async () => {
    const appData = await mkdtemp(join(tmpdir(), "larry-host-rpc-"));
    configureControlPlaneRoot(appData);

    const server = new PluginHostRpcServer();
    const permTable = new Map<
      PluginPermission,
      { declared: boolean; decision: PluginPermissionDecision }
    >([
      ["memory.read", { declared: true, decision: "allow" }],
      ["memory.write", { declared: true, decision: "deny" }],
      ["session.wake", { declared: true, decision: "ask" }],
      ["tools.invoke", { declared: true, decision: "allow" }],
      ["llm.invoke", { declared: true, decision: "ask" }],
      ["notify", { declared: false, decision: "allow" }],
      ["browser.inject", { declared: true, decision: "deny" }],
      ["coco.wake", { declared: true, decision: "deny" }],
    ]);

    let confirmAnswer = false;
    let wakeCaptured: { fullPermissions: false; text: string } | null = null;
    let callbackCaptured: {
      fullPermissions: false;
      sessionId: string;
      event?: string;
      callbackId: string;
      toolCallId?: string;
    } | null = null;
    let workspaceScope: string[] = [];
    let llmCaptured: { llmProviderId: string | null; prompt: unknown } | null = null;
    let loggedEntry: Record<string, unknown> | null = null;
    let badgeCaptured: { pluginDir: string; count: number; entrypointId?: string } | null = null;
    let cocoEventCaptured: Record<string, unknown> | null = null;
    let isHeadless = false;

    server.configure({
      permissionCheck: (_dir, perm) => {
        const entry = permTable.get(perm);
        return {
          declared: entry?.declared ?? false,
          decision: entry?.decision ?? "deny",
          workspaceIds: workspaceScope,
        };
      },
      ports: {
        get isHeadless() {
          return isHeadless;
        },
        getEnvironment: () => ({
          language: "zh",
          locale: "zh-CN",
          platform: "win32",
          arch: "x64",
          theme: "light",
          accent: "#006bd6",
          onAccent: "#ffffff",
        }),
        writeLog: (entry) => {
          loggedEntry = entry as unknown as Record<string, unknown>;
        },
        getSessionWorkspaceId: (sid) => {
          if (sid === "sess-ok") return "ws-1";
          if (sid === "sess-other") return "ws-2";
          return null;
        },
        readMemory: async () => ({ user: "profile", project: "notes" }),
        wakeSession: async (req) => {
          wakeCaptured = { fullPermissions: req.fullPermissions, text: req.text };
          return { ok: true };
        },
        deliverSessionCallback: async (req) => {
          callbackCaptured = {
            fullPermissions: req.fullPermissions,
            sessionId: req.event.sessionId,
            ...(req.event.event ? { event: req.event.event } : {}),
            callbackId: req.event.callbackId,
            ...(req.event.toolCallId ? { toolCallId: req.event.toolCallId } : {}),
          };
          return {
            ok: true,
            sessionId: req.event.sessionId,
            callbackId: req.event.callbackId,
            delivery: req.event.trigger ? "started" : "recorded",
          };
        },
        emitCocoEvent: async ({ event }) => {
          cocoEventCaptured = event as unknown as Record<string, unknown>;
          return {
            ok: true,
            eventId: event.eventId,
            delivery: "accepted",
          };
        },
        callBuiltinTool: async (req) => ({ invoked: req.toolName }),
        getAssignedLlmProviderId: () => "assigned-fast-model",
        completeLlm: async (req) => {
          llmCaptured = {
            llmProviderId: req.llmProviderId,
            prompt: req.request.messages[0]?.content,
          };
          return { content: "opaque-reply" };
        },
        openSurface: async () => undefined,
        setDockBadge: (req) => {
          badgeCaptured = req;
          return {
            ok: true,
            count: req.count,
            ...(req.entrypointId ? { entrypointId: req.entrypointId } : {}),
          };
        },
        listBrowserTabs: () => [
          {
            sessionId: "sess-ok",
            tabId: "btab_1",
            title: "Example",
            url: "https://example.com/app",
            host: "example.com",
            isActive: true,
            isLoading: false,
            injectedIds: ["site-observer"],
          },
        ],
        openBrowserTab: async ({ request }) => ({
          ok: true,
          sessionId: request.sessionId ?? "sess-ok",
          tabId: "btab_1",
          url: request.url,
          reused: true,
        }),
        sendBrowserSignal: async ({ request }) => ({
          ok: true,
          sessionId: request.sessionId ?? "sess-ok",
          tabId: request.tabId ?? "btab_1",
          result: { echoed: request.command, payload: request.payload ?? null },
        }),
        confirmPluginAction: async () => confirmAnswer,
      },
    });

    try {
      const token = server.issueToken("demo-plugin");

      // 1. Missing/wrong token → 401 + -32001
      const noAuth = await rpcCall(server, null, "memory.read");
      assert.equal(noAuth.status, 401);
      assert.equal(
        (noAuth.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      // 2. Allowed memory.read succeeds
      const okMem = await rpcCall(server, token, "memory.read", { scope: "user" });
      assert.equal(okMem.status, 200);
      assert.deepEqual(okMem.body.result, { user: "profile", project: "notes" });

      // 3. Undeclared permission → -32001
      const undeclared = await rpcCall(server, token, "notify", { body: "hi" });
      assert.equal(
        (undeclared.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      // 4. Denied permission → -32001
      const denied = await rpcCall(server, token, "memory.write", {
        scope: "user",
        content: "x",
      });
      assert.equal(
        (denied.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      // 5. Ask permission rejected → -32002
      confirmAnswer = false;
      const askRejected = await rpcCall(server, token, "session.wake", { text: "wake up" });
      assert.equal(
        (askRejected.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
      );

      // 6. Ask permission approved → fullPermissions MUST be false
      confirmAnswer = true;
      const askApproved = await rpcCall(server, token, "session.wake", { text: "run check" });
      assert.deepEqual(askApproved.body.result, { ok: true });
      assert.deepEqual(wakeCaptured, { fullPermissions: false, text: "run check" });

      // 7. Control-plane hard-block on tools.call targeting plugins.json → -32001
      const cpBlocked = await rpcCall(server, token, "tools.call", {
        name: "write_file",
        arguments: { path: join(appData, "plugins.json"), content: "{}" },
      });
      assert.equal(
        (cpBlocked.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      // 8. Cross-plugin ${PLUGIN_DATA} hard-block → -32001
      const otherDataBlocked = await rpcCall(server, token, "tools.call", {
        name: "read_file",
        arguments: { path: join(appData, "plugin-data", "other-plugin", "secret.db") },
      });
      assert.equal(
        (otherDataBlocked.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      // 9. Self ${PLUGIN_DATA} allowed
      const selfDataOk = await rpcCall(server, token, "tools.call", {
        name: "read_file",
        arguments: { path: join(appData, "plugin-data", "demo-plugin", "cache.json") },
      });
      assert.deepEqual(selfDataOk.body.result, { invoked: "read_file" });

      // 10. Blocked escalation tool → -32001
      const escBlocked = await rpcCall(server, token, "tools.call", {
        name: "request_full_permissions",
        arguments: {},
      });
      assert.equal(
        (escBlocked.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      // 11. llm.complete enforces llm.invoke (ask -> reject -32002, approve -> opaque response with assigned provider)
      confirmAnswer = false;
      const llmRejected = await rpcCall(server, token, "llm.complete", {
        prompt: "Classify this bug",
      });
      assert.equal(
        (llmRejected.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
      );

      confirmAnswer = true;
      const llmOk = await rpcCall(server, token, "llm.complete", {
        prompt: "Classify this bug",
        model: "ignored-model-hint",
      });
      assert.deepEqual(llmOk.body.result, { content: "opaque-reply" });
      assert.deepEqual(llmCaptured, {
        llmProviderId: "assigned-fast-model",
        prompt: "Classify this bug",
      });

      // 11b. session.callback validates session, enforces session.wake & workspace scope, and forces fullPermissions: false
      const unknownSess = await rpcCall(server, token, "session.callback", {
        sessionId: "sess-missing",
        text: "done",
      });
      assert.equal(
        (unknownSess.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      confirmAnswer = false;
      const cbRejected = await rpcCall(server, token, "session.callback", {
        sessionId: "sess-ok",
        event: "ci.done",
        text: "passed",
      });
      assert.equal(
        (cbRejected.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
      );

      confirmAnswer = true;
      workspaceScope = ["ws-1"];
      const cbCrossWs = await rpcCall(server, token, "session.callback", {
        sessionId: "sess-other",
        text: "should block",
      });
      assert.equal(
        (cbCrossWs.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const cbOk = await rpcCall(server, token, "session.callback", {
        sessionId: "sess-ok",
        event: "ci.done",
        callbackId: "cb-99",
        toolCallId: "tc-1",
        text: "Build passed",
        payload: { green: true },
      });
      assert.deepEqual(cbOk.body.result, {
        ok: true,
        sessionId: "sess-ok",
        callbackId: "cb-99",
        delivery: "started",
      });
      assert.deepEqual(callbackCaptured, {
        fullPermissions: false,
        sessionId: "sess-ok",
        event: "ci.done",
        callbackId: "cb-99",
        toolCallId: "tc-1",
      });
      workspaceScope = [];

      // 11c. env.get returns current language, OS, and theme without requiring a permission
      const envRes = await rpcCall(server, token, "env.get");
      assert.deepEqual(envRes.body.result, {
        language: "zh",
        locale: "zh-CN",
        platform: "win32",
        arch: "x64",
        theme: "light",
        accent: "#006bd6",
        onAccent: "#ffffff",
      });

      // 11d. log.write requires no permission, defaults level to info, sanitizes event & nested secrets
      const badLog = await rpcCall(server, token, "log.write", { message: "   " });
      assert.equal(
        (badLog.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const badLogData = await rpcCall(server, token, "log.write", {
        message: "hi",
        data: ["not-an-object"],
      });
      assert.equal(
        (badLogData.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const okLog = await rpcCall(server, token, "log.write", {
        event: "sync/run #1",
        message: "Synced items",
        data: { count: 3, nested: { apiKey: "sk-secret", token: "tok", ok: true } },
      });
      assert.deepEqual(okLog.body.result, { ok: true });
      assert.deepEqual(loggedEntry, {
        pluginDir: "demo-plugin",
        level: "info",
        event: "sync_run__1",
        message: "Synced items",
        data: {
          count: 3,
          nested: { apiKey: "[redacted]", token: "[redacted]", ok: true },
        },
      });

      // 12. ui.open in headless mode → -32003
      isHeadless = true;
      const headlessUi = await rpcCall(server, token, "ui.open", {
        surfaceType: "aux_pane",
      });
      assert.equal(
        (headlessUi.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      // 12a. ui.setBadge validates count, normalizes negative/null to 0, and supports entrypointId
      const badBadge = await rpcCall(server, token, "ui.setBadge", { count: "5" });
      assert.equal(
        (badBadge.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const setBadgeRes = await rpcCall(server, token, "ui.setBadge", {
        count: 7.9,
        entrypointId: "pane",
      });
      assert.deepEqual(setBadgeRes.body.result, {
        ok: true,
        count: 7,
        entrypointId: "pane",
      });
      assert.deepEqual(badgeCaptured, {
        pluginDir: "demo-plugin",
        count: 7,
        entrypointId: "pane",
      });

      const clearBadgeRes = await rpcCall(server, token, "ui.setBadge", { count: -3 });
      assert.deepEqual(clearBadgeRes.body.result, { ok: true, count: 0 });
      assert.deepEqual(badgeCaptured, { pluginDir: "demo-plugin", count: 0 });

      const nullBadgeRes = await rpcCall(server, token, "ui.setBadge", { count: null });
      assert.deepEqual(nullBadgeRes.body.result, { ok: true, count: 0 });

      // 12b. browser.* RPCs enforce browser.inject permission and validate URLs & payloads
      const browserDenied = await rpcCall(server, token, "browser.listTabs");
      assert.equal(
        (browserDenied.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      permTable.set("browser.inject", { declared: true, decision: "ask" });
      confirmAnswer = false;
      const browserRejected = await rpcCall(server, token, "browser.open", {
        url: "https://example.com/",
      });
      assert.equal(
        (browserRejected.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
      );

      permTable.set("browser.inject", { declared: true, decision: "allow" });
      const badProtocol = await rpcCall(server, token, "browser.open", {
        url: "file:///etc/passwd",
      });
      assert.equal(
        (badProtocol.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const listTabsRes = await rpcCall(server, token, "browser.listTabs");
      assert.equal(
        ((listTabsRes.body.result as { tabs: unknown[] }).tabs).length,
        1,
      );

      const openTabRes = await rpcCall(server, token, "browser.open", {
        url: "https://example.com/chat",
        reuseHosts: ["example.com"],
        reveal: true,
      });
      assert.deepEqual(openTabRes.body.result, {
        ok: true,
        sessionId: "sess-ok",
        tabId: "btab_1",
        url: "https://example.com/chat",
        reused: true,
      });

      const signalRes = await rpcCall(server, token, "browser.sendSignal", {
        injectionId: "site-observer",
        command: "ping",
        payload: { seq: 7 },
      });
      assert.deepEqual(signalRes.body.result, {
        ok: true,
        sessionId: "sess-ok",
        tabId: "btab_1",
        result: { echoed: "ping", payload: { seq: 7 } },
      });

      // 12c. coco.emitEvent enforces coco.wake permission & validates payload/reply fields
      const cocoDenied = await rpcCall(server, token, "coco.emitEvent", {
        event: "msg.received",
        text: "Hello CoCo",
      });
      assert.equal(
        (cocoDenied.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.PERMISSION_DENIED,
      );

      permTable.set("coco.wake", { declared: true, decision: "ask" });
      confirmAnswer = false;
      const cocoRejected = await rpcCall(server, token, "coco.emitEvent", {
        event: "msg.received",
        text: "Hello CoCo",
      });
      assert.equal(
        (cocoRejected.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.USER_REJECTED,
      );

      permTable.set("coco.wake", { declared: true, decision: "allow" });
      const cocoEmpty = await rpcCall(server, token, "coco.emitEvent", {
        event: "msg.received",
      });
      assert.equal(
        (cocoEmpty.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const cocoMissingConv = await rpcCall(server, token, "coco.emitEvent", {
        event: "msg.received",
        text: "Need reply",
        reply: { supported: true },
      });
      assert.equal(
        (cocoMissingConv.body.error as { code: number }).code,
        PLUGIN_RPC_ERROR_CODES.INVALID_STATE,
      );

      const cocoOk = await rpcCall(server, token, "coco.emitEvent", {
        event: "msg.received",
        eventId: "evt-42",
        title: "New message",
        text: "Please check build status",
        payload: { channel: "ops" },
        reply: {
          supported: true,
          mode: "optional",
          conversationId: "conv-7",
          senderName: "Alex",
        },
        contextHints: {
          tools: ["get_history"],
          args: { channel: "ops" },
        },
      });
      assert.deepEqual(cocoOk.body.result, {
        ok: true,
        eventId: "evt-42",
        delivery: "accepted",
      });
      const capturedCoco = cocoEventCaptured as Record<string, unknown> | null;
      assert.equal(capturedCoco?.pluginDir, "demo-plugin");
      assert.equal(capturedCoco?.event, "msg.received");
      assert.equal(capturedCoco?.eventId, "evt-42");

      // 12. Revoked token is immediately rejected with 401
      server.revokeToken("demo-plugin");
      const revoked = await rpcCall(server, token, "memory.read", { scope: "user" });
      assert.equal(revoked.status, 401);
    } finally {
      await server.stop();
      configureControlPlaneRoot(null);
      await rm(appData, { recursive: true, force: true });
    }
  });
});
