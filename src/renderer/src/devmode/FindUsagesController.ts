import { usageKind } from "./cppFindUsages.js";
import type { BlueprintUsageRow, FindUsageRow } from "./FindUsagesView.js";
import { FindUsagesView } from "./FindUsagesView.js";
import type {
  UnrealBlueprintOpenResult,
  UnrealBlueprintOpenTarget,
  UnrealBlueprintReferencesResult,
  UnrealBlueprintSelectResult,
} from "../../../shared/unrealBlueprintReferences.js";
import { t } from "../../../i18n/t.js";

export type SemanticReference = { path: string; line: number; column: number };

export type SemanticReferencesResult =
  | { status: "ok"; word: string; references: SemanticReference[] }
  | { status: "unsupported" }
  | { status: "no-symbol" }
  | { status: "unavailable"; server: string }
  | { status: "failed"; server: string; word: string; message: string };

export type FindUsagesControllerDeps = {
  getSemanticReferences: () => Promise<SemanticReferencesResult>;
  getBlueprintReferences?: () => Promise<UnrealBlueprintReferencesResult>;
  prepareBlueprintLookup?: () => Promise<(() => Promise<UnrealBlueprintReferencesResult>) | null>;
  selectBlueprint?: (row: BlueprintUsageRow) => Promise<UnrealBlueprintSelectResult>;
  openBlueprint?: (target: UnrealBlueprintOpenTarget) => Promise<UnrealBlueprintOpenResult>;
  getLiveText: (path: string) => string | null;
  readText: (path: string) => Promise<string | null>;
  revealFileLine: (path: string, line: number, column: number) => void;
  revealPanel: () => void;
  blueprintRetryDelaysMs?: readonly number[];
};

const MAX_ROWS = 500;
const CLICK_OPEN_GRACE_MS = 220;
const DEFAULT_BLUEPRINT_RETRY_DELAYS_MS = [
  2_000, 3_000, 4_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000,
] as const;

const UNREAL_GENERATED_FILE = /\.(?:gen\.cpp|generated\.h)$/i;

function norm(path: string): string {
  return path.replace(/\\/g, "/");
}

function isUnrealGeneratedFile(path: string): boolean {
  return UNREAL_GENERATED_FILE.test(path);
}

function openTarget(row: BlueprintUsageRow): UnrealBlueprintOpenTarget {
  return {
    assetPath: row.assetPath,
    ...(row.graphGuid ? { graphGuid: row.graphGuid } : {}),
    ...(row.nodeGuid ? { nodeGuid: row.nodeGuid } : {}),
  };
}

function blueprintRows(result: UnrealBlueprintReferencesResult): BlueprintUsageRow[] {
  return result.status === "ok" ? result.references : [];
}

function isBlueprintIndexing(result: UnrealBlueprintReferencesResult): boolean {
  if (result.status === "not_ready") return true;
  if (result.status !== "ok") return false;
  if (result.indexState === "warming") return true;
  return result.indexState === undefined && !result.complete;
}

function shouldOfferBlueprintRetry(result: UnrealBlueprintReferencesResult): boolean {
  if (result.status === "not_ready" || result.status === "failed") return true;
  if (result.status !== "ok") return false;
  if (result.indexState === "warming" || result.indexState === "unavailable") return true;
  return result.indexState === undefined && !result.complete;
}

function blueprintNotice(result: UnrealBlueprintReferencesResult): string | null {
  switch (result.status) {
    case "not_ready":
      return t("Unreal Editor is not ready yet, so Blueprints were not searched.");
    case "failed":
      return t("Blueprints could not be searched: {message}", { message: result.message });
    case "ok":
      if (result.indexState === "unavailable") {
        return t("Unreal Editor Blueprint index is unavailable.");
      }
      if (result.indexState === "ready") {
        if (result.complete) return null;
        return result.references.length > 0
          ? t("Showing the first {count} Blueprint usages (results truncated).", { count: result.references.length })
          : t("Unreal Editor returned an incomplete Blueprint list.");
      }
      return result.complete ? null : t("Unreal Editor is still indexing Blueprints. This list may be incomplete.");
    default:
      return null;
  }
}

