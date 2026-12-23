import type {
  CocoCommand,
  CocoSnapshot,
  CocoTeammate,
  CocoTeammateAgentPromptReadResult,
  CocoTeammateSaveInput,
} from "../../../../coco/types.js";
import type { CocoProfile, CocoProfileSaveInput } from "../../../../coco/profile.js";
import { cocoAvatarKey } from "./cocoAvatar.js";
import { CocoProfileEditor, renderCocoProfileCard } from "./CocoProfileView.js";
import { t } from "../../../../i18n/t.js";
import { showConfirm } from "../../ui/messageDialogs.js";
import {
  resolveTeammateTargetSession,
  type TeammateTargetSession,
} from "../conversation/cocoTeammateSpeaker.js";
import {
  CocoTeammatesView,
  type CocoTeammateProviderOption,
} from "./CocoTeammatesView.js";

export type CocoTeammatesControllerOptions = {
  command(command: CocoCommand): Promise<void>;
  profile?: {
    read(): Promise<CocoProfile>;
    save(input: CocoProfileSaveInput): Promise<void>;
    activeProviderId(): string;
  };
  readMemory(memberId: string): Promise<string>;
  readAgentPrompt?(memberId?: string): Promise<CocoTeammateAgentPromptReadResult>;
  listProviders?(): Promise<readonly CocoTeammateProviderOption[]>;
  subscribeProviders?(listener: (providers: readonly CocoTeammateProviderOption[]) => void): () => void;
  onOpenSession?(sessionId: string): void;
  onEditingChanged?(editing: boolean): void;
  onNotice?(text: string): void;
};

export class CocoTeammatesController {
  readonly view: CocoTeammatesView;
  private snapshot: CocoSnapshot | undefined;
  private editing = false;
  private profileEditor: CocoProfileEditor | undefined;
  private editingMemberId: string | undefined;
  private memoryRequest = 0;
  private providers: CocoTeammateProviderOption[] = [];
  private providersLoaded = false;
  private lastRosterKey: string | undefined;
  private unsubscribeProviders: (() => void) | undefined;
  private togglingIds = new Set<string>();
  private destroyed = false;

  constructor(private readonly options: CocoTeammatesControllerOptions) {
    this.view = new CocoTeammatesView({
      onAdd: () => this.openEditor(undefined),
      onEdit: (member) => this.openEditor(member),
      onDelete: (member) => { void this.confirmDelete(member); },
      onToggleEnabled: (member) => { void this.toggleEnabled(member); },
      onOpenMember: (member) => this.openMemberSession(member),
      onSave: (payload) => this.save(payload),
      onCancel: () => this.closeEditor(),
    });
    this.unsubscribeProviders = this.options.subscribeProviders?.((nextProviders) => {
      if (this.destroyed) return;
      this.applyProviders(nextProviders);
    });
    if (this.options.listProviders) {
      void this.options.listProviders()
        .then((nextProviders) => {
          if (this.destroyed) return;
          this.applyProviders(nextProviders);
        })
        .catch(() => {});
    }
  }

  get isEditing(): boolean {
    return this.editing;
  }

  destroy(): void {
    this.destroyed = true;
    this.unsubscribeProviders?.();
    this.unsubscribeProviders = undefined;
    this.profileEditor?.dispose();
    this.view.destroy();
  }

  update(snapshot: CocoSnapshot): void {
    this.snapshot = snapshot;
    if (this.editing) {
      this.profileEditor?.setModel(this.profileModel());
      if (this.editingMemberId && (snapshot.busyTeammateIds ?? []).includes(this.editingMemberId)) {
        this.closeEditor();
        this.options.onNotice?.(t("Editing closed because this teammate started executing a task."));
        return;
      }
      this.view.updateProviders(this.providers, this.providersLoaded, snapshot.settings.providerId);
      return;
    }
    this.renderRoster();
  }

