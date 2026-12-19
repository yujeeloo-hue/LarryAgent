import { formatRelativeTime } from "../../navigation/formatRelativeTime.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import { showSkillDialog, type SkillProjectOption } from "./SkillDialogView.js";
import { openSkillHistory } from "./SkillHistoryController.js";
import { skillOriginLabel, skillTextDiff } from "./skillDisplay.js";
import type {
  SkillCurationRow,
  SkillSuggestionRow,
  SkillWorkflowEvaluationRow,
  SkillWorkflowRow,
  SkillsRow,
  SkillsView,
} from "./SkillsView.js";
import { t } from "../../../../i18n/t.js";

function requireBridge(): NonNullable<Window["jellybot"]> {
  if (!window.jellybot) {
    throw new Error("Larry Agent bridge is unavailable");
  }
  return window.jellybot;
}

export class SkillsController {
  private destroyed = false;
  private skills: SkillRecord[] = [];
  private stats = new Map<string, SkillUsageStatsRow>();
  private proposals: SkillProposalView[] = [];
  private curation: SkillCurationStatus = { running: false };
  private workflowsOverview: SkillWorkflowsOverview = { workflows: [], evaluated: [] };
  private readonly workflowTestReports = new Map<string, SkillWorkflowTestReport>();
  private readonly testingWorkflowKeys = new Set<string>();
  private readonly compilingSkillIds = new Set<string>();
  private query = "";
  private projectNames = new Map<string, string>();
  private unsubscribeCurationProgress: (() => void) | null = null;
  private showTerminalCuration = false;
  private dismissedProgressAt: number | null = null;
  private curateNowInFlight = false;

  constructor(private readonly view: SkillsView) {
    this.view.setOnQueryChange((query) => {
      this.query = query;
      this.renderFiltered();
    });
    this.view.setOnAdd(() => {
      void this.onAdd();
    });
    this.view.setOnInstallZip(() => {
      void this.onInstallZip();
    });
    this.view.setOnEdit((id) => {
      void this.onEdit(id);
    });
    this.view.setOnRemove((id) => {
      void this.onRemove(id);
    });
    this.view.setOnToggle((id, enabled) => {
      void this.onToggle(id, enabled);
    });
    this.view.setOnHistory((id) => {
      void this.onHistory(id);
    });
    this.view.setOnDeprecate((id, deprecated) => {
      void this.onDeprecate(id, deprecated);
    });
    this.view.setOnResolveSuggestion((id, decision) => {
      void this.onResolveSuggestion(id, decision);
    });
    this.view.setOnCurateNow(() => {
      void this.onCurateNow();
    });
    this.view.setOnCancelCuration(() => {
      void this.onCancelCuration();
    });
    this.view.setOnDismissCuration(() => {
      this.onDismissCuration();
    });
    this.view.setOnTestWorkflow((skillId, workflowId) => {
      void this.onTestWorkflow(skillId, workflowId);
    });
    this.view.setOnCompileWorkflow((skillId) => {
      void this.onCompileWorkflow(skillId);
    });
  }

  mount(): HTMLElement {
    this.unsubscribeCurationProgress?.();
    this.unsubscribeCurationProgress =
      window.jellybot?.onSkillCurationProgress?.((progress) => {
        this.onCurationProgress(progress);
      }) ?? null;
    void this.reload();
    return this.view.root;
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribeCurationProgress?.();
    this.unsubscribeCurationProgress = null;
    this.view.setOnQueryChange(null);
    this.view.setOnAdd(null);
    this.view.setOnInstallZip(null);
    this.view.setOnEdit(null);
    this.view.setOnRemove(null);
    this.view.setOnToggle(null);
    this.view.setOnHistory(null);
    this.view.setOnDeprecate(null);
    this.view.setOnResolveSuggestion(null);
    this.view.setOnCurateNow(null);
    this.view.setOnCancelCuration(null);
    this.view.setOnDismissCuration(null);
    this.view.setOnTestWorkflow(null);
    this.view.setOnCompileWorkflow(null);
    this.view.dispose();
    this.view.root.remove();
  }

