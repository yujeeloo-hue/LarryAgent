/**
 * Background indexing (C++ symbol scan, dev-mode file index) competes with the
 * compiler during a build, so those workers park themselves while a build runs
 * for the same workspace and continue once it finishes.
 *
 * The gate is reference counted per workspace so nested builds (Build task +
 * Debug Run auto-build + adopted external UBT) cannot resume too early.
 */

export type IndexingPauseEvent = {
  rootPath: string;
  paused: boolean;
  task: string | null;
};

type PauseEntry = {
  rootPath: string;
  task: string;
  count: number;
  waiters: Array<() => void>;
};

function normalizedRoot(rootPath: string): string {
  const trimmed = rootPath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
}

export class IndexingPauseGate {
  private readonly entries = new Map<string, PauseEntry>();
  private readonly listeners = new Set<(event: IndexingPauseEvent) => void>();

  /** Marks a heavy build as running. Returns true when this paused the workspace. */
  begin(rootPath: string, task: string): boolean {
    if (typeof rootPath !== "string" || !rootPath.trim()) return false;
    const key = normalizedRoot(rootPath);
    const existing = this.entries.get(key);
    if (existing) {
      existing.count += 1;
      return false;
    }
    this.entries.set(key, {
      rootPath: rootPath.trim(),
      task,
      count: 1,
      waiters: [],
    });
    this.emit({ rootPath: rootPath.trim(), paused: true, task });
    return true;
  }

  /** Releases one build. Returns true when the workspace resumed indexing. */
  end(rootPath: string): boolean {
    if (typeof rootPath !== "string" || !rootPath.trim()) return false;
    const key = normalizedRoot(rootPath);
    const entry = this.entries.get(key);
    if (!entry) return false;
    entry.count -= 1;
    if (entry.count > 0) return false;
    this.entries.delete(key);
    const waiters = entry.waiters.splice(0);
    for (const resolve of waiters) resolve();
    this.emit({ rootPath: entry.rootPath, paused: false, task: entry.task });
    return true;
  }

  isPaused(rootPath: string): boolean {
    if (typeof rootPath !== "string" || !rootPath.trim()) return false;
    return this.entries.has(normalizedRoot(rootPath));
  }

  pausedTask(rootPath: string): string | null {
    if (typeof rootPath !== "string" || !rootPath.trim()) return null;
    return this.entries.get(normalizedRoot(rootPath))?.task ?? null;
  }

  /** Resolves once the workspace is no longer paused; resolves now when idle. */
  whenResumed(rootPath: string): Promise<void> {
    if (typeof rootPath !== "string" || !rootPath.trim()) return Promise.resolve();
    const entry = this.entries.get(normalizedRoot(rootPath));
    if (!entry) return Promise.resolve();
    return new Promise((resolve) => entry.waiters.push(resolve));
  }

  /** Parks the caller for as long as a build keeps the workspace paused. */
  async waitWhilePaused(rootPath: string): Promise<void> {
    while (this.isPaused(rootPath)) {
      await this.whenResumed(rootPath);
    }
  }

  onChange(listener: (event: IndexingPauseEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Test hook: forget every workspace and release parked callers. */
  reset(): void {
    for (const entry of this.entries.values()) {
      const waiters = entry.waiters.splice(0);
      for (const resolve of waiters) resolve();
    }
    this.entries.clear();
    this.listeners.clear();
  }

  private emit(event: IndexingPauseEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
      }
    }
  }
}

export const indexingPause = new IndexingPauseGate();

/** Build-like dev tasks that make every background indexer yield. */
export function taskPausesIndexing(task: string): boolean {
  return task === "build" || task === "generate";
}
