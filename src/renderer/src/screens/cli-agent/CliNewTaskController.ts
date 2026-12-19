import { NewTaskView } from "../new-task/NewTaskView.js";
import { CLI_AGENT_DISPLAY_NAMES, createCliAgentIcon } from "../../ui/cliAgentIcons.js";
import { isImeComposing } from "../../ui/ime.js";
import { showAlert } from "../../ui/messageDialogs.js";
import { bindComposerAttachments } from "../../ui/taskComposer/bindComposerAttachments.js";
import {
  persistCliModelPrefs,
  resolveSavedCliEffort,
  resolveSavedCliModel,
} from "./cliModelPrefs.js";
import { pruneAcpComposerPlusMenu } from "./pruneAcpComposer.js";

export type CliNewTaskControllerOptions = {
  agent: CliAgentEntrySnapshot;
  initialProject: CliAgentProject;
  onSessionStarted: (sessionId: string, agentId: CliAgentId) => void;
};

/**
 * New-task screen for an ACP CLI Agent (`Antigravity`, `Cursor`, or `Codex`).
 * Reuses real `NewTaskView` with a large borderless Agent Logo and strictly
 * pruned composer controls.
 */
export class CliNewTaskController {
  private readonly view = new NewTaskView();
  private readonly alertBanner: HTMLElement;
  private attachmentsApi:
    | ReturnType<typeof bindComposerAttachments>
    | undefined;
  private projects: CliAgentProject[];
  private selectedProject: CliAgentProject;
  private selectedModel: string;
  private reasoningEffort: ReasoningEffort;
  private runMode: "agent" | "plan" | "ask" = "agent";
  private fullPermissions: boolean;
  private starting = false;
  private syncingComposer = false;

  constructor(private readonly options: CliNewTaskControllerOptions) {
    this.projects = [...options.agent.projects];
    if (!this.projects.some((p) => p.id === options.initialProject.id)) {
      this.projects.unshift(options.initialProject);
    }
    this.selectedProject = options.initialProject;
    this.selectedModel = resolveSavedCliModel(options.agent);
    this.reasoningEffort = resolveSavedCliEffort(options.agent, this.selectedModel);
    this.fullPermissions = options.agent.config.defaultFullPermissions === true;

    this.view.composer.root.classList.add("is-acp-composer");
    this.view.composer.setContextUsageVisible(false);
    this.view.composer.setWorkflowsAllowed(false);
    pruneAcpComposerPlusMenu(this.view.composer.plusMenu, options.agent.agentId);

    this.alertBanner = document.createElement("div");
    this.alertBanner.className = "acp-composer-banner";
    this.alertBanner.hidden = true;
    this.view.composer.root
      .querySelector(".composer-collapse-inner")
      ?.prepend(this.alertBanner);
  }