  private async reload(): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const bridge = requireBridge();
      const [skills, stats, proposals, curation, workflowsOverview] = await Promise.all([
        bridge.listSkills(),
        bridge.getSkillUsageStats().catch(() => [] as SkillUsageStatsRow[]),
        bridge.listSkillProposals().catch(() => [] as SkillProposalView[]),
        bridge.getSkillCurationStatus().catch(() => ({ running: false }) as SkillCurationStatus),
        bridge.listSkillWorkflows().catch(() => ({ workflows: [], evaluated: [] }) as SkillWorkflowsOverview),
      ]);
      const workspaces = await bridge.listWorkspaces().catch(() => [] as Workspace[]);
      if (this.destroyed) return;
      this.skills = skills;
      this.stats = new Map(stats.map((row) => [row.skillId, row]));
      this.proposals = proposals;
      this.curation = curation;
      this.workflowsOverview = workflowsOverview;
      this.projectNames = new Map(
        workspaces
          .map((workspace) => [workspaceSlug(workspace.path), workspace.name] as const)
          .filter(([slug]) => slug !== ""),
      );
      this.renderFiltered();
      this.renderWorkflows();
      this.renderSuggestions();
      this.renderCuration();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to load skills.";
      this.view.setStatus(message, "error");
      this.skills = [];
      this.view.setSkills([], { deprecated: [] });
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private renderFiltered(): void {
    const trimmed = this.query.trim();
    const visible = filterSkills(this.skills, this.query);
    const wfCountBySkill = new Map<string, number>();
    for (const wf of this.workflowsOverview.workflows) {
      wfCountBySkill.set(wf.skillId, (wfCountBySkill.get(wf.skillId) ?? 0) + 1);
    }
    const skippedSkillIds = new Set(
      this.workflowsOverview.evaluated
        .filter((e) => e.status === "skipped")
        .map((e) => e.skillId),
    );
    const toRow = (skill: SkillRecord): SkillsRow =>
      skillRow(
        skill,
        this.stats.get(skill.id),
        this.projectNames,
        wfCountBySkill.get(skill.id) ?? 0,
        skippedSkillIds.has(skill.id),
      );
    this.view.setSkills(
      visible.filter((s) => s.status !== "deprecated").map(toRow),
      {
        allSkills: this.skills.map(toRow),
        deprecated: visible.filter((s) => s.status === "deprecated").map(toRow),
        emptyMessage: trimmed
          ? `No skills match “${trimmed}”.`
          : "No skills configured.",
      },
    );
  }

  private renderWorkflows(): void {
    const activeRows: SkillWorkflowRow[] = this.workflowsOverview.workflows.map((item) => {
      const key = `${item.skillId}/${item.workflowId}`;
      const slug = (item.project ?? "").trim().toLowerCase();
      return {
        key,
        skillId: item.skillId,
        skillName: item.skillName,
        projectLabel: slug ? (this.projectNames.get(slug) ?? slug) : "Universal",
        workflowId: item.workflowId,
        title: item.title,
        description: item.description,
        mode: item.mode,
        relativePath: item.relativePath,
        hasTests: item.hasTests,
        testCount: item.testCount,
        source: item.source,
        testing: this.testingWorkflowKeys.has(key),
        testReport: this.workflowTestReports.get(key) ?? null,
      };
    });
    const evaluatedRows: SkillWorkflowEvaluationRow[] = this.workflowsOverview.evaluated.map((item) => ({
      skillId: item.skillId,
      skillName: item.skillName,
      status: item.status,
      statusLabel:
        item.status === "proposed"
          ? "Proposed"
          : item.status === "skipped"
            ? "Skipped"
            : "Failed",
      reason: item.reason,
      meta: `rev ${item.revision} · ${formatRelativeTime(item.at)}`,
      compiling: this.compilingSkillIds.has(item.skillId),
    }));
    this.view.setWorkflows(activeRows, evaluatedRows);
  }

