import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  BROWSER_HISTORY_MAX_ENTRIES,
  normalizeBrowserHistoryEntry,
  normalizeBrowserHistoryUrl,
  sanitizeBrowserHistoryFavicon,
  sanitizeBrowserHistoryTitle,
  sortBrowserHistoryEntries,
  type BrowserHistoryClearResult,
  type BrowserHistoryEntry,
  type BrowserHistoryRemoveResult,
} from "../../shared/browser.js";

const DEFAULT_SAVE_DEBOUNCE_MS = 250;

export type BrowserHistoryStoreOptions = {
  filePath: string;
  maxEntries?: number;
  debounceMs?: number;
  onChanged?: (entries: BrowserHistoryEntry[]) => void;
  now?: () => number;
};

function cloneEntries(entries: readonly BrowserHistoryEntry[]): BrowserHistoryEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

export class BrowserHistoryStore {
  private readonly filePath: string;
  private readonly maxEntries: number;
  private readonly debounceMs: number;
  private readonly onChanged?: (entries: BrowserHistoryEntry[]) => void;
  private readonly now: () => number;

  private entries: BrowserHistoryEntry[] = [];
  private loadPromise: Promise<void> | null = null;
  private opChain: Promise<unknown> = Promise.resolve();
  private writeChain: Promise<void> = Promise.resolve();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;