  closeEditor(): void {
    if (!this.editing) return;
    this.editing = false;
    const wasProfile = Boolean(this.profileEditor);
    this.profileEditor?.dispose();
    this.profileEditor = undefined;
    this.editingMemberId = undefined;
    this.memoryRequest++;
    this.lastRosterKey = undefined;
    this.options.onEditingChanged?.(false);
    this.renderRoster(true);
    if (wasProfile) this.view.root.querySelector<HTMLButtonElement>(".coco-profile-card button")?.focus();
  }

  private applyProviders(nextProviders: readonly CocoTeammateProviderOption[]): void {
    this.providers = nextProviders.map(provider => ({
      id: provider.id,
      name: provider.name,
      modelId: provider.modelId,
    }));
    this.providersLoaded = true;
    if (this.editing) {
      this.profileEditor?.setModel(this.profileModel());
      this.view.updateProviders(this.providers, this.providersLoaded, this.snapshot?.settings.providerId);
      return;
    }
    if (this.snapshot) this.renderRoster();
  }

  private renderRoster(force = false): void {
    const teammates = this.snapshot?.teammates ?? [];
    const busyIds = new Set(this.snapshot?.busyTeammateIds ?? []);
    const targetSessionsByMemberId = new Map<string, TeammateTargetSession>();
    for (const member of teammates) {
      const target = resolveTeammateTargetSession(this.snapshot, member.id);
      if (target) targetSessionsByMemberId.set(member.id, target);
    }
    const avatar = this.snapshot?.cocoAvatar;
    const cocoName = this.snapshot?.cocoName;
    const model = this.profileModel();
    const key = JSON.stringify([
      cocoAvatarKey(avatar),
      cocoName,
      model,
      teammates,
      [...busyIds].sort(),
      [...targetSessionsByMemberId.entries()],
      this.providers,
      this.providersLoaded,
    ]);
    if (!force && key === this.lastRosterKey) return;
    this.lastRosterKey = key;
    this.view.renderRoster({
      ...(this.options.profile ? { profileCard: renderCocoProfileCard(avatar, model, () => this.openProfile(), cocoName) } : {}),
      teammates,
      busyIds,
      targetSessionsByMemberId,
      providers: this.providers,
      providersLoaded: this.providersLoaded,
    });
  }

  private profileModel(): string {
    const providerId = this.snapshot?.settings.providerId || this.options.profile?.activeProviderId();
    const provider = this.providers.find(provider => provider.id === providerId);
    return provider?.name.trim() || provider?.modelId ||
      t(providerId && this.providersLoaded ? "Unavailable model" : "Active model");
  }

  private openProfile(): void {
    const profile = this.options.profile;
    if (!profile || this.profileEditor || this.editing) return;
    this.editing = true;
    this.options.onEditingChanged?.(true);
    const editor = this.profileEditor = new CocoProfileEditor(
      this.profileModel(),
      () => profile.read(),
      async input => {
        await profile.save(input);
        if (!this.destroyed) this.closeEditor();
      },
      () => this.closeEditor(),
      name => (this.snapshot?.teammates ?? []).some(member => member.name.trim().toLowerCase() === name.toLowerCase())
        ? t("A teammate already uses this name.")
        : undefined,
    );
    this.view.destroy();
    this.view.root.replaceChildren(editor.root);
    const scroll = this.view.root.closest<HTMLElement>(".coco-main");
    if (scroll) scroll.scrollTop = 0;
    editor.focus();
  }

  private openMemberSession(member: CocoTeammate): void {
    const target = resolveTeammateTargetSession(this.snapshot, member.id);
    if (!target) return;
    this.options.onOpenSession?.(target.sessionId);
  }