  private async onTestWorkflow(skillId: string, workflowId: string): Promise<void> {
    const key = `${skillId}/${workflowId}`;
    if (this.testingWorkflowKeys.has(key)) return;
    this.testingWorkflowKeys.add(key);
    this.renderWorkflows();
    this.view.setStatus(null);
    try {
      const report = await requireBridge().testSkillWorkflow({ skillId, workflowId });
      if (this.destroyed) return;
      this.workflowTestReports.set(key, report);
      this.view.setStatus(
        report.ok
          ? t("Workflow tests passed ({passed}/{total}).", { passed: report.passed, total: report.total })
          : report.errorMessage ?? t("Workflow tests failed ({passed}/{total}).", { passed: report.passed, total: report.total }),
        report.ok ? "info" : "error",
      );
    } catch (err) {
      if (this.destroyed) return;
      this.view.setStatus(
        err instanceof Error ? err.message : t("Failed to run workflow tests."),
        "error",
      );
    } finally {
      this.testingWorkflowKeys.delete(key);
      if (!this.destroyed) this.renderWorkflows();
    }
  }

  private async onCompileWorkflow(skillId: string): Promise<void> {
    if (this.compilingSkillIds.has(skillId)) return;
    const skill = this.skills.find((s) => s.id === skillId);
    const label = skill?.name ?? skillId;
    this.compilingSkillIds.add(skillId);
    this.renderWorkflows();
    this.view.setStatus(t("Compiling workflow for “{label}”…", { label: label }));
    try {
      const outcome = await requireBridge().compileSkillWorkflow({ ref: skillId });
      if (this.destroyed) return;
      await this.reload();
      if (this.destroyed) return;
      if (outcome.status === "proposed") {
        this.view.setStatus(
          t("Proposed workflow “{workflowId}” for {skill} ({testsPassed} mock tests passed). Review it in Suggestions.", { workflowId: outcome.workflowId, skill: outcome.skill, testsPassed: outcome.testsPassed }),
        );
      } else if (outcome.status === "skipped") {
        this.view.setStatus(t("Skipped {skill}: {reason}", { skill: outcome.skill, reason: outcome.reason }));
      } else {
        this.view.setStatus(
          t("Workflow compilation failed for {skill}: {reason}", { skill: outcome.skill, reason: outcome.reason }),
          "error",
        );
      }
    } catch (err) {
      if (this.destroyed) return;
      this.view.setStatus(
        err instanceof Error ? err.message : t("Failed to compile workflow."),
        "error",
      );
    } finally {
      this.compilingSkillIds.delete(skillId);
      if (!this.destroyed) this.renderWorkflows();
    }
  }

  private renderSuggestions(): void {
    const names = new Map(this.skills.map((s) => [s.id, s.name]));
    this.view.setSuggestions(this.proposals.map((p) => suggestionRow(p, names)));
  }

  private async onHistory(id: string): Promise<void> {
    const skill = this.skills.find((s) => s.id === id);
    if (!skill) return;
    const restored = await openSkillHistory({ id: skill.id, name: skill.name });
    if (!restored || this.destroyed) return;
    await this.reload();
    if (!this.destroyed) this.view.setStatus(t("Restored an earlier revision of “{name}”.", { name: skill.name }));
  }

  private async onDeprecate(id: string, deprecated: boolean): Promise<void> {
    await this.runAction(
      async () => {
        await requireBridge().setSkillDeprecated({ id, deprecated });
      },
      deprecated ? "Failed to deprecate skill." : "Failed to reactivate skill.",
    );
  }

