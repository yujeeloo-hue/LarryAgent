import type { DatabaseSync } from "node:sqlite";
import type { CocoHistoryPage, CocoLegacyRun } from "./types.js";

export class CocoRepository {
  private readonly listCache = new Map<string, unknown[]>();
  private textOnlyIdsCache: string[] | undefined;
  private cachedDataVersion = -1;
  private txMutationCount = 0;
  private txDepth = 0;

  constructor(readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS coco_records (
      kind TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS coco_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS coco_runtime_lease (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, expires_at INTEGER NOT NULL);`);
    db.exec("CREATE INDEX IF NOT EXISTS coco_record_time ON coco_records(kind,json_extract(payload,'$.at'))");
    db.exec("CREATE INDEX IF NOT EXISTS coco_record_status ON coco_records(kind,json_extract(payload,'$.status'))");
    db.exec("CREATE INDEX IF NOT EXISTS coco_record_work ON coco_records(kind,json_extract(payload,'$.workId'))");
    db.exec("DROP INDEX IF EXISTS coco_legacy_history");
    db.exec("CREATE INDEX IF NOT EXISTS coco_legacy_schedule_history ON coco_records(kind,json_extract(payload,'$.scheduleId'),json_extract(payload,'$.startedAt'),id)");
    this.migrateLegacyRuleRecords();
  }
  private syncCacheVersion(): void {
    const row = this.db.prepare("PRAGMA data_version").get() as { data_version?: number } | undefined;
    const version = Number(row?.data_version ?? 0);
    if (version !== this.cachedDataVersion) {
      this.clearCache();
      this.cachedDataVersion = version;
    }
  }
  private clearCache(): void {
    this.listCache.clear();
    this.textOnlyIdsCache = undefined;
  }
  private invalidateKind(kind: string): void {
    this.listCache.delete(kind);
    if (kind === "message") this.textOnlyIdsCache = undefined;
  }
  private totalChanges(): number {
    const row = this.db.prepare("SELECT total_changes() AS c").get() as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }
  private migrateLegacyRuleRecords(): void {
    const hasLegacy = this.db.prepare(`SELECT 1 FROM coco_records
      WHERE kind IN ('rule','ruleRun')
      OR (kind IN ('work','workRevision') AND json_extract(payload,'$.ruleIds') IS NOT NULL)
      OR (kind IN ('legacyRun','job') AND json_extract(payload,'$.ruleId') IS NOT NULL)
      OR (kind='job' AND json_extract(payload,'$.kind')='rule')
      LIMIT 1`).get();
    if (!hasLegacy) return;
    this.transaction(() => {
      const legacyRules = this.db.prepare("SELECT id, payload FROM coco_records WHERE kind='rule'").all() as { id: string; payload: string }[];
      for (const row of legacyRules) {
        this.db.prepare("INSERT OR IGNORE INTO coco_records(kind,id,payload) VALUES('schedule',?,?)").run(row.id, row.payload);
        this.db.prepare("DELETE FROM coco_records WHERE kind='rule' AND id=?").run(row.id);
      }
      const legacyRuns = this.db.prepare("SELECT id, payload FROM coco_records WHERE kind='ruleRun'").all() as { id: string; payload: string }[];
      for (const row of legacyRuns) {
        const parsed = JSON.parse(row.payload) as Record<string, unknown>;
        const { ruleId, ruleName, ...rest } = parsed;
        const next: Record<string, unknown> = {
          ...rest,
          ...(rest.source === "rule" ? { source: "schedule" } : {}),
          scheduleId: typeof rest.scheduleId === "string" ? rest.scheduleId : typeof ruleId === "string" ? ruleId : "",
          scheduleName: typeof rest.scheduleName === "string" ? rest.scheduleName : typeof ruleName === "string" ? ruleName : "",
        };
        this.db.prepare("INSERT OR IGNORE INTO coco_records(kind,id,payload) VALUES('scheduleRun',?,?)").run(row.id, JSON.stringify(next));
        this.db.prepare("DELETE FROM coco_records WHERE kind='ruleRun' AND id=?").run(row.id);
      }
      const legacyWorks = this.db.prepare("SELECT kind, id, payload FROM coco_records WHERE kind IN ('work','workRevision') AND json_extract(payload,'$.ruleIds') IS NOT NULL").all() as { kind: string; id: string; payload: string }[];
      for (const row of legacyWorks) {
        const parsed = JSON.parse(row.payload) as Record<string, unknown>;
        const { ruleIds, ...rest } = parsed;
        const next: Record<string, unknown> = {
          ...rest,
          scheduleIds: Array.isArray(rest.scheduleIds) ? rest.scheduleIds : Array.isArray(ruleIds) ? ruleIds : [],
        };
        this.db.prepare("UPDATE coco_records SET payload=? WHERE kind=? AND id=?").run(JSON.stringify(next), row.kind, row.id);
      }
      const legacyRefs = this.db.prepare("SELECT kind, id, payload FROM coco_records WHERE (kind IN ('legacyRun','job') AND json_extract(payload,'$.ruleId') IS NOT NULL) OR (kind='job' AND json_extract(payload,'$.kind')='rule')").all() as { kind: string; id: string; payload: string }[];
      for (const row of legacyRefs) {
        const parsed = JSON.parse(row.payload) as Record<string, unknown>;
        const { ruleId, ...rest } = parsed;
        const next: Record<string, unknown> = {
          ...rest,
          ...(row.kind === "job" && rest.kind === "rule" ? { kind: "schedule" } : {}),
          ...(typeof rest.scheduleId === "string" ? { scheduleId: rest.scheduleId } : typeof ruleId === "string" ? { scheduleId: ruleId } : {}),
        };
        this.db.prepare("UPDATE coco_records SET payload=? WHERE kind=? AND id=?").run(JSON.stringify(next), row.kind, row.id);
      }
    });
  }
  list<T>(kind: string): T[] {
    this.syncCacheVersion();
    const cached = this.listCache.get(kind);
    if (cached) return cached.slice() as T[];
    const parsed = (this.db.prepare("SELECT payload FROM coco_records WHERE kind=? ORDER BY rowid").all(kind) as { payload: string }[]).map(r => JSON.parse(r.payload) as T);
    this.listCache.set(kind, parsed);
    return parsed.slice();
  }
  textOnlyChatMessageIds(): string[] {
    this.syncCacheVersion();
    if (this.textOnlyIdsCache) return this.textOnlyIdsCache.slice();
    const rows = this.db.prepare(
      "SELECT id FROM coco_records WHERE kind='message' AND id >= 'chat-' AND id < 'chat.' AND json_extract(payload,'$.role')='assistant' AND (json_extract(payload,'$.origin')='wake' OR json_extract(payload,'$.goalId') IS NULL OR json_extract(payload,'$.goalId')='') ORDER BY rowid",
    ).all() as { id: string }[];
    this.textOnlyIdsCache = rows.map(r => r.id.slice(5));
    return this.textOnlyIdsCache.slice();
  }
  recent<T>(kind: string, limit: number): T[] {
    if (limit <= 0) return [];
    const rows = this.db.prepare(
      "SELECT payload FROM (SELECT rowid, json_extract(payload,'$.at') AS at, payload FROM coco_records WHERE kind=? ORDER BY json_extract(payload,'$.at') DESC, rowid DESC LIMIT ?) ORDER BY at ASC, rowid ASC",
    ).all(kind, limit) as { payload: string }[];
    return rows.map(r => JSON.parse(r.payload) as T);
  }
  get<T>(kind: string, id: string): T | undefined {
    const row = this.db.prepare("SELECT payload FROM coco_records WHERE kind=? AND id=?").get(kind, id) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) as T : undefined;
  }
  forWork<T>(kind: string, workId: string): T[] {
    return (this.db.prepare("SELECT payload FROM coco_records WHERE kind=? AND json_extract(payload,'$.workId')=? ORDER BY rowid").all(kind, workId) as { payload: string }[]).map(row => JSON.parse(row.payload) as T);
  }
  latestForWork<T>(kind: string, workId: string): T | undefined {
    const row = this.db.prepare("SELECT payload FROM coco_records WHERE kind=? AND json_extract(payload,'$.workId')=? ORDER BY rowid DESC LIMIT 1").get(kind, workId) as { payload: string } | undefined;
    return row ? JSON.parse(row.payload) as T : undefined;
  }
  since<T>(kind: string, at: number): T[] {
    return (this.db.prepare("SELECT payload FROM coco_records WHERE kind=? AND json_extract(payload,'$.at')>=? ORDER BY rowid").all(kind, at) as { payload:string }[]).map(r=>JSON.parse(r.payload) as T);
  }
  pending<T>(kind: string): T[] {
    return (this.db.prepare("SELECT payload FROM coco_records WHERE kind=? AND json_extract(payload,'$.status') IN ('queued','running') ORDER BY rowid").all(kind) as { payload:string }[]).map(r=>JSON.parse(r.payload) as T);
  }
  history(scheduleId: string, cursor?: { at: number; id: string }): CocoHistoryPage {
    if (typeof scheduleId !== "string" || !scheduleId || (cursor && (!Number.isSafeInteger(cursor.at) || typeof cursor.id !== "string"))) throw new Error("Invalid history cursor");
    const rows = this.db.prepare("SELECT payload FROM coco_records WHERE kind='legacyRun' AND json_extract(payload,'$.scheduleId')=? AND (json_extract(payload,'$.startedAt')<? OR (json_extract(payload,'$.startedAt')=? AND id<?)) ORDER BY json_extract(payload,'$.startedAt') DESC,id DESC LIMIT 31").all(scheduleId, cursor?.at ?? Number.MAX_SAFE_INTEGER, cursor?.at ?? Number.MAX_SAFE_INTEGER, cursor?.id ?? "");
    const runs = rows.slice(0,30).map(r => JSON.parse(String(r.payload)) as CocoLegacyRun), last = runs.at(-1);
    return { runs, ...(rows.length > 30 && last ? { nextCursor:{ at:last.startedAt, id:last.id } } : {}) };
  }
  put<T extends { id: string }>(kind: string, value: T): T {
    if (kind === "work") {
      const revision = (value as T & { revision?: number }).revision;
      if (Number.isSafeInteger(revision)) {
        const res = this.db.prepare("INSERT OR IGNORE INTO coco_records(kind,id,payload) VALUES('workRevision',?,?)").run(`${value.id}:${revision}`, JSON.stringify(value)) as { changes?: number };
        if (this.txDepth > 0) this.txMutationCount += Number(res?.changes ?? 0);
        this.invalidateKind("workRevision");
      }
    }
    const res = this.db.prepare("INSERT INTO coco_records(kind,id,payload) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET payload=excluded.payload").run(kind, value.id, JSON.stringify(value)) as { changes?: number };
    if (this.txDepth > 0) this.txMutationCount += Number(res?.changes ?? 0);
    this.invalidateKind(kind);
    return value;
  }
  searchMemoryArchive<T>(terms: string[], limit: number): T[] {
    const where = terms.map(() => " AND lower(json_extract(payload,'$.text')) LIKE ? ESCAPE '\\'").join("");
    const args = terms.map(t => `%${t.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`)}%`);
    return (this.db.prepare(`SELECT payload FROM coco_records WHERE kind='memoryArchive'${where} ORDER BY json_extract(payload,'$.at') DESC, rowid DESC LIMIT ?`).all(...args, limit) as { payload: string }[]).map(r => JSON.parse(r.payload) as T);
  }
  remove(kind: string, id: string): void {
    const res = this.db.prepare("DELETE FROM coco_records WHERE kind=? AND id=?").run(kind, id) as { changes?: number };
    if (this.txDepth > 0) this.txMutationCount += Number(res?.changes ?? 0);
    this.invalidateKind(kind);
  }
  meta<T>(key: string, fallback: T): T {
    const row = this.db.prepare("SELECT value FROM coco_meta WHERE key=?").get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) as T : fallback;
  }
  setMeta(key: string, value: unknown): void {
    const res = this.db.prepare("INSERT INTO coco_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, JSON.stringify(value)) as { changes?: number };
    if (this.txDepth > 0) this.txMutationCount += Number(res?.changes ?? 0);
  }
  transaction<T>(fn: () => T): T {
    const beforeChanges = this.totalChanges();
    this.txDepth++;
    if (this.txDepth === 1) this.txMutationCount = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      this.txDepth--;
      if (this.txDepth === 0 && this.totalChanges() - beforeChanges > this.txMutationCount) {
        this.clearCache();
      }
      return value;
    } catch (error) {
      this.txDepth = Math.max(0, this.txDepth - 1);
      this.clearCache();
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  acquireLease(owner: string, now: number): boolean {
    this.db.prepare("INSERT INTO coco_runtime_lease(id,owner,expires_at) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE coco_runtime_lease.expires_at<=? OR coco_runtime_lease.owner=?").run(owner, now + 15000, now, owner);
    return this.ownsLease(owner, now);
  }
  ownsLease(owner: string, now: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM coco_runtime_lease WHERE id=1 AND owner=? AND expires_at>?").get(owner, now);
  }
  renewLease(owner: string, now: number): boolean {
    this.db.prepare("UPDATE coco_runtime_lease SET expires_at=? WHERE id=1 AND owner=?").run(now + 15000, owner);
    return this.ownsLease(owner, now);
  }
  releaseLease(owner: string): void { this.db.prepare("DELETE FROM coco_runtime_lease WHERE id=1 AND owner=?").run(owner); }
}