export class FindUsagesController {
  private serial = 0;
  private selectTimer: ReturnType<typeof setTimeout> | null = null;
  private blueprintRetryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly view: FindUsagesView,
    private readonly deps: FindUsagesControllerDeps,
  ) {
    this.view.onOpen = (row) => this.deps.revealFileLine(row.path, row.line, row.column);
    this.view.onSelectBlueprint = (row) => this.scheduleSelect(row);
    this.view.onOpenBlueprint = (row) => void this.openBlueprint(row);
    this.view.onClear = () => this.clear();
  }

  async find(): Promise<void> {
    const serial = ++this.serial;
    this.cancelBlueprintRetry();
    this.deps.revealPanel();
    this.view.renderLoading();
    const runnerPromise = this.prepareBlueprintRunner();
    const blueprints = runnerPromise.then((runner) =>
      runner ? this.invokeBlueprintRunner(runner) : { status: "unavailable" as const },
    );
    const result = await this.deps.getSemanticReferences();
    if (serial !== this.serial) return;
    switch (result.status) {
      case "unsupported":
        this.view.renderEmpty(t("Find Usages works on C++, JavaScript and TypeScript symbols."));
        return;
      case "no-symbol":
        this.view.renderEmpty(t("No symbol at the caret."));
        return;
      case "unavailable":
        this.view.renderEmpty(t("Find Usages needs {server}, which is not available for this workspace.", { server: result.server }));
        return;
      case "failed":
        this.view.renderEmpty(t("{server} could not find usages of {word}: {message}", { server: result.server, word: result.word, message: result.message }));
        return;
      case "ok":
        break;
    }
    this.view.renderLoading(result.word);
    const references = result.references.filter((ref) => !isUnrealGeneratedFile(ref.path));
    const rows = await this.rowsForReferences(result.word, references);
    if (serial !== this.serial) return;
    const meta = {
      truncated: references.length > MAX_ROWS,
      scannedFiles: new Set(rows.map((row) => row.path)).size,
    };
    const emptyMessage = references.length === 0
      ? t("No usages found for {word}.", { word: result.word })
      : t("References for {word} could not be read.", { word: result.word });
    if (rows.length > 0) {
      this.view.renderResults(result.word, rows, meta);
      const [found, runner] = await Promise.all([blueprints, runnerPromise]);
      if (serial !== this.serial) return;
      this.applyBlueprintResult(serial, result.word, rows, emptyMessage, found, runner, 0);
      return;
    }
    const [found, runner] = await Promise.all([blueprints, runnerPromise]);
    if (serial !== this.serial) return;
    this.applyBlueprintResult(serial, result.word, rows, emptyMessage, found, runner, 0);
  }

  private applyBlueprintResult(
    serial: number,
    word: string,
    rows: readonly FindUsageRow[],
    emptyMessage: string,
    found: UnrealBlueprintReferencesResult,
    runner: (() => Promise<UnrealBlueprintReferencesResult>) | null,
    attempt: number,
  ): void {
    const notice = blueprintNotice(found);
    const bpRows = blueprintRows(found);
    const retryAction = runner && shouldOfferBlueprintRetry(found)
      ? () => {
        if (serial !== this.serial) return;
        this.cancelBlueprintRetry();
        void this.retryBlueprints(serial, word, rows, emptyMessage, runner, 0);
      }
      : null;

    if (rows.length > 0) {
      if (found.status !== "unavailable") this.view.appendBlueprints(bpRows, notice, retryAction);
    } else if (bpRows.length > 0) {
      this.view.renderResults(word, [], { blueprints: bpRows, notice, onRetry: retryAction });
    } else {
      this.view.renderEmpty(emptyMessage, notice, retryAction);
    }

    const delays = this.deps.blueprintRetryDelaysMs ?? DEFAULT_BLUEPRINT_RETRY_DELAYS_MS;
    if (runner && isBlueprintIndexing(found) && attempt < delays.length) {
      const delayMs = delays[attempt]!;
      this.cancelBlueprintRetry();
      this.blueprintRetryTimer = setTimeout(() => {
        this.blueprintRetryTimer = null;
        void this.retryBlueprints(serial, word, rows, emptyMessage, runner, attempt + 1);
      }, delayMs);
    }
  }

  private async retryBlueprints(
    serial: number,
    word: string,
    rows: readonly FindUsageRow[],
    emptyMessage: string,
    runner: () => Promise<UnrealBlueprintReferencesResult>,
    attempt: number,
  ): Promise<void> {
    if (serial !== this.serial) return;
    const found = await this.invokeBlueprintRunner(runner);
    if (serial !== this.serial) return;
    this.applyBlueprintResult(serial, word, rows, emptyMessage, found, runner, attempt);
  }

  private async prepareBlueprintRunner(): Promise<(() => Promise<UnrealBlueprintReferencesResult>) | null> {
    if (this.deps.prepareBlueprintLookup) {
      try {
        return await this.deps.prepareBlueprintLookup();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return async () => ({ status: "failed", message });
      }
    }
    return this.deps.getBlueprintReferences ?? null;
  }

  private invokeBlueprintRunner(
    runner: () => Promise<UnrealBlueprintReferencesResult>,
  ): Promise<UnrealBlueprintReferencesResult> {
    return runner().catch((err: unknown) => ({
      status: "failed" as const,
      message: err instanceof Error ? err.message : String(err),
    }));
  }

  private cancelBlueprintRetry(): void {
    if (!this.blueprintRetryTimer) return;
    clearTimeout(this.blueprintRetryTimer);
    this.blueprintRetryTimer = null;
  }

  private scheduleSelect(row: BlueprintUsageRow): void {
    this.cancelPendingSelect();
    const serial = this.serial;
    this.selectTimer = setTimeout(() => {
      this.selectTimer = null;
      void this.selectBlueprint(row, serial);
    }, CLICK_OPEN_GRACE_MS);
  }

  private cancelPendingSelect(): void {
    if (!this.selectTimer) return;
    clearTimeout(this.selectTimer);
    this.selectTimer = null;
  }

  private async selectBlueprint(row: BlueprintUsageRow, serial: number): Promise<void> {
    let result: UnrealBlueprintSelectResult;
    try {
      result = this.deps.selectBlueprint
        ? await this.deps.selectBlueprint(row)
        : { status: "unsupported" };
    } catch (err) {
      result = { status: "failed", message: err instanceof Error ? err.message : String(err) };
    }
    if (serial !== this.serial) return;
    if (result.status === "ok" || result.status === "unavailable") return;
    if (result.status === "unsupported") {
      await this.openTarget({ assetPath: row.assetPath }, serial);
      return;
    }
    this.view.renderNotice(`Could not select ${row.assetPath}: ${result.message}`);
  }

  private async openBlueprint(row: BlueprintUsageRow): Promise<void> {
    this.cancelPendingSelect();
    await this.openTarget(openTarget(row), this.serial);
  }

  private async openTarget(
    target: UnrealBlueprintOpenTarget,
    serial: number,
  ): Promise<void> {
    const open = this.deps.openBlueprint;
    if (!open) return;
    let result: UnrealBlueprintOpenResult;
    try {
      result = await open(target);
    } catch (err) {
      result = { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    if (serial !== this.serial) return;
    this.view.renderNotice(
      result.ok ? null : `Could not open ${target.assetPath}: ${result.message}`,
    );
  }

  private async rowsForReferences(
    word: string,
    references: readonly SemanticReference[],
  ): Promise<FindUsageRow[]> {
    const paths = [...new Set(references.map((ref) => norm(ref.path)))];
    const texts = new Map<string, string[]>();
    await Promise.all(
      paths.map(async (path) => {
        const text = this.deps.getLiveText(path) ?? (await this.deps.readText(path));
        if (text !== null) texts.set(path, text.split(/\r?\n/));
      }),
    );
    const rows: FindUsageRow[] = [];
    for (const ref of references) {
      const path = norm(ref.path);
      const line = texts.get(path)?.[ref.line - 1];
      if (line === undefined || !line.trim()) continue;
      rows.push({
        path,
        line: ref.line,
        column: ref.column,
        lineText: line.trim(),
        kind: usageKind(line, ref.column, word),
      });
      if (rows.length >= MAX_ROWS) break;
    }
    return rows;
  }

  clear(): void {
    this.serial++;
    this.cancelPendingSelect();
    this.cancelBlueprintRetry();
    this.view.renderEmpty();
  }

  destroy(): void {
    this.serial++;
    this.cancelPendingSelect();
    this.cancelBlueprintRetry();
    this.view.onOpen = null;
    this.view.onSelectBlueprint = null;
    this.view.onOpenBlueprint = null;
  }
}
