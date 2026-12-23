import { showConfirm } from "../ui/messageDialogs.js";
import {
  ToolStatsPaneView,
  type ToolStatsInvocationRow,
} from "./ToolStatsPaneView.js";
import { t } from "../../../i18n/t.js";

export class ToolStatsPaneController {
  private selectedName = "";
  private refreshing = false;
  private optimizing = false;
  private sessionId: string | null = null;

  constructor(private readonly view: ToolStatsPaneView) {}

  mount(): HTMLElement {
    this.view.optimizeButton.addEventListener("click", () => {
      void this.runOptimizationNow();
    });
    this.view.refreshButton.addEventListener("click", () => {
      void this.refresh();
    });
    this.view.resetButton.addEventListener("click", () => {
      void this.reset();
    });
    this.view.onToolSelect((name) => {
      this.selectedName = name;
      void this.loadInvocations(name);
    });
    this.view.onRevertTool((name) => {
      void this.revertTool(name);
    });
    this.view.onFilterChange((scope) => {
      this.selectedName = "";
      this.view.setTools([], "");
      this.view.setInvocations("", []);
      this.view.setResetDisabled(scope === "session");
      void this.refresh();
    });
    return this.view.root;
  }

  destroy(): void {
    this.view.destroy();
    this.view.root.remove();
  }

  setSessionId(sessionId: string | null): void {
    this.sessionId = sessionId;
  }

  async refresh(): Promise<void> {
    if (this.refreshing) return;
    const bridge = window.jellybot;
    this.view.setOptimizeAvailable(Boolean(bridge?.runToolDocOptimizationNow));
    if (!bridge?.getToolStatsSummary || !bridge.listToolStatsInvocations) {
      this.view.setTools([], "");
      this.view.setInvocations("", []);
      return;
    }
    const scope = this.view.getScope();
    const sessionId = scope === "session" ? this.sessionId : null;
    let recording = true;
    if (bridge.getToolStatsEnabled) {
      try {
        recording = await bridge.getToolStatsEnabled();
      } catch (err) {
        console.error("[tool-stats] enabled probe failed", err);
      }
    }
    this.view.setRecordingDisabled(!recording);
    const disabledHint = recording
      ? undefined
      : "Recording is disabled — no new tool calls are being recorded.";
    if (scope === "session" && !sessionId) {
      this.selectedName = "";
      this.view.setTools(
        [],
        "",
        disabledHint ?? "Open a conversation to see its tool calls.",
      );
      this.view.setInvocations("", []);
      return;
    }
    this.refreshing = true;
    this.view.setRefreshBusy(true);
    try {
      const summary = await bridge.getToolStatsSummary(
        sessionId ? { sessionId } : undefined,
      );
      const names = summary.map((row) => row.name);
      if (this.selectedName && !names.includes(this.selectedName)) {
        this.selectedName = "";
      }
      if (!this.selectedName && names.length > 0) {
        this.selectedName = names[0] ?? "";
      }
      this.view.setTools(
        summary,
        this.selectedName,
        disabledHint ??
          (scope === "session"
            ? "No tool calls recorded for this conversation."
            : undefined),
      );
      if (bridge.getToolDocOptimizationSnapshot) {
        try {
          const snapshot = await bridge.getToolDocOptimizationSnapshot();
          this.view.setOptimizationSnapshot(snapshot);
        } catch (err) {
          console.error("[tool-stats] optimization snapshot failed", err);
        }
      }
      await this.loadInvocations(this.selectedName);
    } catch (err) {
      console.error("[tool-stats] refresh failed", err);
    } finally {
      this.refreshing = false;
      this.view.setRefreshBusy(false);
    }
  }

  async reset(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.resetToolStats) return;
    const ok = await showConfirm(
      t("Reset all tool stats? Every recorded invocation will be deleted. This cannot be undone."),
      { title: t("Reset tool stats"), confirmLabel: t("Reset"), destructive: true, tone: "warning" },
    );
    if (!ok) return;
    this.view.setResetBusy(true);
    try {
      const removed = await bridge.resetToolStats();
      console.info(`[tool-stats] reset removed ${removed} rows`);
      this.selectedName = "";
      this.view.setTools([], "");
      this.view.setInvocations("", []);
      await this.refresh();
    } catch (err) {
      console.error("[tool-stats] reset failed", err);
    } finally {
      this.view.setResetBusy(false);
    }
  }

  async runOptimizationNow(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.runToolDocOptimizationNow || this.optimizing) return;
    this.optimizing = true;
    this.view.setOptimizeBusy(true);
    try {
      const snapshot = await bridge.runToolDocOptimizationNow();
      if (snapshot) {
        this.view.setOptimizationSnapshot(snapshot);
      }
      await this.refresh();
    } catch (err) {
      console.error("[tool-stats] optimization run failed", err);
    } finally {
      this.optimizing = false;
      this.view.setOptimizeBusy(false);
    }
  }

  private async revertTool(toolName: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.revertToolDocOptimization) return;
    try {
      const res = await bridge.revertToolDocOptimization(toolName);
      if (res?.snapshot) {
        this.view.setOptimizationSnapshot(res.snapshot);
      }
      await this.loadInvocations(this.selectedName);
    } catch (err) {
      console.error("[tool-stats] revert optimization failed", err);
    }
  }

  private async loadInvocations(name: string): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.listToolStatsInvocations || !name) {
      this.view.setInvocations(name, []);
      return;
    }
    const sessionId =
      this.view.getScope() === "session" ? this.sessionId : null;
    try {
      const rows = await bridge.listToolStatsInvocations({
        name,
        ...(sessionId ? { sessionId } : {}),
        limit: 200,
        offset: 0,
      });
      const mapped: ToolStatsInvocationRow[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        status: row.status,
        reason: row.reason,
        sessionId: row.sessionId,
        startedAt: row.startedAt,
        durationMs: row.durationMs,
        docRevision: row.docRevision,
        ...(row.returnCode != null ? { returnCode: row.returnCode } : {}),
        ...(row.sceneJson != null ? { sceneJson: row.sceneJson } : {}),
      }));
      const daily = bridge.getToolStatsDaily
        ? await bridge.getToolStatsDaily({
            name,
            ...(sessionId ? { sessionId } : {}),
          })
        : [];
      this.view.setInvocations(name, mapped, daily);
    } catch (err) {
      console.error("[tool-stats] load invocations failed", err);
      this.view.setInvocations(name, []);
    }
  }
}
