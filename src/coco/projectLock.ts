export type CocoProjectLock = {
  workspaceId: string;
  workspaceName: string;
  ownerSessionId: string;
  ownerId: string;
  ownerName: string;
  workId?: string;
  reason?: string;
  acquiredAt: number;
};

export type CocoProjectLockAcquireInput = {
  workspaceId: string;
  workspaceName: string;
  ownerSessionId: string;
  ownerId: string;
  ownerName: string;
  workId?: string;
  reason?: string;
};

export type CocoProjectLockAcquireResult =
  | { ok: true; lock: CocoProjectLock; reentrant: boolean }
  | { ok: false; holder: CocoProjectLock };

export type CocoProjectLockReleaseResult = {
  released: boolean;
  autoCleared?: boolean;
  holder?: CocoProjectLock;
};

export type CocoProjectLockManagerOptions = {
  isSessionRunning(sessionId: string): boolean;
  now?: () => number;
  onReleased?: (lock: CocoProjectLock, mode: "manual" | "auto") => void;
};

function cloneLock(lock: CocoProjectLock): CocoProjectLock {
  return { ...lock };
}

export function formatProjectLockHolder(lock: CocoProjectLock): string {
  const identity = lock.ownerId === "coco" ? lock.ownerName : `${lock.ownerName} (${lock.ownerId})`;
  const parts = [identity, `session ${lock.ownerSessionId}`];
  if (lock.workId) parts.push(`work ${lock.workId}`);
  if (lock.reason) parts.push(`action ${lock.reason}`);
  return parts.join(" · ");
}

export function projectLockedMessage(lock: CocoProjectLock): string {
  return `Project "${lock.workspaceName}" is currently locked by ${formatProjectLockHolder(lock)}. Wait until that session finishes or unlocks it, or check lock status with coco_project_lock.`;
}

export class CocoProjectLockManager {
  private readonly locks = new Map<string, CocoProjectLock>();
  private readonly isSessionRunning: (sessionId: string) => boolean;
  private readonly now: () => number;
  private readonly onReleased: ((lock: CocoProjectLock, mode: "manual" | "auto") => void) | undefined;

  constructor(options: CocoProjectLockManagerOptions) {
    this.isSessionRunning = options.isSessionRunning;
    this.now = options.now ?? (() => Date.now());
    this.onReleased = options.onReleased;
  }

  private reconcileOne(workspaceId: string): boolean {
    const existing = this.locks.get(workspaceId);
    if (!existing) return false;
    if (this.isSessionRunning(existing.ownerSessionId)) return false;
    this.locks.delete(workspaceId);
    this.onReleased?.(cloneLock(existing), "auto");
    return true;
  }

  reconcile(workspaceId?: string): CocoProjectLock[] {
    const cleared: CocoProjectLock[] = [];
    if (workspaceId !== undefined) {
      const existing = this.locks.get(workspaceId);
      if (existing && this.reconcileOne(workspaceId)) cleared.push(cloneLock(existing));
      return cleared;
    }
    for (const [id, existing] of [...this.locks.entries()]) {
      if (this.reconcileOne(id)) cleared.push(cloneLock(existing));
    }
    return cleared;
  }

  get(workspaceId: string): CocoProjectLock | undefined {
    this.reconcileOne(workspaceId);
    const lock = this.locks.get(workspaceId);
    return lock ? cloneLock(lock) : undefined;
  }

  list(): CocoProjectLock[] {
    this.reconcile();
    return [...this.locks.values()].map(cloneLock);
  }

  acquire(input: CocoProjectLockAcquireInput): CocoProjectLockAcquireResult {
    this.reconcileOne(input.workspaceId);
    const existing = this.locks.get(input.workspaceId);
    if (existing) {
      const sameOwner =
        existing.ownerSessionId === input.ownerSessionId ||
        Boolean(input.workId && existing.workId && existing.workId === input.workId);
      if (!sameOwner) {
        return { ok: false, holder: cloneLock(existing) };
      }
      const updated: CocoProjectLock = {
        ...existing,
        workspaceName: input.workspaceName || existing.workspaceName,
        ownerSessionId: input.ownerSessionId,
        ownerId: input.ownerId,
        ownerName: input.ownerName,
        ...(input.workId ? { workId: input.workId } : {}),
        ...(input.reason ? { reason: input.reason } : {}),
      };
      this.locks.set(input.workspaceId, updated);
      return { ok: true, lock: cloneLock(updated), reentrant: true };
    }
    const created: CocoProjectLock = {
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      ownerSessionId: input.ownerSessionId,
      ownerId: input.ownerId,
      ownerName: input.ownerName,
      ...(input.workId ? { workId: input.workId } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      acquiredAt: this.now(),
    };
    this.locks.set(input.workspaceId, created);
    return { ok: true, lock: cloneLock(created), reentrant: false };
  }

  release(workspaceId: string, ownerSessionId: string): CocoProjectLockReleaseResult {
    const autoCleared = this.reconcileOne(workspaceId);
    const existing = this.locks.get(workspaceId);
    if (!existing) {
      return autoCleared ? { released: false, autoCleared: true } : { released: false };
    }
    if (existing.ownerSessionId !== ownerSessionId) {
      return { released: false, holder: cloneLock(existing) };
    }
    this.locks.delete(workspaceId);
    this.onReleased?.(cloneLock(existing), "manual");
    return { released: true };
  }

  releaseBySession(ownerSessionId: string): CocoProjectLock[] {
    if (!ownerSessionId) return [];
    const released: CocoProjectLock[] = [];
    for (const [workspaceId, existing] of [...this.locks.entries()]) {
      if (existing.ownerSessionId !== ownerSessionId) continue;
      this.locks.delete(workspaceId);
      const snapshot = cloneLock(existing);
      released.push(snapshot);
      this.onReleased?.(snapshot, "manual");
    }
    return released;
  }

  isLockedByOther(
    workspaceId: string,
    owner?: { sessionId?: string; workId?: string },
  ): boolean {
    const lock = this.get(workspaceId);
    if (!lock) return false;
    if (owner?.sessionId && lock.ownerSessionId === owner.sessionId) return false;
    if (owner?.workId && lock.workId === owner.workId) return false;
    return true;
  }
}