  private async onResolveSuggestion(id: string, decision: "accept" | "reject"): Promise<void> {
    await this.runAction(
      async () => {
        await requireBridge().resolveSkillProposal({ id, decision });
        return decision === "accept" ? t("Suggestion applied.") : t("Suggestion rejected.");
      },
      "Failed to resolve suggestion.",
    );
  }

  private renderCuration(): void {
    const progress = this.curation.progress;
    if (this.curation.running) {
      this.view.setCuration(
        progress
          ? curationProgressRow(progress)
          : { text: t("Scanning library…"), primary: t("Scanning library…"), running: true, showBar: true, percent: 8 },
      );
      return;
    }
    if (
      progress &&
      this.showTerminalCuration &&
      this.dismissedProgressAt !== progress.updatedAt
    ) {
      this.view.setCuration(curationProgressRow(progress));
      return;
    }
    this.view.setCuration({ text: "", running: false, kind: "idle", showBar: false });
  }

  private onCurationProgress(progress: SkillCurationProgress): void {
    if (this.destroyed) return;
    const running = progress.status === "running";
    this.curation = { ...this.curation, running, progress };
    if (running) {
      this.dismissedProgressAt = null;
      this.showTerminalCuration = true;
      this.view.setCuration(curationProgressRow(progress));
      return;
    }
    this.showTerminalCuration = true;
    this.view.setCuration(curationProgressRow(progress));
    if (!this.curateNowInFlight) {
      void this.reload();
    }
  }

  private async onCancelCuration(): Promise<void> {
    try {
      await requireBridge().cancelSkillCuration?.();
    } catch {
    }
  }

  private onDismissCuration(): void {
    this.dismissedProgressAt = this.curation.progress?.updatedAt ?? Date.now();
    this.showTerminalCuration = false;
    this.view.setCuration({ text: "", running: false, kind: "idle", showBar: false });
  }

  private async onCurateNow(): Promise<void> {
    this.dismissedProgressAt = null;
    this.showTerminalCuration = true;
    this.curateNowInFlight = true;
    this.view.setCuration({
      text: t("Scanning library…"),
      primary: t("Scanning library…"),
      running: true,
      showBar: true,
      percent: 6,
    });
    this.view.setStatus(null);
    try {
      const status = await requireBridge().curateSkillsNow();
      if (this.destroyed) return;
      this.curation = status;
      await this.reload();
      if (this.destroyed) return;
      this.renderCuration();
    } catch (err) {
      if (this.destroyed) return;
      const message = err instanceof Error ? err.message : t("Curation failed.");
      this.view.setCuration({
        text: message,
        primary: t("Curation failed"),
        detail: message,
        running: false,
        kind: "error",
        percent: 100,
        showBar: true,
      });
    } finally {
      this.curateNowInFlight = false;
    }
  }

