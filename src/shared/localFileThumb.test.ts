import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LOCAL_FILE_THUMB_MAX_EDGE,
  LOCAL_FILE_THUMB_MIN_EDGE,
  parseLocalFileThumbEdge,
} from "./localFileThumb.js";

describe("parseLocalFileThumbEdge", () => {
  it("returns null when the query param is absent or malformed", () => {
    assert.equal(parseLocalFileThumbEdge(null), null);
    assert.equal(parseLocalFileThumbEdge(""), null);
    assert.equal(parseLocalFileThumbEdge("abc"), null);
    assert.equal(parseLocalFileThumbEdge("-64"), null);
    assert.equal(parseLocalFileThumbEdge("0"), null);
    assert.equal(parseLocalFileThumbEdge("12.5"), null);
  });

  it("parses positive integers and clamps to the supported range", () => {
    assert.equal(parseLocalFileThumbEdge("128"), 128);
    assert.equal(parseLocalFileThumbEdge(" 160 "), 160);
    assert.equal(parseLocalFileThumbEdge("4"), LOCAL_FILE_THUMB_MIN_EDGE);
    assert.equal(parseLocalFileThumbEdge("9999"), LOCAL_FILE_THUMB_MAX_EDGE);
  });
});
