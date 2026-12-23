import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { browserOverlayPageHtml, browserOverlayPageUrl } from "./overlayPage.js";
import { closeViewSafely, liveWebContents } from "./viewLifecycle.js";

describe("Browser overlay page UI", () => {
  it("renders the Computer Use canvas cursor without an element highlight box", () => {
    const html = browserOverlayPageHtml();
    assert.ok(html.includes('id="cu-cursor"'));
    assert.ok(html.includes('id="cursor-portal"'));
    assert.ok(html.includes("--cu-frame-radius"));
    assert.ok(html.includes('id="stop-btn"'));
    assert.ok(html.includes("ai-blob b6"));
    assert.ok(html.includes("UI_STRINGS"));
    assert.equal(html.includes("pill-status"), false);
    assert.equal(html.includes("pill-dot"), false);
    assert.ok(html.includes("M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5"));
    assert.equal(html.includes("active-rect"), false);
    assert.equal(html.includes("activeRect"), false);
    const portalMatch = html.match(/<script type="application\/json" id="cursor-portal">([\s\S]*?)<\/script>/);
    assert.ok(portalMatch?.[1]);
    const portalJson = JSON.parse(portalMatch[1]) as { offset?: number[]; wake?: unknown };
    assert.equal(Array.isArray(portalJson.offset), true);
    assert.ok(portalJson.wake);
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.equal(scriptMatches.length, 1);
    assert.doesNotThrow(() => new Function(scriptMatches[0]![1]!));
    assert.ok(browserOverlayPageUrl().startsWith("data:text/html;charset=utf-8;base64,"));
  });
});

describe("Browser WebContentsView teardown safety", () => {
  it("returns null and does not throw when view.webContents is undefined or already destroyed during quit", () => {
    assert.equal(liveWebContents(null), null);
    assert.equal(liveWebContents(undefined), null);
    assert.equal(liveWebContents({ webContents: undefined }), null);
    assert.equal(
      liveWebContents({
        get webContents(): undefined {
          throw new Error("Object has been destroyed");
        },
      }),
      null,
    );
    assert.equal(
      liveWebContents({
        webContents: {
          isDestroyed: () => true,
          close: () => assert.fail("should not close destroyed webContents"),
        },
      }),
      null,
    );

    // Must not throw during before-quit teardown when Electron already cleared webContents
    assert.doesNotThrow(() => closeViewSafely({ webContents: undefined }));
    assert.doesNotThrow(() =>
      closeViewSafely({
        webContents: {
          isDestroyed: () => true,
          close: () => assert.fail("should not close destroyed webContents"),
        },
      }),
    );
  });

  it("detaches attached debugger and closes live webContents cleanly", () => {
    let detached = false;
    let closed = false;
    closeViewSafely({
      webContents: {
        isDestroyed: () => false,
        debugger: {
          isAttached: () => true,
          detach: () => {
            detached = true;
          },
        },
        close: () => {
          closed = true;
        },
      },
    });
    assert.equal(detached, true);
    assert.equal(closed, true);
  });
});
