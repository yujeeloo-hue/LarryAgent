import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEMO_ANNOTATE_SCRIPT_ATTR,
  injectDemoAnnotateBridge,
} from "./demoAnnotateBridge.js";

describe("injectDemoAnnotateBridge", () => {
  it("injects a syntactically valid bridge script before </body> and stays idempotent", () => {
    const source = "<!doctype html><html><body><main>Hello</main></body></html>";
    const injected = injectDemoAnnotateBridge(source);
    assert.ok(injected.includes(DEMO_ANNOTATE_SCRIPT_ATTR));
    const scriptIdx = injected.indexOf(DEMO_ANNOTATE_SCRIPT_ATTR);
    const bodyCloseIdx = injected.lastIndexOf("</body>");
    assert.ok(scriptIdx > 0 && scriptIdx < bodyCloseIdx);

    // Idempotent if called again
    assert.equal(injectDemoAnnotateBridge(injected), injected);

    // Bridge JS parses cleanly
    const match = injected.match(/<script[^>]*>([\s\S]*?)<\/script>/);
    assert.ok(match?.[1]);
    assert.doesNotThrow(() => new Function(match[1]!));
  });

  it("handles HTML without </body> or </html> cleanly", () => {
    const beforeHtmlClose = injectDemoAnnotateBridge("<html><div>Demo</div></html>");
    assert.ok(beforeHtmlClose.indexOf(DEMO_ANNOTATE_SCRIPT_ATTR) < beforeHtmlClose.indexOf("</html>"));

    const bare = injectDemoAnnotateBridge("<div>Fragment</div>");
    assert.ok(bare.includes(DEMO_ANNOTATE_SCRIPT_ATTR));
  });
});
