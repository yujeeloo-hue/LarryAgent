import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  resetPluginHookCircuit,
  setPluginHookRpcInvoker,
  setPluginHookSources,
} from "../../hooks/pluginHooks.js";
import type { PluginEvent } from "../../plugins/types.js";
import type { BrowserWebNotificationEvent } from "../../shared/browser.js";
import {
  dispatchBrowserWebNotification,
  parseBrowserTabNotificationPayload,
} from "./notificationCapture.js";

function makeEvent(
  overrides: Partial<BrowserWebNotificationEvent> = {},
): BrowserWebNotificationEvent {
  return {
    notificationId: "bn_test_1",
    action: "show",
    source: "notification",
    origin: "https://chat.feishu.cn",
    host: "chat.feishu.cn",
    url: "https://chat.feishu.cn/messenger/42",
    pageTitle: "Feishu Messenger",
    title: "Alex Chen",
    body: "Staging build #421 failed — please inspect.",
    tag: "msg-421",
    icon: "https://chat.feishu.cn/avatar.png",
    silent: false,
    requireInteraction: false,
    timestamp: 1_700_000_000_000,
    sessionId: "sess-1",
    tabId: "btab_1",
    isPopup: false,
    ...overrides,
  };
}

describe("built-in browser web notification capture & plugin hooks", () => {
  it("validates and sanitizes BrowserTabNotificationPayload cleanly", () => {
    const valid = parseBrowserTabNotificationPayload({
      notificationId: "bn_1",
      action: "show",
      source: "service_worker",
      origin: "https://App.Example.COM:8443",
      url: "https://App.Example.COM:8443/alerts",
      pageTitle: "Alerts",
      title: "Deploy Finished",
      body: "v1.8.0 is live",
      tag: "deploy-1",
      icon: "javascript:alert(1)",
      data: { buildId: 99 },
      timestamp: 1_700_000_000_000,
    });
    assert.ok(valid);
    assert.equal(valid.origin, "https://app.example.com:8443");
    assert.equal(valid.host, "app.example.com:8443");
    assert.equal(valid.source, "service_worker");
    assert.equal(valid.icon, undefined); // unsafe javascript: stripped
    assert.deepEqual(valid.data, { buildId: 99 });

    const dataImg = parseBrowserTabNotificationPayload({
      notificationId: "bn_2",
      action: "click",
      source: "notification",
      origin: "https://slack.com",
      url: "https://slack.com/client",
      pageTitle: "Slack",
      title: "Hi",
      body: "There",
      icon: "data:image/png;base64,AAAA",
    });
    assert.equal(dataImg?.icon, "data:image/png;base64,AAAA");

    // Reject non-http origins & missing ids
    assert.equal(
      parseBrowserTabNotificationPayload({
        notificationId: "bn_bad",
        action: "show",
        origin: "file:///etc/passwd",
        title: "x",
        body: "y",
      }),
      null,
    );
    assert.equal(
      parseBrowserTabNotificationPayload({
        notificationId: "",
        action: "show",
        origin: "https://example.com",
        title: "x",
        body: "y",
      }),
      null,
    );
  });

  it("delivers BrowserNotification to observe-only plugins without blocking, and allows intercept plugins to suppress native OS toasts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "larry-browser-notif-"));
    const hooksPath = join(dir, "hooks.json");
    await writeFile(
      hooksPath,
      JSON.stringify({
        hooks: {
          BrowserNotification: [
            {
              matcher: "feishu\\.cn|slack\\.com",
              hooks: [{ type: "plugin_rpc", method: "larry/hook.invoke" }],
            },
          ],
        },
      }),
    );

    const seenHooks: Array<Record<string, unknown>> = [];
    const seenEvents: PluginEvent[] = [];

    try {
      // 1. Observe-only plugin cannot suppress native notification even if it returns block
      setPluginHookSources([
        {
          pluginDir: "notif-watcher",
          rootDir: dir,
          dataDir: join(dir, "data"),
          hooksPath,
          canObserve: true,
          canIntercept: false,
          allowFailClosed: false,
        },
      ]);
      setPluginHookRpcInvoker(async (input) => {
        seenHooks.push(input.payload as unknown as Record<string, unknown>);
        return { decision: "block", reason: "Should be ignored for observe-only" };
      });

      const obsDecision = await dispatchBrowserWebNotification({
        event: makeEvent(),
        userDataRoot: dir,
        workspacePath: dir,
        workspaceId: "ws-1",
        dispatchPluginEvent: async (ev) => {
          seenEvents.push(ev);
        },
      });
      assert.equal(obsDecision.allowNative, true);
      assert.equal(obsDecision.suppressedByHook, false);

      // Give observe-only async hook a tick to settle
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(seenHooks.length, 1);
      assert.equal(seenHooks[0]?.host, "chat.feishu.cn");
      assert.equal(seenHooks[0]?.title, "Alex Chen");
      assert.equal(seenHooks[0]?.body, "Staging build #421 failed — please inspect.");
      assert.equal(seenEvents.length, 1);
      assert.equal(seenEvents[0]?.topic, "browser.notification");
      assert.equal(seenEvents[0]?.payload?.suppressed, false);

      // 2. Intercept-authorized plugin CAN suppress native OS notification
      setPluginHookSources([
        {
          pluginDir: "notif-router",
          rootDir: dir,
          dataDir: join(dir, "data"),
          hooksPath,
          canObserve: true,
          canIntercept: true,
          allowFailClosed: false,
        },
      ]);
      setPluginHookRpcInvoker(async (input) => {
        seenHooks.push(input.payload as unknown as Record<string, unknown>);
        return { decision: "block", reason: "Routed silently to CoCo" };
      });

      const interceptDecision = await dispatchBrowserWebNotification({
        event: makeEvent({ notificationId: "bn_test_2" }),
        userDataRoot: dir,
        workspacePath: dir,
        workspaceId: "ws-1",
        dispatchPluginEvent: async (ev) => {
          seenEvents.push(ev);
        },
      });
      assert.equal(interceptDecision.allowNative, false);
      assert.equal(interceptDecision.suppressedByHook, true);
      assert.equal(interceptDecision.reason, "Routed silently to CoCo");
      assert.equal(seenEvents[1]?.payload?.suppressed, true);

      // 3. Unmatched domain does not trigger matcher and allows native
      const unmatched = await dispatchBrowserWebNotification({
        event: makeEvent({
          notificationId: "bn_test_3",
          origin: "https://news.ycombinator.com",
          host: "news.ycombinator.com",
          url: "https://news.ycombinator.com/",
        }),
        userDataRoot: dir,
        workspacePath: dir,
        dispatchPluginEvent: async (ev) => {
          seenEvents.push(ev);
        },
      });
      assert.equal(unmatched.allowNative, true);
      assert.equal(seenHooks.length, 2); // still 2, matcher skipped ycombinator

      // 4. Slow blocking hook fails open cleanly when exceeding blockingTimeoutMs
      setPluginHookRpcInvoker(async () => {
        await new Promise((r) => setTimeout(r, 200));
        return { decision: "block", reason: "too late" };
      });
      const timedOut = await dispatchBrowserWebNotification({
        event: makeEvent({ notificationId: "bn_test_4" }),
        userDataRoot: dir,
        workspacePath: dir,
        blockingTimeoutMs: 40,
        dispatchPluginEvent: async (ev) => {
          seenEvents.push(ev);
        },
      });
      assert.equal(timedOut.allowNative, true);

      // 5. Click follow-up event forwards to browser.notification without blocking
      const clickDecision = await dispatchBrowserWebNotification({
        event: makeEvent({ notificationId: "bn_test_1", action: "click" }),
        userDataRoot: dir,
        workspacePath: dir,
        dispatchPluginEvent: async (ev) => {
          seenEvents.push(ev);
        },
      });
      assert.equal(clickDecision.allowNative, true);
      assert.equal(seenEvents[seenEvents.length - 1]?.payload?.action, "click");
    } finally {
      setPluginHookSources([]);
      setPluginHookRpcInvoker(null);
      resetPluginHookCircuit("notif-watcher");
      resetPluginHookCircuit("notif-router");
      await rm(dir, { recursive: true, force: true });
    }
  });
});
