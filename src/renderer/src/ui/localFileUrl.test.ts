import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LOCAL_FILE_THUMB_EDGE, localFileMediaUrl } from "./localFileUrl.js";

describe("localFileMediaUrl", () => {
  it("builds a plain media URL without options", () => {
    const url = new URL(localFileMediaUrl("/repo/out/hero.png"));
    assert.equal(url.protocol, "jellybot-file:");
    assert.equal(url.searchParams.get("path"), "/repo/out/hero.png");
    assert.equal(url.searchParams.has("thumb"), false);
  });

  it("appends the thumbnail edge budget (rounded) when requested", () => {
    const url = new URL(
      localFileMediaUrl("/repo/out/hero.png", { thumb: LOCAL_FILE_THUMB_EDGE.dockPeek }),
    );
    assert.equal(url.searchParams.get("thumb"), "128");
    const rounded = new URL(localFileMediaUrl("/repo/a.png", { thumb: 127.6 }));
    assert.equal(rounded.searchParams.get("thumb"), "128");
  });

  it("keeps annotate and thumb query params independent", () => {
    const url = new URL(
      localFileMediaUrl("/repo/demo/index.html", { annotate: true, thumb: 160 }),
    );
    assert.equal(url.searchParams.get("annotate"), "1");
    assert.equal(url.searchParams.get("thumb"), "160");
  });
});