  private openEditor(member: CocoTeammate | undefined): void {
    const teammates = this.snapshot?.teammates ?? [];
    if (member && (this.snapshot?.busyTeammateIds ?? []).includes(member.id)) {
      this.options.onNotice?.(t("This teammate is currently executing a task and cannot be modified until it finishes."));
      return;
    }
    this.editing = true;
    this.editingMemberId = member?.id;
    this.lastRosterKey = undefined;
    this.options.onEditingChanged?.(true);

    const req = ++this.memoryRequest;
    const hasAgentPromptReader = Boolean(this.options.readAgentPrompt);
    this.view.renderEditor({
      member,
      existing: teammates,
      cocoName: this.snapshot?.cocoName,
      providers: this.providers,
      providersLoaded: this.providersLoaded,
      defaultProviderId: this.snapshot?.settings.providerId ?? "",
      memory: "",
      memoryLoading: Boolean(member),
      agentPrompt: "",
      defaultAgentPrompt: "",
      agentPromptLoading: hasAgentPromptReader,
    });

    if (member) {
      void this.options.readMemory(member.id)
        .then((memory) => {
          if (!this.editing || this.memoryRequest !== req || this.editingMemberId !== member.id) return;
          this.view.updateLoadedDocs({ memory, memoryLoading: false });
        })
        .catch(() => {
          if (!this.editing || this.memoryRequest !== req || this.editingMemberId !== member.id) return;
          this.view.updateLoadedDocs({ memory: "", memoryLoading: false });
        });
    }

    if (this.options.readAgentPrompt) {
      void this.options.readAgentPrompt(member?.id)
        .then((doc) => {
          if (!this.editing || this.memoryRequest !== req || this.editingMemberId !== member?.id) return;
          this.view.updateLoadedDocs({
            agentPrompt: doc.content,
            defaultAgentPrompt: doc.defaultContent,
            agentPromptLoading: false,
          });
        })
        .catch(() => {
          if (!this.editing || this.memoryRequest !== req || this.editingMemberId !== member?.id) return;
          this.view.updateLoadedDocs({
            agentPrompt: "",
            defaultAgentPrompt: "",
            agentPromptLoading: false,
          });
        });
    }
  }

  private async save(payload: CocoTeammateSaveInput): Promise<void> {
    await this.options.command({ type: "teammate", action: "save", teammate: payload });
    this.editing = false;
    this.editingMemberId = undefined;
    this.memoryRequest++;
    this.lastRosterKey = undefined;
    this.options.onEditingChanged?.(false);
    this.renderRoster(true);
  }

  private async toggleEnabled(member: CocoTeammate): Promise<void> {
    if ((this.snapshot?.busyTeammateIds ?? []).includes(member.id)) {
      this.options.onNotice?.(t("This teammate is currently executing a task and cannot be modified until it finishes."));
      return;
    }
    if (this.togglingIds.has(member.id)) return;
    this.togglingIds.add(member.id);
    try {
      await this.options.command({
        type: "teammate",
        action: "save",
        teammate: {
          id: member.id,
          name: member.name,
          duty: member.duty,
          enabled: !member.enabled,
        },
      });
    } catch (error) {
      if (!this.destroyed) {
        this.options.onNotice?.(error instanceof Error ? error.message : String(error));
      }
    } finally {
      this.togglingIds.delete(member.id);
    }
  }

  private async confirmDelete(member: CocoTeammate): Promise<void> {
    if ((this.snapshot?.busyTeammateIds ?? []).includes(member.id)) {
      this.options.onNotice?.(t("This teammate is currently executing a task and cannot be deleted until it finishes."));
      return;
    }
    const confirmed = await showConfirm(
      t("Delete teammate “{name}”? Their avatar, AGENT.md, and personal memory will be removed. Past work records will keep their name.", { name: member.name }),
      { title: t("Delete teammate"), confirmLabel: t("Delete"), destructive: true },
    );
    if (!confirmed) return;
    try {
      await this.options.command({ type: "teammate", action: "delete", id: member.id });
    } catch (error) {
      this.options.onNotice?.(error instanceof Error ? error.message : String(error));
    }
  }
}