  constructor(options: BrowserHistoryStoreOptions) {
    this.filePath = options.filePath;
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? BROWSER_HISTORY_MAX_ENTRIES));
    this.debounceMs = Math.max(0, Math.floor(options.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS));
    if (options.onChanged) {
      this.onChanged = options.onChanged;
    }
    this.now = options.now ?? (() => Date.now());
  }

  private ensureLoaded(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = this.loadFromDisk();
    }
    return this.loadPromise;
  }

  private async loadFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { entries?: unknown }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : [];
      const deduped = new Map<string, BrowserHistoryEntry>();
      for (const item of list) {
        const entry = normalizeBrowserHistoryEntry(item);
        if (!entry) continue;
        const prev = deduped.get(entry.url);
        if (!prev) {
          deduped.set(entry.url, entry);
        } else {
          prev.visitCount = Math.max(prev.visitCount, entry.visitCount);
          if (entry.lastVisitedAt >= prev.lastVisitedAt) {
            prev.lastVisitedAt = entry.lastVisitedAt;
            if (entry.title) prev.title = entry.title;
            if (entry.favicon) prev.favicon = entry.favicon;
          } else {
            if (!prev.title && entry.title) prev.title = entry.title;
            if (!prev.favicon && entry.favicon) prev.favicon = entry.favicon;
          }
        }
      }
      this.entries = sortBrowserHistoryEntries([...deduped.values()]).slice(0, this.maxEntries);
    } catch {
      this.entries = [];
    }
  }

  private enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.opChain.then(
      async () => {
        await this.ensureLoaded();
        return task();
      },
      async () => {
        await this.ensureLoaded();
        return task();
      },
    );
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private emitChanged(): void {
    this.onChanged?.(cloneEntries(this.entries));
  }

  private cancelScheduledSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private scheduleSave(): void {
    this.dirty = true;
    this.cancelScheduledSave();
    if (this.debounceMs === 0) {
      void this.persistSnapshot(cloneEntries(this.entries));
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (!this.dirty) return;
      void this.persistSnapshot(cloneEntries(this.entries));
    }, this.debounceMs);
    this.saveTimer.unref?.();
  }

  private persistSnapshot(snapshot: BrowserHistoryEntry[]): Promise<void> {
    this.dirty = false;
    const writeTask = async (): Promise<void> => {
      const dir = dirname(this.filePath);
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      const payload = JSON.stringify({ version: 1, entries: snapshot }, null, 2);
      await mkdir(dir, { recursive: true });
      try {
        await writeFile(tmpPath, payload, "utf8");
        await rename(tmpPath, this.filePath);
      } catch (err) {
        await unlink(tmpPath).catch(() => {});
        throw err;
      }
    };
    const next = this.writeChain.then(writeTask, writeTask);
    this.writeChain = next.catch(() => {});
    return next.catch(() => {});
  }

  private trimEntries(): void {
    sortBrowserHistoryEntries(this.entries);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
  }

  async list(): Promise<BrowserHistoryEntry[]> {
    return this.enqueue(() => cloneEntries(this.entries));
  }

  async recordVisit(input: {
    url: string;
    title?: string;
    favicon?: string;
    incrementVisit?: boolean;
  }): Promise<BrowserHistoryEntry | null> {
    const normalizedUrl = normalizeBrowserHistoryUrl(input.url);
    if (!normalizedUrl) return null;
    return this.enqueue(() => {
      const cleanTitle = sanitizeBrowserHistoryTitle(input.title);
      const cleanFavicon = sanitizeBrowserHistoryFavicon(input.favicon);
      const visitedAt = this.now();
      const existing = this.entries.find((entry) => entry.url === normalizedUrl);
      if (existing) {
        if (input.incrementVisit !== false) {
          existing.visitCount += 1;
        }
        existing.lastVisitedAt = Math.max(existing.lastVisitedAt, visitedAt);
        if (cleanTitle) existing.title = cleanTitle;
        if (cleanFavicon) existing.favicon = cleanFavicon;
        this.trimEntries();
        this.scheduleSave();
        this.emitChanged();
        return { ...existing };
      }

      const created: BrowserHistoryEntry = {
        url: normalizedUrl,
        title: cleanTitle,
        ...(cleanFavicon ? { favicon: cleanFavicon } : {}),
        visitCount: 1,
        lastVisitedAt: visitedAt,
      };
      this.entries.unshift(created);
      this.trimEntries();
      this.scheduleSave();
      this.emitChanged();
      return { ...created };
    });
  }

  async updateMetadata(
    rawUrl: string,
    patch: { title?: string; favicon?: string },
  ): Promise<boolean> {
    const normalizedUrl = normalizeBrowserHistoryUrl(rawUrl);
    if (!normalizedUrl) return false;
    return this.enqueue(() => {
      const existing = this.entries.find((entry) => entry.url === normalizedUrl);
      if (!existing) return false;
      const cleanTitle = sanitizeBrowserHistoryTitle(patch.title);
      const cleanFavicon = sanitizeBrowserHistoryFavicon(patch.favicon);
      let changed = false;
      if (cleanTitle && cleanTitle !== existing.title) {
        existing.title = cleanTitle;
        changed = true;
      }
      if (cleanFavicon && cleanFavicon !== existing.favicon) {
        existing.favicon = cleanFavicon;
        changed = true;
      }
      if (!changed) return false;
      this.scheduleSave();
      this.emitChanged();
      return true;
    });
  }

  async remove(rawUrl: string): Promise<BrowserHistoryRemoveResult> {
    const normalizedUrl = normalizeBrowserHistoryUrl(rawUrl);
    if (!normalizedUrl) {
      const current = await this.list();
      return { removed: false, entries: current };
    }
    return this.enqueue(async () => {
      const before = this.entries.length;
      this.entries = this.entries.filter((entry) => entry.url !== normalizedUrl);
      const removed = this.entries.length < before;
      if (!removed) {
        return { removed: false, entries: cloneEntries(this.entries) };
      }
      this.cancelScheduledSave();
      const snapshot = cloneEntries(this.entries);
      this.emitChanged();
      await this.persistSnapshot(snapshot);
      return { removed: true, entries: snapshot };
    });
  }

  async clear(): Promise<BrowserHistoryClearResult> {
    return this.enqueue(async () => {
      const clearedCount = this.entries.length;
      this.entries = [];
      this.cancelScheduledSave();
      this.emitChanged();
      await this.persistSnapshot([]);
      return { clearedCount, entries: [] };
    });
  }

  async flush(): Promise<void> {
    await this.enqueue(async () => {
      this.cancelScheduledSave();
      if (this.dirty) {
        await this.persistSnapshot(cloneEntries(this.entries));
      } else {
        await this.writeChain;
      }
    });
  }
}