  private async runAction(
    action: () => Promise<string | void>,
    failure: string,
  ): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const message = await action();
      if (this.destroyed) return;
      await this.reload();
      if (message && !this.destroyed) this.view.setStatus(message);
    } catch (err) {
      if (this.destroyed) return;
      this.view.setStatus(err instanceof Error ? err.message : failure, "error");
      this.view.setBusy(false);
    }
  }

  private async onAdd(): Promise<void> {
    const draft = await showSkillDialog({
      projectOptions: await this.projectPickerChoices(),
    });
    if (!draft || this.destroyed) return;
    await this.persistUpsert(draft);
  }

  private async onInstallZip(): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      let result = await requireBridge().installSkillZip();
      if (this.destroyed) return;
      if (result && "conflict" in result) {
        const overwrite = await showConfirm(result.message, {
          title: t("Replace existing skill?"),
          detail: t("Overwrite will replace the existing skill package(s) with the same name."),
          confirmLabel: t("Overwrite"),
          destructive: true,
        });
        if (this.destroyed) return;
        result = overwrite
          ? await requireBridge().installSkillZip({ overwriteToken: result.token })
          : null;
        if (this.destroyed) return;
      }
      if (!result || "conflict" in result) {
        this.view.setBusy(false);
        return;
      }
      const names = result.installed.map((s) => s.name).join(", ");
      const overwritten =
        result.overwritten.length > 0
          ? ` (replaced ${result.overwritten.join(", ")})`
          : "";
      this.view.setStatus(
        t("Installed {length} skill(s): {names}{overwritten}.", { length: result.installed.length, names: names, overwritten: overwritten }),
      );
      await this.reload();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to install skill package.";
      this.view.setStatus(message, "error");
      this.view.setBusy(false);
    }
  }

  private async onEdit(id: string): Promise<void> {
    const existing = this.skills.find((s) => s.id === id);
    if (!existing) return;
    const draft = await showSkillDialog({
      id: existing.id,
      name: existing.name,
      description: existing.description,
      body: existing.body,
      enabled: existing.enabled,
      project: existing.project ?? "",
      projectOptions: await this.projectPickerChoices(),
    });
    if (!draft || this.destroyed) return;
    await this.persistUpsert({ ...draft, id });
  }

  private async projectPickerChoices(): Promise<SkillProjectOption[]> {
    if (this.projectNames.size === 0) {
      const workspaces = await requireBridge()
        .listWorkspaces()
        .catch(() => [] as Workspace[]);
      if (this.destroyed) return [];
      this.projectNames = new Map(
        workspaces
          .map((workspace) => [workspaceSlug(workspace.path), workspace.name] as const)
          .filter(([slug]) => slug !== ""),
      );
    }
    const choices: SkillProjectOption[] = [...this.projectNames].map(
      ([slug, label]) => ({ value: slug, label }),
    );
    const known = new Set(choices.map((choice) => choice.value));
    for (const slug of knownProjects(this.skills)) {
      if (!known.has(slug)) choices.push({ value: slug, label: slug });
    }
    return choices.sort((a, b) => a.label.localeCompare(b.label));
  }

  private async persistUpsert(draft: {
    id?: string;
    name: string;
    description: string;
    body: string;
    enabled: boolean;
    project: string;
  }): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      await requireBridge().upsertSkill(draft);
      if (this.destroyed) return;
      await this.reload();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to save skill.";
      this.view.setStatus(message, "error");
      this.view.setBusy(false);
    }
  }

  private async onRemove(id: string): Promise<void> {
    const existing = this.skills.find((s) => s.id === id);
    const name = existing?.name ?? "this skill";
    const bridge = requireBridge();
    const ok = await showConfirm(
      t("Remove “{name}”? It will no longer appear in the agent catalog.", { name: name }),
      { title: t("Remove skill"), confirmLabel: t("Remove"), destructive: true },
    );
    if (!ok || this.destroyed) return;

    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      await bridge.removeSkill(id);
      if (this.destroyed) return;
      await this.reload();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to remove skill.";
      this.view.setStatus(message, "error");
      this.view.setBusy(false);
    }
  }

  private async onToggle(id: string, enabled: boolean): Promise<void> {
    this.view.setBusy(true);
    this.view.setStatus(null);
    try {
      const record = await requireBridge().setSkillEnabled({ id, enabled });
      if (this.destroyed) return;
      this.patchSkill(record);
      this.renderFiltered();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to update skill.";
      this.view.setStatus(message, "error");
      await this.reload();
    } finally {
      if (!this.destroyed) this.view.setBusy(false);
    }
  }

  private patchSkill(record: SkillRecord): void {
    const index = this.skills.findIndex((s) => s.id === record.id);
    if (index >= 0) {
      this.skills[index] = record;
    } else {
      this.skills.push(record);
    }
  }
}

