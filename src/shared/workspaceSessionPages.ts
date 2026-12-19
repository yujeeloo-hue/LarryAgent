import { isCocoInternalWorkspaceId } from "./workspaceIds.js";

export const FIRST_WORKSPACE_SESSION_PAGE = 5;
export const NEXT_WORKSPACE_SESSION_PAGE = 10;
export const WORKSPACE_SESSION_PAGES_CAP = "workspace-session-pages-v1";

export type WorkspaceSessionVisibilityRow = {
  id: string;
  type?: string | undefined;
  archived?: boolean | undefined;
  workspaceId?: string | undefined;
  source?: string | undefined;
  engine?: string | undefined;
};

export function isVisibleWorkspaceSession(
  session: WorkspaceSessionVisibilityRow,
  cocoHandoverSessionIds: ReadonlySet<string>,
): boolean {
  if (session.archived) return false;
  if ((session.type ?? "agent") !== "agent") return false;
  if (session.engine && session.engine !== "larry") return false;
  if (session.workspaceId && isCocoInternalWorkspaceId(session.workspaceId)) return false;
  if (session.source === "coco_chat" || session.source === "coco_internal") return false;
  if (session.source === "coco") return cocoHandoverSessionIds.has(session.id);
  return true;
}

type SessionRow = {
  id: string;
  workspaceId: string;
  updatedAt: number;
  status?: string;
};

export type WorkspaceSessionPageRequest = {
  limits?: Readonly<Record<string, number>>;
  workspaceIds?: readonly string[];
  more?: { workspaceId: string; shown: readonly string[] };
};

export type WorkspaceSessionPage<T> = {
  workspaceId: string;
  rows: T[];
  hasMore: boolean;
  appended?: boolean;
};

export type WorkspaceSessionPages<T> = {
  pages: WorkspaceSessionPage<T>[];
  latestRunningAt: number;
};

export type WorkspaceSessionPageStatus = "more" | "loading" | "retry";

export function paginateWorkspaceSessions<T extends SessionRow, R>(
  sessions: Iterable<T>,
  request: WorkspaceSessionPageRequest,
  summarize: (session: T) => R,
): WorkspaceSessionPages<R> {
  const groups = new Map<string, T[]>();
  const more = request.more;
  const workspaces = request.workspaceIds && new Set(request.workspaceIds);
  if (more) groups.set(more.workspaceId, []);
  let latestRunningAt = 0;
  for (const session of sessions) {
    if (more && session.workspaceId !== more.workspaceId) continue;
    if (workspaces && !workspaces.has(session.workspaceId)) continue;
    const group = groups.get(session.workspaceId);
    if (group) group.push(session);
    else groups.set(session.workspaceId, [session]);
    if (session.status === "running") {
      latestRunningAt = Math.max(latestRunningAt, session.updatedAt);
    }
  }

  const pages = Array.from(groups, ([workspaceId, group]) => {
    const requested = request.limits?.[workspaceId];
    const limit = more
      ? more.shown.length + NEXT_WORKSPACE_SESSION_PAGE
      : typeof requested === "number" && Number.isSafeInteger(requested)
        ? Math.max(FIRST_WORKSPACE_SESSION_PAGE, requested)
        : FIRST_WORKSPACE_SESSION_PAGE;
    group.sort((a, b) => b.updatedAt - a.updatedAt);
    // An update, deletion, or move can change the prefix between requests.
    const offset = more && more.shown.every((id, index) => group[index]?.id === id)
      ? more.shown.length
      : 0;
    return {
      workspaceId,
      rows: group.slice(offset, limit).map(summarize),
      hasMore: group.length > limit,
      ...(offset > 0 ? { appended: true } : {}),
    };
  });
  return { pages, latestRunningAt };
}

type PageLoader<T> = (request: WorkspaceSessionPageRequest) => Promise<WorkspaceSessionPages<T>>;

export class WorkspaceSessionPager<T extends SessionRow> {
  private readonly pages = new Map<string, WorkspaceSessionPage<T>>();
  private readonly limits = new Map<string, number>();
  private readonly pending = new Set<string>();
  private readonly failures = new Set<string>();
  private lastRequest = Promise.resolve();
  private refreshId = 0;

  get rows(): T[] {
    return Array.from(this.pages.values()).flatMap((page) => page.rows);
  }

  status(workspaceId: string): WorkspaceSessionPageStatus | undefined {
    if (this.pending.has(workspaceId)) return "loading";
    if (!this.pages.get(workspaceId)?.hasMore) return undefined;
    return this.failures.has(workspaceId) ? "retry" : "more";
  }

  async refresh(load: PageLoader<T>): Promise<boolean> {
    const refreshId = ++this.refreshId;
    return this.enqueue(async () => {
      if (this.refreshId !== refreshId) return false;
      const { pages } = await load({ limits: Object.fromEntries(this.limits) });
      if (this.refreshId !== refreshId) return false;
      this.pages.clear();
      for (const page of pages) this.pages.set(page.workspaceId, page);
      return true;
    });
  }

  async showMore(workspaceId: string, load: PageLoader<T>): Promise<string | undefined> {
    if (!this.pages.get(workspaceId)?.hasMore || this.pending.has(workspaceId)) return;
    this.pending.add(workspaceId);
    this.failures.delete(workspaceId);
    try {
      return await this.enqueue(async () => {
        const current = this.pages.get(workspaceId);
        if (!current?.hasMore) return;
        const shown = current.rows.map((row) => row.id);
        const { pages } = await load({ more: { workspaceId, shown } });
        const page = pages.find((item) => item.workspaceId === workspaceId);
        if (!page) throw new Error("Missing workspace session page");
        this.pages.set(workspaceId, {
          ...page,
          rows: page.appended ? [...current.rows, ...page.rows] : page.rows,
        });
        this.limits.set(workspaceId, shown.length + NEXT_WORKSPACE_SESSION_PAGE);
        const previouslyShown = new Set(shown);
        return page.rows.find((row) => !previouslyShown.has(row.id))?.id;
      });
    } catch (error) {
      this.failures.add(workspaceId);
      throw error;
    } finally {
      this.pending.delete(workspaceId);
    }
  }

  private enqueue<R>(run: () => Promise<R>): Promise<R> {
    const request = this.lastRequest.then(run);
    // Later refreshes take their limits from the pages already shown.
    this.lastRequest = request.then(() => {}, () => {});
    return request;
  }
}