  mount(): HTMLElement {
    const agentId = this.options.agent.agentId;
    const displayName = CLI_AGENT_DISPLAY_NAMES[agentId];

    // Large, borderless Agent Logo (colored when available) above the title
    const hero = this.view.root.querySelector<HTMLElement>(".welcome-hero");
    if (hero) {
      hero.replaceChildren();
      const iconWrap = document.createElement("div");
      iconWrap.className = "cli-hero-icon";
      iconWrap.append(createCliAgentIcon(agentId, 64, "color"));
      const h1 = document.createElement("h1");
      h1.className = "welcome-title";
      h1.textContent = displayName;
      hero.append(iconWrap, h1);
    }

    this.syncWorkspaces();
    this.view.setOnSelectWorkspace((id) => {
      const next = this.projects.find((p) => p.id === id);
      if (next) {
        this.selectedProject = next;
        this.syncWorkspaces();
      }
    });
    this.view.setOnCreateWorkspace(() => {
      void this.addManualWorkspace();
    });
    this.view.workspaceButton.addEventListener("click", () => {
      this.view.setWorkspaceMenuOpen(!this.view.isWorkspaceMenuOpen());
    });
    document.addEventListener("pointerdown", this.onDocumentPointerDown);
    document.addEventListener("keydown", this.onDocumentKeyDown);

    const providers = this.options.agent.probe.models.map((m) => ({
      id: m.id,
      name: m.label,
      modelId: m.id,
      baseUrl: "",
      hideModelSubtitle: true,
      reasoningLevels: m.reasoningLevels ?? [],
      ...(m.defaultReasoningEffort
        ? { reasoningDefaultLevel: m.defaultReasoningEffort }
        : {}),
    }));
    this.syncingComposer = true;
    try {
      this.view.composer.setProviders(providers, this.selectedModel);
      this.view.composer.setReasoningEffort(this.reasoningEffort);
    } finally {
      this.syncingComposer = false;
    }
    this.view.composer.setOnReasoningEffortSelect((level) => {
      if (this.syncingComposer) return;
      this.reasoningEffort = level;
      this.view.composer.setReasoningEffort(level);
      persistCliModelPrefs(this.options.agent, {
        defaultModel: this.selectedModel,
        effortModelId: this.selectedModel,
        reasoningEffort: level,
      });
    });
    this.view.composer.setOnProviderSelect((id) => {
      this.selectedModel = id;
      this.reasoningEffort = resolveSavedCliEffort(
        this.options.agent,
        id,
        this.reasoningEffort,
      );
      this.syncingComposer = true;
      try {
        this.view.composer.setProviders(providers, id);
        this.view.composer.setReasoningEffort(this.reasoningEffort);
      } finally {
        this.syncingComposer = false;
      }
      persistCliModelPrefs(this.options.agent, { defaultModel: id });
    });
    this.view.composer.setComposerRunMode(this.runMode);
    this.view.composer.setOnRunModeSelect((mode) => {
      if (mode === "ask" && agentId === "antigravity") return;
      if (mode === "agent" || mode === "plan" || mode === "ask") {
        this.runMode = mode;
        this.view.composer.setComposerRunMode(mode);
      }
    });
    this.view.composer.setPermissionsEnabled(this.fullPermissions);
    this.view.composer.setOnPermissionsSelect((full) => {
      this.fullPermissions = full;
      this.view.composer.setPermissionsEnabled(full);
    });

    this.attachmentsApi = bindComposerAttachments({
      composer: this.view.composer,
      syncSendEnabled: () => this.syncSendEnabled(),
    });

    const ready = this.options.agent.probe.status === "ready";
    this.view.composer.setHealthOk(ready);
    this.syncSendEnabled();
    if (!ready) {
      this.alertBanner.hidden = false;
      const statusText =
        this.options.agent.probe.status === "auth_required"
          ? `${displayName} · Sign in required`
          : `${displayName} · Not installed`;
      this.alertBanner.textContent = statusText;
    }

    this.view.textarea.addEventListener("input", () => {
      this.syncSendEnabled();
    });
    this.view.sendButton.addEventListener("click", () => {
      void this.submit();
    });
    this.view.textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !isImeComposing(event)) {
        event.preventDefault();
        void this.submit();
      }
    });

    queueMicrotask(() => {
      this.view.textarea.focus({ preventScroll: true });
    });

    return this.view.root;
  }

  destroy(): void {
    document.removeEventListener("pointerdown", this.onDocumentPointerDown);
    document.removeEventListener("keydown", this.onDocumentKeyDown);
    this.attachmentsApi?.destroy();
    this.attachmentsApi = undefined;
    this.view.root.remove();
  }

  private readonly onDocumentPointerDown = (event: PointerEvent): void => {
    if (!this.view.isWorkspaceMenuOpen()) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (
      this.view.workspaceMenu.contains(target) ||
      this.view.workspaceButton.contains(target)
    ) {
      return;
    }
    this.view.setWorkspaceMenuOpen(false);
  };

  private readonly onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this.view.isWorkspaceMenuOpen()) {
      this.view.setWorkspaceMenuOpen(false);
    }
  };

  private syncWorkspaces(): void {
    this.view.setWorkspaces(
      this.projects.map((p) => ({ id: p.id, name: p.name, path: p.path })),
      this.selectedProject.id,
    );
  }

  private async addManualWorkspace(): Promise<void> {
    const bridge = window.jellybot;
    if (!bridge?.pickWorkspaceFolder || !bridge.cliAgents) return;
    const picked = await bridge.pickWorkspaceFolder();
    if (!picked?.trim()) return;
    const folder = picked.trim();
    const agentId = this.options.agent.agentId;
    const existingManual = this.options.agent.config.manualProjects ?? [];
    const norm = (p: string) => p.replace(/[\\/]+$/, "").toLowerCase();
    const nextManual = existingManual.some((p) => norm(p) === norm(folder))
      ? existingManual
      : [...existingManual, folder];

    try {
      await bridge.cliAgents.updateConfig({
        agents: { [agentId]: { manualProjects: nextManual } },
      });
      this.options.agent.config.manualProjects = nextManual;
      const list = await bridge.cliAgents.list({ forceProbe: false });
      const refreshed = list.agents.find((a) => a.agentId === agentId);
      if (refreshed) {
        this.projects = [...refreshed.projects];
        const match = this.projects.find((p) => norm(p.path) === norm(folder));
        if (match) {
          this.selectedProject = match;
        }
      }
      if (norm(this.selectedProject.path) !== norm(folder)) {
        const baseName = folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || folder;
        const fallback: CliAgentProject = {
          id: `manual-${agentId}-${Date.now()}`,
          agentId,
          name: baseName,
          path: folder,
          source: "manual",
        };
        this.projects = [fallback, ...this.projects];
        this.selectedProject = fallback;
      }
      this.syncWorkspaces();
    } catch (err) {
      await showAlert(err instanceof Error ? err.message : String(err));
    }
  }

  private syncSendEnabled(): void {
    const ready = this.options.agent.probe.status === "ready";
    const hasText = this.view.textarea.value.trim().length > 0;
    const hasAttachments =
      (this.attachmentsApi?.getAttachments().length ?? 0) > 0;
    this.view.composer.setSendEnabled(
      ready && !this.starting && (hasText || hasAttachments),
    );
  }

  private async submit(): Promise<void> {
    if (this.starting) return;
    if (this.options.agent.probe.status !== "ready") return;
    const text = this.view.textarea.value.trim();
    const attachments = this.attachmentsApi?.getAttachments() ?? [];
    if (!text && attachments.length === 0) return;

    const bridge = window.jellybot;
    if (!bridge) return;

    const selectedModelInfo = this.options.agent.probe.models.find(
      (m) => m.id === this.selectedModel,
    );
    const effortAdjustable = (selectedModelInfo?.reasoningLevels?.length ?? 0) > 1;

    this.starting = true;
    this.syncSendEnabled();
    try {
      const res = await bridge.startTurn({
        cliAgent: this.options.agent.agentId,
        cliCwd: this.selectedProject.path,
        workspaceId: this.selectedProject.id,
        providerId: this.selectedModel,
        runMode: this.runMode,
        fullPermissions: this.fullPermissions,
        ...(effortAdjustable ? { reasoningEffort: this.reasoningEffort } : {}),
        userText: text,
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      this.view.textarea.value = "";
      this.attachmentsApi?.clear();
      this.options.onSessionStarted(res.sessionId, this.options.agent.agentId);
    } catch (err) {
      this.starting = false;
      this.syncSendEnabled();
      await showAlert(err instanceof Error ? err.message : String(err));
    }
  }
}