function skillRow(
  skill: SkillRecord,
  stats: SkillUsageStatsRow | undefined,
  projectNames: ReadonlyMap<string, string>,
  workflowCount: number,
  workflowSkipped: boolean,
): SkillsRow {
  const slug = (skill.project ?? "").trim().toLowerCase();
  return {
    id: skill.id,
    name: skill.name,
    enabled: skill.enabled,
    description: skill.description,
    body: skill.body,
    fileCount: Array.isArray(skill.files) ? skill.files.length : 0,
    originLabel: skillOriginLabel(skill.origin),
    projectLabel: slug ? (projectNames.get(slug) ?? slug) : "Universal",
    project: slug,
    ...(workflowCount > 0 ? { workflowCount } : {}),
    ...(workflowSkipped ? { workflowSkipped: true } : {}),
    usage: usageLine(stats),
    successRate: successRate(stats),
    deprecated: skill.status === "deprecated",
    ...(skill.supersededByName ? { supersededByName: skill.supersededByName } : {}),
  };
}

function usageLine(stats: SkillUsageStatsRow | undefined): string {
  if (!stats || stats.uses === 0) return t("Not used yet");
  return t("Used {uses}× · last {time}", {
    uses: stats.uses,
    time: formatRelativeTime(stats.lastUsedAt),
  });
}

function successRate(stats: SkillUsageStatsRow | undefined): number | null {
  if (!stats || stats.finished === 0) return null;
  return Math.round((stats.successes / stats.finished) * 100);
}

const PROPOSAL_KIND_LABELS: Record<SkillProposalView["kind"], string> = {
  patch: "Edit",
  update: "Update",
  merge: "Merge",
  deprecate: "Deprecate",
};

function suggestionRow(
  proposal: SkillProposalView,
  names: Map<string, string>,
): SkillSuggestionRow {
  const targets = proposal.targetIds.map((id) => names.get(id) ?? id);
  return {
    id: proposal.id,
    kind: proposal.kind,
    title: `${PROPOSAL_KIND_LABELS[proposal.kind]} · ${targets.join(", ")}`,
    reason: proposal.reason,
    meta: `${skillOriginLabel(proposal.actor)} · ${formatRelativeTime(proposal.createdAt)}`,
    stale: proposal.stale,
    changes: proposal.changes.map((change) => ({
      name: change.skillId ? change.name : `${change.name} (new)`,
      diff: skillTextDiff(change.before, change.after),
    })),
  };
}

