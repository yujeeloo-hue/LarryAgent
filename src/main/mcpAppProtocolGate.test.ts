import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  clearMcpAppDocuments,
  registerMcpAppDocument,
  resolveMcpAppDocumentResponse,
} from "./mcpAppProtocolGate.js";

describe("mcpAppProtocolGate", () => {
  afterEach(() => {
    clearMcpAppDocuments();
  });

  it("registers an unguessable jellybot-mcp-app://view/<token> URL and serves it with strict headers", () => {
    const csp = "default-src 'none'; script-src 'self' 'unsafe-inline'";
    const url = registerMcpAppDocument("<!doctype html><script>1</script>", csp, 1000);
    assert.match(url, /^jellybot-mcp-app:\/\/view\/[a-f0-9]{48}$/);

    const ok = resolveMcpAppDocumentResponse(url, "GET", 1500);
    assert.equal(ok.status, 200);
    assert.equal(ok.body, "<!doctype html><script>1</script>");
    assert.equal(ok.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(ok.headers["content-security-policy"], csp);
    assert.equal(ok.headers["x-content-type-options"], "nosniff");
    assert.equal(ok.headers["cache-control"], "no-store");
    assert.equal(ok.headers["referrer-policy"], "no-referrer");

    const head = resolveMcpAppDocumentResponse(url, "HEAD", 1500);
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
  });

  it("rejects wrong methods, hosts, malformed paths, and expired tokens", () => {
    const url = registerMcpAppDocument("<p>hi</p>", "default-src 'none'", 1000);
    assert.equal(resolveMcpAppDocumentResponse(url, "POST", 1000).status, 405);
    assert.equal(resolveMcpAppDocumentResponse("jellybot-mcp-app://other/abc", "GET", 1000).status, 404);
    assert.equal(resolveMcpAppDocumentResponse("jellybot-mcp-app://view/../etc/passwd", "GET", 1000).status, 404);
    assert.equal(resolveMcpAppDocumentResponse("https://view/abc", "GET", 1000).status, 404);
    assert.equal(resolveMcpAppDocumentResponse(url, "GET", 1000 + 2 * 60 * 1000 + 1).status, 404);
  });

  it("evicts oldest documents beyond max capacity", () => {
    const first = registerMcpAppDocument("first", "default-src 'none'", 1000);
    for (let i = 0; i < 64; i++) {
      registerMcpAppDocument(`doc-${i}`, "default-src 'none'", 1000 + i);
    }
    assert.equal(resolveMcpAppDocumentResponse(first, "GET", 2000).status, 404);
  });
});
