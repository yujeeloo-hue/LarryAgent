import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  filterBrowserHistory,
  formatBrowserHistoryUrlDisplay,
  normalizeBrowserHistoryUrl,
  sanitizeBrowserHistoryFavicon,
} from "../../shared/browser.js";
import { BrowserHistoryStore } from "./historyStore.js";

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "jellybot-browser-history-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("Browser history helpers", () => {
  it("normalizes allowed http/https URLs and rejects unsafe or blank ones", () => {
    assert.equal(normalizeBrowserHistoryUrl("https://example.com"), "https://example.com/");
    assert.equal(
      normalizeBrowserHistoryUrl("  http://localhost:3000/app?x=1  "),
      "http://localhost:3000/app?x=1",
    );
    assert.equal(normalizeBrowserHistoryUrl("about:blank"), null);
    assert.equal(normalizeBrowserHistoryUrl("file:///etc/passwd"), null);
    assert.equal(normalizeBrowserHistoryUrl("javascript:alert(1)"), null);
    assert.equal(normalizeBrowserHistoryUrl("data:text/html,hi"), null);
    assert.equal(normalizeBrowserHistoryUrl(""), null);
    assert.equal(
      normalizeBrowserHistoryUrl(`https://example.com/${"a".repeat(2100)}`),
      null,
    );
  });

  it("sanitizes favicons and formats compact display URLs", () => {
    assert.equal(
      sanitizeBrowserHistoryFavicon("https://example.com/favicon.ico"),
      "https://example.com/favicon.ico",
    );
    assert.equal(sanitizeBrowserHistoryFavicon("data:image/png;base64,abc"), undefined);
    assert.equal(sanitizeBrowserHistoryFavicon("javascript:1"), undefined);
    assert.equal(formatBrowserHistoryUrlDisplay("https://example.com/"), "example.com");
    assert.equal(
      formatBrowserHistoryUrlDisplay("https://example.com/docs?q=1"),
      "example.com/docs?q=1",
    );
  });

  it("filters and ranks history by host prefix, prefix, substring, and recency", () => {
    const entries = [
      { url: "https://docs.example.com/github-guide", title: "Guide", visitCount: 1, lastVisitedAt: 300 },
      { url: "https://github.com/org/repo", title: "Repo", visitCount: 2, lastVisitedAt: 100 },
      { url: "https://example.com/", title: "GitHub Notes", visitCount: 3, lastVisitedAt: 200 },
      { url: "https://news.ycombinator.com/", title: "HN", visitCount: 1, lastVisitedAt: 400 },
    ];
    assert.deepEqual(
      filterBrowserHistory(entries, "git").map((e) => e.url),
      [
        "https://github.com/org/repo",
        "https://example.com/",
        "https://docs.example.com/github-guide",
      ],
    );
    assert.deepEqual(
      filterBrowserHistory(entries, "", { limit: 2, excludeUrl: "https://docs.example.com/github-guide" }).map(
        (e) => e.url,
      ),
      ["https://github.com/org/repo", "https://example.com/"],
    );
  });
});

describe("BrowserHistoryStore", () => {
  it("persists visits, preserves metadata on blank updates, reloads from disk, and enforces maxEntries", async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, "nested", "browser-history.json");
      let clock = 1000;
      const changes: number[] = [];
      const store = new BrowserHistoryStore({
        filePath,
        maxEntries: 2,
        debounceMs: 10,
        now: () => ++clock,
        onChanged: (entries) => changes.push(entries.length),
      });

      await store.recordVisit({ url: "https://a.example.com", title: "Alpha" });
      await store.recordVisit({
        url: "https://a.example.com/",
        title: "",
        incrementVisit: false,
      });
      await store.updateMetadata("https://a.example.com", {
        favicon: "https://a.example.com/fav.ico",
      });
      await store.recordVisit({ url: "https://b.example.com", title: "Beta" });
      await store.recordVisit({ url: "https://c.example.com", title: "Gamma" });
      await store.recordVisit({ url: "https://b.example.com", title: "" });
      await store.flush();

      const reloaded = new BrowserHistoryStore({ filePath, maxEntries: 5, debounceMs: 0 });
      const items = await reloaded.list();
      assert.equal(items.length, 2);
      assert.equal(items[0]!.url, "https://b.example.com/");
      assert.equal(items[0]!.title, "Beta");
      assert.equal(items[0]!.visitCount, 2);
      assert.equal(items[1]!.url, "https://c.example.com/");
      assert.equal(items[1]!.title, "Gamma");
      assert.ok(changes.length >= 4);
    });
  });

  it("recovers from corrupt JSON, removes individual entries, and clears without resurrecting pending writes", async () => {
    await withTempDir(async (dir) => {
      const filePath = join(dir, "browser-history.json");
      await writeFile(filePath, "{not-valid-json", "utf8");

      const store = new BrowserHistoryStore({ filePath, debounceMs: 120 });
      assert.deepEqual(await store.list(), []);

      await store.recordVisit({ url: "https://one.example.com", title: "One" });
      await store.recordVisit({ url: "https://two.example.com", title: "Two" });
      // Schedule debounced save then immediately clear before debounce fires.
      const cleared = await store.clear();
      assert.equal(cleared.clearedCount, 2);
      assert.deepEqual(cleared.entries, []);

      await new Promise((resolve) => setTimeout(resolve, 160));
      const reloadedAfterClear = new BrowserHistoryStore({ filePath, debounceMs: 0 });
      assert.deepEqual(await reloadedAfterClear.list(), []);

      await reloadedAfterClear.recordVisit({ url: "https://keep.example.com", title: "Keep" });
      await reloadedAfterClear.recordVisit({ url: "https://drop.example.com", title: "Drop" });
      const removed = await reloadedAfterClear.remove("https://drop.example.com");
      assert.equal(removed.removed, true);
      assert.equal(removed.entries.length, 1);
      assert.equal(removed.entries[0]!.url, "https://keep.example.com/");

      const reloadedFinal = new BrowserHistoryStore({ filePath, debounceMs: 0 });
      assert.deepEqual(
        (await reloadedFinal.list()).map((e) => e.url),
        ["https://keep.example.com/"],
      );
    });
  });
});