function curationProgressRow(progress: SkillCurationProgress): SkillCurationRow {
  const running = progress.status === "running";
  if (progress.phase === "scan") {
    const primary = t("Scanning library…");
    const detail =
      progress.scannedCount !== undefined
        ? t("{count} active skills", { count: progress.scannedCount })
        : undefined;
    return {
      text: detail ? `${primary} · ${detail}` : primary,
      primary,
      ...(detail ? { detail } : {}),
      running,
      percent: progress.percent,
      showBar: true,
    };
  }

  if (progress.phase === "review") {
    const primary = t("Reviewing {index}/{total}", {
      index: progress.index ?? 1,
      total: progress.total ?? 1,
    });
    const detail = progress.target;
    return {
      text: detail ? `${primary} · ${detail}` : primary,
      primary,
      ...(detail ? { detail } : {}),
      running,
      percent: progress.percent,
      showBar: true,
    };
  }

  if (progress.phase === "workflows") {
    const primary = t("Compiling workflow {index}/{total}", {
      index: progress.index ?? 1,
      total: progress.total ?? 1,
    });
    const subParts: string[] = [];
    if (progress.target) subParts.push(progress.target);
    if (progress.workflowStage === "classify") {
      subParts.push(t("classifying"));
    } else if (progress.workflowStage === "generate") {
      const modePrefix = progress.workflowMode === "preflight" ? "preflight · " : "";
      subParts.push(
        `${modePrefix}${t("attempt {attempt}/{maxAttempts}", {
          attempt: progress.attempt ?? 1,
          maxAttempts: progress.maxAttempts ?? 4,
        })}`,
      );
    } else if (progress.workflowStage === "verify") {
      const modePrefix = progress.workflowMode === "preflight" ? "preflight · " : "";
      subParts.push(
        `${modePrefix}${t("attempt {attempt}/{maxAttempts} · mock tests", {
          attempt: progress.attempt ?? 1,
          maxAttempts: progress.maxAttempts ?? 4,
        })}`,
      );
    } else if (progress.workflowStage === "postmortem") {
      subParts.push(t("postmortem"));
    } else if (progress.workflowStage === "downgrade_preflight") {
      subParts.push(t("postmortem → preflight"));
    }
    const detail = subParts.join(" · ");
    return {
      text: detail ? `${primary} · ${detail}` : primary,
      primary,
      ...(detail ? { detail } : {}),
      running,
      percent: progress.percent,
      showBar: true,
    };
  }

  const jump =
    progress.jump === "suggestions"
      ? { label: t("Suggestions"), target: "suggestions" as const }
      : progress.jump === "workflows"
        ? { label: t("Workflows"), target: "workflows" as const }
        : undefined;

  if (progress.stopped) {
    const primary = t("Curation stopped");
    const detail = summarizeCounts(progress);
    return {
      text: detail ? `${primary} · ${detail}` : primary,
      primary,
      ...(detail ? { detail } : {}),
      running: false,
      kind: "partial",
      percent: progress.percent,
      ...(jump ? { jump } : {}),
      showBar: true,
    };
  }

  if (progress.status === "error") {
    const primary = t("Curation failed");
    const detail = progress.error;
    return {
      text: detail ? `${primary} · ${detail}` : primary,
      primary,
      ...(detail ? { detail } : {}),
      running: false,
      kind: "error",
      percent: 100,
      showBar: true,
    };
  }

  if (progress.status === "partial") {
    const errors = progress.errorCount ?? 1;
    const primary =
      errors === 1
        ? t("Curated with 1 error")
        : t("Curated with {count} errors", { count: errors });
    const detail = summarizeCounts(progress);
    return {
      text: detail ? `${primary} · ${detail}` : primary,
      primary,
      ...(detail ? { detail } : {}),
      running: false,
      kind: "partial",
      percent: 100,
      ...(jump ? { jump } : {}),
      showBar: true,
    };
  }

  const primary = t("Curated");
  const counts = summarizeCounts(progress);
  const detail =
    counts ??
    (progress.scannedCount !== undefined
      ? t("No changes · {count} scanned", { count: progress.scannedCount })
      : t("No changes"));
  return {
    text: `${primary} · ${detail}`,
    primary,
    detail,
    running: false,
    kind: "success",
    percent: 100,
    ...(jump ? { jump } : {}),
    showBar: true,
  };
}

function summarizeCounts(progress: SkillCurationProgress): string | undefined {
  const parts: string[] = [];
  if (progress.appliedCount && progress.appliedCount > 0) {
    parts.push(t("{count} applied", { count: progress.appliedCount }));
  }
  if (progress.suggestionCount && progress.suggestionCount > 0) {
    parts.push(
      progress.suggestionCount === 1
        ? t("1 suggestion")
        : t("{count} suggestions", { count: progress.suggestionCount }),
    );
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function filterSkills(skills: SkillRecord[], query: string): SkillRecord[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return skills;
  return skills.filter(
    (skill) =>
      skill.name.toLowerCase().includes(needle) ||
      skill.description.toLowerCase().includes(needle),
  );
}

function knownProjects(skills: SkillRecord[]): string[] {
  const seen = new Set<string>();
  for (const skill of skills) {
    const slug = (skill.project ?? "").trim().toLowerCase();
    if (slug) seen.add(slug);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

function workspaceSlug(path: string): string {
  const parts = path.split(/[\\/]+/).filter((part) => part && part !== "~");
  return (parts[parts.length - 1] ?? "").trim().toLowerCase();
}
