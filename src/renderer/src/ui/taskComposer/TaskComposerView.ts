import { createLucideIcon } from "../originalIcons.js";
import { reconcileKeyedChildren } from "../reconcileKeyedChildren.js";
import {
  createBrandIcon,
  matchModelBrand,
  type ModelBrandKey,
} from "../modelBrand.js";
import { mergeContextUsage, type ContextUsage } from "../contextUsage.js";
import {
  claimExclusiveMediaPlay,
  registerMediaPlayer,
} from "../../screens/conversation/cards/MediaAttachmentCardView.js";
import { ComposerSendButtonView } from "./ComposerSendButtonView.js";
import {
  ArrowUp,
  Check,
  ChevronDown,
  File as FileIcon,
  FileAudio,
  FileCode,
  FileImage,
  FileVideo,
  Lock,
  Mic,
  Paperclip,
  Pause,
  Play,
  Plus,
  Square,
  X,
  type IconNode,
} from "lucide";
import { VoiceWaveform } from "./VoiceWaveform.js";
import { enabledGraphEntries } from "./enabledGraphEntries.js";
import { createComposerMenuIcon, type ComposerMenuIcon } from "./composerMenuIcons.js";
import {
  EffortSegView,
  effortLevelShort,
  effortLevelsForProvider,
  type ReasoningEffortLevel,
} from "../effortSeg/EffortSegView.js";
import {
  DEFAULT_CUSTOM_GRAPH_COLOR,
  composerAccentColor,
  normalizeHexColor,
} from "./composerAccent.js";
import {
  filterSlashCommands,
  matchSlashCommand,
  type SlashCommand,
} from "./slashCommands.js";
import { isImeComposing } from "../ime.js";
import { localFileMediaUrl } from "../localFileUrl.js";
import { bindScrollFade, syncScrollFade } from "../scrollFade.js";
import { setComposerVoiceMode } from "../../state/composerVoiceModeState.js";
import "./task-composer.css";
import { t } from "../../../../i18n/t.js";

export type ComposerRunMode = "agent" | "ask" | "plan" | "custom";

export const AUTO_V2_COMPOSER_GRAPH = {
  id: "builtin:react_v2",
  name: "Auto V2",
  color: DEFAULT_CUSTOM_GRAPH_COLOR,
} as const;

const isBuiltinComposerGraphId = (id: string): boolean =>
  id.startsWith("builtin:");

export type TaskComposerOptions = {
  placeholder: string;
  ariaLabel: string;
  className?: string;
  header?: HTMLElement;
  rows?: number;
  allowWorkflows?: boolean;
};

export type ComposerGraphSelection = {
  id: string;
  name: string;
  color?: string | undefined;
  kind?: "interactive" | "workflow" | undefined;
};

export const TASK_COMPOSER_MAX_ROWS = 5;

export type ComposerProviderOption = {
  id: string;
  name: string;
  modelId: string;
  baseUrl?: string;
  /** Explicit effort levels (used by ACP CLI agents); empty array hides the Effort control. */
  reasoningLevels?: readonly ReasoningEffortLevel[];
  reasoningDefaultLevel?: ReasoningEffortLevel;
  /** Hide the raw `modelId` subtitle row below the display name (used for ACP CLI models). */
  hideModelSubtitle?: boolean;
};

export type ComposerAttachmentChip = {
  id: string;
  path?: string;
  name: string;
  kind: string;
  sizeBytes?: number;
};

export type ComposerPluginContextItem = {
  id: string;
  pluginDir: string;
  label: string;
  content: string;
};

export type ComposerDemoAnnotationsModel = {
  title: string;
  items: ReadonlyArray<{
    id: string;
    label: string;
    selector: string;
    comment: string;
  }>;
  screenshots: ReadonlyArray<{
    src: string;
    label?: string;
  }>;
};

export type ComposerDemoAnnotationHandlers = {
  onRemove: (id: string) => void;
  onFocus: (id: string) => void;
  onPreviewScreenshots?: (index: number) => void;
};

type ModeMenuItem = {
  mode: ComposerRunMode;
  button: HTMLButtonElement;
  check: HTMLElement;
};

type PermissionMenuItem = {
  full: boolean;
  button: HTMLButtonElement;
};

type CheckboxMenuItem = {
  button: HTMLButtonElement;
  check: HTMLElement;
};

export class TaskComposerView {
  readonly root: HTMLElement;
  readonly textarea: HTMLTextAreaElement;
  readonly plusButton: HTMLButtonElement;
  readonly plusMenu: HTMLElement;
  readonly reasoningSeg: EffortSegView;
  readonly imagesButton: HTMLButtonElement;
  readonly attachmentsButton: HTMLButtonElement;
  readonly providerButton: HTMLButtonElement;
  readonly providerMenu: HTMLElement;
  readonly sendWrap: HTMLElement;
  readonly sendButton: HTMLButtonElement;
  private readonly pluginContextStrip: HTMLElement;
  private onRemovePluginContext: ((id: string) => void) | null = null;
  private readonly attachmentsStrip: HTMLElement;
  private readonly demoAnnotationsCard: HTMLElement;
  private readonly demoAnnotationsThumbs: HTMLElement;
  private readonly demoAnnotationsList: HTMLElement;
  private readonly disposeDemoAnnotationsFade: () => void;
  private demoAnnotationHandlers: ComposerDemoAnnotationHandlers | null = null;
  private lastDemoAnnotationCount = 0;
  private readonly collapseWrap: HTMLElement;
  private readonly collapseInner: HTMLElement;
  private readonly voiceStrip: HTMLElement;
  private readonly voiceStatus: HTMLElement;
  private readonly voiceWaveform: VoiceWaveform;
  private readonly sendControl: ComposerSendButtonView;
  private readonly providerLabel: HTMLElement;
  private readonly providerEffortChip: HTMLElement;
  private readonly providerMenuList: HTMLElement;
  private readonly providerLockedHint: HTMLElement;
  private readonly reasoningRow: HTMLElement;
  private readonly plusWrap: HTMLElement;
  private readonly providerWrap: HTMLElement;
  private readonly modeItems: ModeMenuItem[];
  private readonly autoV2Button: HTMLButtonElement;
  private readonly customGraphsWrap: HTMLElement;
  private readonly customGraphsButton: HTMLButtonElement;
  private readonly customGraphsCheck: HTMLElement;
  private readonly customGraphsSubmenu: HTMLElement;
  private readonly workflowsWrap: HTMLElement;
  private readonly workflowsButton: HTMLButtonElement;
  private readonly workflowsCheck: HTMLElement;
  private readonly workflowsSubmenu: HTMLElement;
  private allowWorkflows: boolean;
  private readonly workflowBanner: HTMLElement;
  private readonly workflowBannerName: HTMLElement;
  private customGraphId: string | null = null;
  private customGraphName: string | null = null;
  private customGraphColor: string | null = null;
  private customGraphKind: "interactive" | "workflow" = "interactive";
  private inputDisabled = false;
  private customSubmenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private workflowSubmenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private onCustomGraphSelect:
    | ((graph: ComposerGraphSelection) => void)
    | null = null;
  private readonly slashMenu: HTMLElement;
  private slashMenuOpen = false;
  private slashMenuCommands: SlashCommand[] = [];
  private slashCommandScope: Set<string> | null = null;
  private slashMenuItems: HTMLButtonElement[] = [];
  private slashMenuSelected = -1;
  private slashMenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private onSlashCommand: ((command: SlashCommand) => boolean) | null = null;
  private readonly infiniteRow: HTMLElement;
  private readonly infiniteSwitchButton: HTMLButtonElement;
  private readonly permissionItems: PermissionMenuItem[];
  private readonly autoSkillSummarizeItem: CheckboxMenuItem;
  private readonly healthDot: HTMLSpanElement;
  private readonly providerBrandSlot: HTMLSpanElement;
  private readonly sendIcon = createLucideIcon(ArrowUp, { size: 16 });
  private readonly runWorkflowIcon = createLucideIcon(Play, { size: 14 });
  private readonly stopIcon = createLucideIcon(Square, { size: 12 });
  private readonly micIcon = createLucideIcon(Mic, { size: 16 });
  private stopMode = false;
  private voiceMode = false;
  private voiceRecording = false;
  private turnRunning = false;
  private steerSendLabel = false;
  private providers: ComposerProviderOption[] = [];
  private activeProviderId = "";
  private runMode: ComposerRunMode = "agent";
  private infiniteEnabled = false;
  private reasoningEffort: ReasoningEffortLevel = "low";
  private fullPermissions = false;
  private autoSkillSummarize = false;
  private onProviderSelect: ((providerId: string) => void) | null = null;
  private onRunModeSelect: ((mode: ComposerRunMode) => void) | null = null;
  private onInfiniteSelect: ((enabled: boolean) => void) | null = null;
  private onReasoningEffortSelect:
    | ((level: ReasoningEffortLevel) => void)
    | null = null;
  private onPermissionsSelect: ((fullPermissions: boolean) => void) | null =
    null;
  private onAutoSkillSummarizeSelect: ((enabled: boolean) => void) | null =
    null;
  private onRemoveAttachment: ((id: string) => void) | null = null;
  private providerMenuOpen = false;
  private plusMenuOpen = false;
  private plusMenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private providerMenuCloseTimer: ReturnType<typeof setTimeout> | null = null;
  private healthOk = false;
  private renderedProviderBrand: ModelBrandKey | null = null;
  private displayedContextUsage: ContextUsage = {
    usedTokens: 0,
    limitTokens: 128_000,
  };
  private readonly minRows: number;
  private resizeObserver: ResizeObserver | null = null;
  private initialResizeRafId: number | null = null;
  private lastComposerWidth = -1;
  private readonly documentClickHandler = (event: MouseEvent): void => {
    const target = event.target as Node;
    if (this.providerMenuOpen && !this.providerWrap.contains(target)) {
      this.setProviderMenuOpen(false);
    }
    if (this.plusMenuOpen && !this.plusWrap.contains(target)) {
      this.setPlusMenuOpen(false);
    }
  };

  constructor(options: TaskComposerOptions) {
    this.allowWorkflows = options.allowWorkflows === true;
    this.root = document.createElement("div");
    this.root.className = ["task-composer", options.className]
      .filter(Boolean)
      .join(" ");

    this.pluginContextStrip = document.createElement("div");
    this.pluginContextStrip.className = "composer-plugin-context";
    this.pluginContextStrip.hidden = true;

    this.attachmentsStrip = document.createElement("div");
    this.attachmentsStrip.className = "composer-attachments";
    this.attachmentsStrip.hidden = true;
    this.attachmentsStrip.setAttribute("aria-label", t("Attachments"));

    this.demoAnnotationsCard = document.createElement("div");
    this.demoAnnotationsCard.className = "composer-demo-ref";
    this.demoAnnotationsCard.hidden = true;
    this.demoAnnotationsCard.setAttribute("aria-label", "Demo annotations");

    this.demoAnnotationsThumbs = document.createElement("div");
    this.demoAnnotationsThumbs.className = "composer-demo-ref-thumbs";
    this.demoAnnotationsList = document.createElement("div");
    this.demoAnnotationsList.className = "composer-demo-ref-list";
    this.demoAnnotationsCard.append(
      this.demoAnnotationsThumbs,
      this.demoAnnotationsList,
    );
    this.disposeDemoAnnotationsFade = bindScrollFade(this.demoAnnotationsList);

    this.textarea = document.createElement("textarea");
    this.textarea.className = "task-composer-input";
    this.minRows = Math.max(1, Math.min(options.rows ?? 1, TASK_COMPOSER_MAX_ROWS));
    this.textarea.rows = this.minRows;
    this.textarea.placeholder = options.placeholder;
    this.textarea.setAttribute("aria-label", options.ariaLabel);

    const toolbar = document.createElement("div");
    toolbar.className = "task-composer-toolbar";

    const left = document.createElement("div");
    left.className = "task-composer-left";

    this.plusWrap = document.createElement("div");
    this.plusWrap.className = "composer-plus-wrap";

    this.plusButton = document.createElement("button");
    this.plusButton.type = "button";
    this.plusButton.className = "composer-round-btn composer-plus-btn";
    this.plusButton.setAttribute("aria-label", t("More actions"));
    this.plusButton.setAttribute("aria-haspopup", "menu");
    this.plusButton.setAttribute("aria-expanded", "false");
    this.plusButton.append(createLucideIcon(Plus, { size: 16 }));

    this.plusMenu = document.createElement("div");
    this.plusMenu.className = "composer-plus-menu";
    this.plusMenu.setAttribute("role", "menu");
    this.plusMenu.setAttribute("aria-label", t("Composer actions"));
    this.plusMenu.hidden = true;

    this.modeItems = [
      this.createModeMenuItem(
        "agent",
        t("Auto"),
        t("Auto — ReAct loop with tools"),
        "auto",
      ),
      this.createModeMenuItem(
        "ask",
        t("Ask"),
        t("Ask mode — read-only Q&A, reasoning off"),
        "ask",
      ),
      this.createModeMenuItem(
        "plan",
        t("Plan"),
        t("Plan mode — Plan steps, then execute"),
        "plan",
      ),
    ];

    this.autoV2Button = this.createAutoV2MenuItem();

    const customBuilt = this.createGraphSubmenuItem("interactive");
    this.customGraphsWrap = customBuilt.wrap;
    this.customGraphsButton = customBuilt.button;
    this.customGraphsCheck = customBuilt.check;
    this.customGraphsSubmenu = customBuilt.submenu;
    this.customGraphsWrap.hidden = true;

    const workflowsBuilt = this.createGraphSubmenuItem("workflow");
    this.workflowsWrap = workflowsBuilt.wrap;
    this.workflowsButton = workflowsBuilt.button;
    this.workflowsCheck = workflowsBuilt.check;
    this.workflowsSubmenu = workflowsBuilt.submenu;
    this.workflowsWrap.hidden = !this.allowWorkflows;

    const modeGroup = document.createElement("div");
    modeGroup.className = "composer-plus-menu-group";
    modeGroup.setAttribute("role", "group");
    modeGroup.setAttribute("aria-label", t("Run mode"));
    const [autoItem, ...restModeItems] = this.modeItems;
    modeGroup.append(
      autoItem!.button,
      this.autoV2Button,
      ...restModeItems.map((item) => item.button),
      this.customGraphsWrap,
      this.workflowsWrap,
    );

    const separator = document.createElement("div");
    separator.className = "composer-plus-menu-separator";
    separator.setAttribute("role", "separator");

    this.imagesButton = this.createPlusAttachMenuItem(
      t("Image"),
      t("Attach images by path"),
      "image",
    );
    this.attachmentsButton = this.createPlusAttachMenuItem(
      t("Attachments"),
      t("Attach files by path"),
      "attachments",
    );

    const separatorPermissions = document.createElement("div");
    separatorPermissions.className = "composer-plus-menu-separator";
    separatorPermissions.setAttribute("role", "separator");

    this.permissionItems = [
      this.createPermissionMenuItem(
        false,
        t("Safe mode"),
        t("Safe mode — level-1 tools require Bypass permissions"),
        "safe",
      ),
      this.createPermissionMenuItem(
        true,
        t("Bypass permissions"),
        t("Bypass permissions — level-1 tools allowed for this process"),
        "bypass",
      ),
    ];
    const permissionsGroup = document.createElement("div");
    permissionsGroup.className = "composer-plus-menu-group";
    permissionsGroup.setAttribute("role", "group");
    permissionsGroup.setAttribute("aria-label", t("Permissions"));
    for (const item of this.permissionItems) {
      permissionsGroup.append(item.button);
    }

    const separatorSkill = document.createElement("div");
    separatorSkill.className = "composer-plus-menu-separator";
    separatorSkill.setAttribute("role", "separator");

    this.autoSkillSummarizeItem = this.createCheckboxMenuItem(
      t("Self-learning"),
      t("After eligible turns, distill a reusable skill if worth keeping (requires Bypass permissions)"),
      "selfLearning",
      () => {
        this.onAutoSkillSummarizeSelect?.(!this.autoSkillSummarize);
      },
    );

    this.plusMenu.append(
      modeGroup,
      separator,
      this.imagesButton,
      this.attachmentsButton,
      separatorPermissions,
      permissionsGroup,
      separatorSkill,
      this.autoSkillSummarizeItem.button,
    );
    this.plusWrap.append(this.plusButton, this.plusMenu);

    left.append(this.plusWrap);

    const right = document.createElement("div");
    right.className = "task-composer-right";

    this.providerWrap = document.createElement("div");
    this.providerWrap.className = "composer-provider-wrap";

    this.providerButton = document.createElement("button");
    this.providerButton.type = "button";
    this.providerButton.className = "composer-provider-btn is-down";
    this.providerButton.setAttribute("aria-haspopup", "listbox");
    this.providerButton.setAttribute("aria-expanded", "false");
    this.providerButton.setAttribute("aria-label", t("Select LLM provider"));
    this.healthDot = document.createElement("span");
    this.healthDot.className = "composer-provider-health";
    this.healthDot.setAttribute("aria-hidden", "true");
    this.providerBrandSlot = document.createElement("span");
    this.providerBrandSlot.className = "composer-provider-brand";
    this.providerBrandSlot.setAttribute("aria-hidden", "true");
    this.providerBrandSlot.hidden = true;
    this.providerLabel = document.createElement("span");
    this.providerLabel.className = "composer-provider-label";
    this.providerLabel.textContent = t("Default");
    this.providerEffortChip = document.createElement("span");
    this.providerEffortChip.className = "composer-provider-effort-chip";
    this.providerEffortChip.setAttribute("aria-hidden", "true");
    this.providerEffortChip.hidden = true;
    this.providerButton.append(
      this.healthDot,
      this.providerBrandSlot,
      this.providerLabel,
      this.providerEffortChip,
      createLucideIcon(ChevronDown, { size: 14 }),
    );

    this.providerMenu = document.createElement("div");
    this.providerMenu.className = "composer-provider-menu";
    this.providerMenu.hidden = true;

    this.reasoningRow = document.createElement("div");
    this.reasoningRow.className = "composer-reasoning-effort-row";
    const reasoningIcon = document.createElement("span");
    reasoningIcon.className = "composer-row-icon";
    reasoningIcon.setAttribute("aria-hidden", "true");
    reasoningIcon.append(createComposerMenuIcon("effort", 14));
    const reasoningLabel = document.createElement("span");
    reasoningLabel.className = "composer-reasoning-effort-label";
    reasoningLabel.textContent = t("Effort");
    const reasoningHead = document.createElement("span");
    reasoningHead.className = "composer-row-head";
    reasoningHead.append(reasoningIcon, reasoningLabel);
    this.reasoningSeg = new EffortSegView({
      onSelect: (level) => {
        this.onReasoningEffortSelect?.(level);
      },
      ariaLabel: t("Effort"),
    });
    this.reasoningRow.append(reasoningHead, this.reasoningSeg.root);

    this.infiniteRow = document.createElement("div");
    this.infiniteRow.className = "composer-infinite-row";
    const infiniteIcon = document.createElement("span");
    infiniteIcon.className = "composer-row-icon";
    infiniteIcon.setAttribute("aria-hidden", "true");
    infiniteIcon.append(createComposerMenuIcon("infinite", 14));
    const infiniteLabel = document.createElement("span");
    infiniteLabel.className = "composer-infinite-label";
    infiniteLabel.textContent = t("Infinite");
    const infiniteHead = document.createElement("span");
    infiniteHead.className = "composer-row-head";
    infiniteHead.append(infiniteIcon, infiniteLabel);
    this.infiniteSwitchButton = document.createElement("button");
    this.infiniteSwitchButton.type = "button";
    this.infiniteSwitchButton.className = "composer-switch";
    this.infiniteSwitchButton.setAttribute("role", "switch");
    this.infiniteSwitchButton.setAttribute("aria-checked", "false");
    this.infiniteSwitchButton.setAttribute("aria-label", t("Infinite"));
    this.infiniteSwitchButton.title =
      t("Infinite — no round or token limits in any mode (⌘⇧M toggles Infinite + Effort MAX)");
    const infiniteThumb = document.createElement("span");
    infiniteThumb.className = "composer-switch-thumb";
    infiniteThumb.setAttribute("aria-hidden", "true");
    this.infiniteSwitchButton.append(infiniteThumb);
    this.infiniteRow.append(infiniteHead, this.infiniteSwitchButton);
    this.infiniteRow.addEventListener("click", (event) => {
      event.stopPropagation();
      if (
        event.target === this.infiniteSwitchButton ||
        this.infiniteSwitchButton.contains(event.target as Node)
      ) {
        return;
      }
      this.infiniteSwitchButton.click();
    });
    this.infiniteSwitchButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.turnRunning) return;
      this.onInfiniteSelect?.(!this.infiniteEnabled);
    });

    this.providerMenuList = document.createElement("div");
    this.providerMenuList.className = "composer-provider-menu-list";
    this.providerMenuList.setAttribute("role", "listbox");
    this.providerMenuList.setAttribute("aria-label", t("LLM providers"));

    this.providerLockedHint = document.createElement("div");
    this.providerLockedHint.className = "composer-provider-locked-hint";
    this.providerLockedHint.setAttribute("role", "status");
    this.providerLockedHint.hidden = true;
    const lockedIcon = document.createElement("span");
    lockedIcon.className = "composer-row-icon";
    lockedIcon.setAttribute("aria-hidden", "true");
    lockedIcon.append(createLucideIcon(Lock, { size: 12 }));
    const lockedText = document.createElement("span");
    lockedText.textContent = t("Read-only while running");
    this.providerLockedHint.append(lockedIcon, lockedText);

    this.providerMenu.append(
      this.providerLockedHint,
      this.reasoningRow,
      this.infiniteRow,
      this.providerMenuList,
    );
    this.providerWrap.append(this.providerButton, this.providerMenu);

    this.sendControl = new ComposerSendButtonView();
    this.sendWrap = this.sendControl.root;
    this.sendButton = this.sendControl.button;
    this.sendButton.append(this.sendIcon);
    right.append(this.providerWrap, this.sendWrap);
    this.voiceStrip = document.createElement("div");
    this.voiceStrip.className = "composer-voice-strip";
    this.voiceWaveform = new VoiceWaveform(this.voiceStrip);
    this.voiceStatus = document.createElement("span");
    this.voiceStatus.className = "composer-voice-status";
    this.voiceStatus.hidden = true;
    this.voiceStrip.append(this.voiceStatus);

    this.workflowBanner = document.createElement("div");
    this.workflowBanner.className = "composer-workflow-banner";
    this.workflowBanner.hidden = true;
    const wfIcon = document.createElement("span");
    wfIcon.className = "composer-workflow-banner-icon";
    wfIcon.setAttribute("aria-hidden", "true");
    wfIcon.append(createComposerMenuIcon("workflow", 16));
    const wfCopy = document.createElement("span");
    wfCopy.className = "composer-workflow-banner-copy";
    this.workflowBannerName = document.createElement("span");
    this.workflowBannerName.className = "composer-workflow-banner-name";
    const wfHint = document.createElement("span");
    wfHint.className = "composer-workflow-banner-hint";
    wfHint.textContent = t("Workflow · prompts built in");
    wfCopy.append(this.workflowBannerName, wfHint);
    const wfClear = document.createElement("button");
    wfClear.type = "button";
    wfClear.className = "composer-workflow-banner-clear";
    wfClear.setAttribute("aria-label", t("Switch back to Auto"));
    wfClear.title = t("Switch back to Auto");
    wfClear.append(createLucideIcon(X, { size: 13 }));
    wfClear.addEventListener("click", () => {
      this.setComposerRunMode("agent");
      this.onRunModeSelect?.("agent");
    });
    this.workflowBanner.append(wfIcon, wfCopy, wfClear);

    this.collapseInner = document.createElement("div");
    this.collapseInner.className = "composer-collapse-inner";
    this.collapseInner.append(
      this.demoAnnotationsCard,
      this.pluginContextStrip,
      this.attachmentsStrip,
      this.workflowBanner,
      this.textarea,
    );
    this.collapseWrap = document.createElement("div");
    this.collapseWrap.className = "composer-collapse";
    this.collapseWrap.append(this.collapseInner);

    this.slashMenu = document.createElement("div");
    this.slashMenu.className = "composer-slash-menu";
    this.slashMenu.setAttribute("role", "listbox");
    this.slashMenu.setAttribute("aria-label", t("Slash commands"));
    this.slashMenu.hidden = true;

    toolbar.append(left, this.voiceStrip, right);
    if (options.header) {
      const body = document.createElement("div");
      body.className = "task-composer-body";
      body.append(this.collapseWrap, toolbar);
      this.root.classList.add("has-header");
      this.root.append(options.header, body, this.slashMenu);
    } else {
      this.root.append(this.collapseWrap, toolbar, this.slashMenu);
    }

    this.textarea.addEventListener("input", () => {
      this.syncTextareaHeight();
      this.refreshSlashMenu();
    });
    this.resizeObserver = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (Math.abs(width - this.lastComposerWidth) < 0.5) return;
      this.lastComposerWidth = width;
      this.syncTextareaHeight();
    });
    this.resizeObserver.observe(this.root);
    this.initialResizeRafId = requestAnimationFrame(() => {
      this.initialResizeRafId = null;
      this.syncTextareaHeight();
    });

    this.plusButton.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setPlusMenuOpen(!this.plusMenuOpen);
    });

    this.providerButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.providerButton.disabled) return;
      this.setProviderMenuOpen(!this.providerMenuOpen);
    });

    document.addEventListener("click", this.documentClickHandler);

    this.textarea.addEventListener("blur", () => {
      this.setSlashMenuOpen(false);
    });

    this.textarea.addEventListener("keydown", (event) => {
      if (this.slashMenuOpen && this.handleSlashMenuKeydown(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !isImeComposing(event) &&
        this.trySubmitSlashCommand()
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    });

    this.sendButton.addEventListener("click", (event) => {
      if (this.trySubmitSlashCommand()) {
        event.stopImmediatePropagation();
      }
    });

    this.setComposerRunMode("agent");
    this.setPermissionsEnabled(false);
    this.setAutoSkillSummarizeEnabled(false);
  }

  private createPlusAttachMenuItem(
    labelText: string,
    title: string,
    icon: ComposerMenuIcon,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "composer-plus-menu-item";
    button.setAttribute("role", "menuitem");
    button.title = title;
    button.setAttribute("aria-label", labelText);
    const leading = document.createElement("span");
    leading.className = "composer-plus-menu-item-leading";
    leading.append(createComposerMenuIcon(icon));
    const label = document.createElement("span");
    label.className = "composer-plus-menu-item-label";
    label.textContent = labelText;
    button.append(leading, label);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setPlusMenuOpen(false);
    });
    return button;
  }

  private createCheckboxMenuItem(
    label: string,
    tip: string,
    icon: ComposerMenuIcon,
    onToggle: () => void,
  ): CheckboxMenuItem {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "composer-plus-menu-item composer-plus-checkbox-item";
    button.setAttribute("role", "menuitemcheckbox");
    button.setAttribute("aria-checked", "false");
    button.title = tip;
    button.setAttribute("aria-label", label);

    const leading = document.createElement("span");
    leading.className = "composer-plus-menu-item-leading";
    leading.append(createComposerMenuIcon(icon));

    const text = document.createElement("span");
    text.className = "composer-plus-menu-item-label";
    text.textContent = label;

    const check = document.createElement("span");
    check.className = "composer-plus-menu-item-check";
    check.setAttribute("aria-hidden", "true");
    check.append(createLucideIcon(Check, { size: 14 }));

    button.append(leading, text, check);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setPlusMenuOpen(false);
      onToggle();
    });
    return { button, check };
  }

  private createPermissionMenuItem(
    full: boolean,
    label: string,
    tip: string,
    icon: ComposerMenuIcon,
  ): PermissionMenuItem {
    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "composer-plus-menu-item composer-plus-permission-item" +
      (full ? " is-full-option" : " is-safe-option");
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", "false");
    button.title = tip;
    button.setAttribute("aria-label", label);

    const leading = document.createElement("span");
    leading.className = "composer-plus-menu-item-leading";
    leading.append(createComposerMenuIcon(icon));

    const text = document.createElement("span");
    text.className = "composer-plus-menu-item-label";
    text.textContent = label;

    const check = document.createElement("span");
    check.className = "composer-plus-menu-item-check";
    check.setAttribute("aria-hidden", "true");
    check.append(createLucideIcon(Check, { size: 14 }));

    button.append(leading, text, check);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setPlusMenuOpen(false);
      if (full !== this.fullPermissions) {
        this.onPermissionsSelect?.(full);
      }
    });
    return { full, button };
  }

  private createModeMenuItem(
    mode: ComposerRunMode,
    label: string,
    tip: string,
    icon: ComposerMenuIcon,
  ): ModeMenuItem {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "composer-plus-menu-item composer-plus-mode-item";
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", "false");
    button.dataset.mode = mode;
    button.title = tip;
    button.setAttribute("aria-label", label);

    const leading = document.createElement("span");
    leading.className = "composer-plus-menu-item-leading";
    leading.append(createComposerMenuIcon(icon));

    const text = document.createElement("span");
    text.className = "composer-plus-menu-item-label";
    text.textContent = label;

    const check = document.createElement("span");
    check.className = "composer-plus-menu-item-check";
    check.setAttribute("aria-hidden", "true");
    check.append(createLucideIcon(Check, { size: 14 }));

    button.append(leading, text, check);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setPlusMenuOpen(false);
      if (mode !== this.runMode) {
        this.onRunModeSelect?.(mode);
      }
    });
    return { mode, button, check };
  }

  private createAutoV2MenuItem(): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "composer-plus-menu-item composer-plus-mode-item composer-plus-autov2-item";
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", "false");
    button.title =
      t("Auto V2 — previews substantial UI changes for your approval before implementation; other tasks run directly");
    button.setAttribute("aria-label", t("Auto V2"));

    const leading = document.createElement("span");
    leading.className = "composer-plus-menu-item-leading";
    leading.append(createComposerMenuIcon("autoV2"));

    const text = document.createElement("span");
    text.className = "composer-plus-menu-item-label";
    text.textContent = t("Auto V2");

    const check = document.createElement("span");
    check.className = "composer-plus-menu-item-check";
    check.setAttribute("aria-hidden", "true");
    check.append(createLucideIcon(Check, { size: 14 }));

    button.append(leading, text, check);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      this.setPlusMenuOpen(false);
      const selected =
        this.runMode === "custom" &&
        this.customGraphId === AUTO_V2_COMPOSER_GRAPH.id;
      if (!selected) {
        this.onCustomGraphSelect?.({ ...AUTO_V2_COMPOSER_GRAPH });
      }
    });
    return button;
  }

  private createGraphSubmenuItem(kind: "interactive" | "workflow"): {
    wrap: HTMLElement;
    button: HTMLButtonElement;
    check: HTMLElement;
    submenu: HTMLElement;
  } {
    const isWorkflow = kind === "workflow";
    const labelText = isWorkflow ? t("Workflows") : t("Custom graphs");
    const titleText = isWorkflow
      ? t("Workflows — run an automated FSM graph without typing a prompt")
      : t("Custom graphs — run a saved FSM graph");
    const iconName = isWorkflow ? "workflow" : "customGraphs";

    const wrap = document.createElement("div");
    wrap.className = "composer-plus-custom-wrap";

    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "composer-plus-menu-item composer-plus-mode-item composer-plus-custom-trigger";
    button.setAttribute("role", "menuitemradio");
    button.setAttribute("aria-checked", "false");
    button.setAttribute("aria-haspopup", "menu");
    button.title = titleText;
    button.setAttribute("aria-label", labelText);

    const leading = document.createElement("span");
    leading.className = "composer-plus-menu-item-leading";
    leading.append(createComposerMenuIcon(iconName));

    const text = document.createElement("span");
    text.className = "composer-plus-menu-item-label";
    text.textContent = labelText;

    const check = document.createElement("span");
    check.className = "composer-plus-menu-item-check";
    check.setAttribute("aria-hidden", "true");
    check.append(createLucideIcon(Check, { size: 14 }));

    const chevron = document.createElement("span");
    chevron.className = "composer-plus-custom-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.append(createLucideIcon(ChevronDown, { size: 14 }));

    button.append(leading, text, check, chevron);

    const submenu = document.createElement("div");
    submenu.className = "composer-plus-custom-submenu";
    submenu.setAttribute("role", "menu");
    submenu.setAttribute("aria-label", labelText);
    submenu.hidden = true;

    const clearTimer = () => {
      const current = isWorkflow
        ? this.workflowSubmenuCloseTimer
        : this.customSubmenuCloseTimer;
      if (current !== null) clearTimeout(current);
      if (isWorkflow) this.workflowSubmenuCloseTimer = null;
      else this.customSubmenuCloseTimer = null;
    };

    wrap.append(button, submenu);
    const openSub = () => {
      clearTimer();
      const other = isWorkflow ? this.customGraphsSubmenu : this.workflowsSubmenu;
      other.hidden = true;
      submenu.hidden = false;
      void this.refreshGraphSubmenu(kind);
    };
    const closeSub = () => {
      clearTimer();
      const timer = setTimeout(() => {
        if (isWorkflow) this.workflowSubmenuCloseTimer = null;
        else this.customSubmenuCloseTimer = null;
        submenu.hidden = true;
      }, 180);
      if (isWorkflow) this.workflowSubmenuCloseTimer = timer;
      else this.customSubmenuCloseTimer = timer;
    };
    wrap.addEventListener("mouseenter", openSub);
    wrap.addEventListener("mouseleave", closeSub);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      if (submenu.hidden) openSub();
      else {
        clearTimer();
        submenu.hidden = true;
      }
    });

    return { wrap, button, check, submenu };
  }

  private graphSubmenuEpoch = { interactive: 0, workflow: 0 };

  private async refreshGraphSubmenu(kind: "interactive" | "workflow"): Promise<void> {
    const isWorkflow = kind === "workflow";
    const epoch = ++this.graphSubmenuEpoch[kind];
    const submenu = isWorkflow ? this.workflowsSubmenu : this.customGraphsSubmenu;
    const wrap = isWorkflow ? this.workflowsWrap : this.customGraphsWrap;
    const emptyText = t("No workflows");
    const iconName = isWorkflow ? "workflow" : "customGraphs";
    const bridge = window.jellybot;
    let entries: Array<{ id: string; name: string; color?: string; kind?: "interactive" | "workflow" }> = [];
    if (bridge?.listFsmGraphs) {
      try {
        entries = enabledGraphEntries(
          await (bridge.listComposerGraphs ?? bridge.listFsmGraphs)(),
        ).filter((entry) => {
          if (isBuiltinComposerGraphId(entry.id)) return false;
          const entryKind = entry.kind === "workflow" ? "workflow" : "interactive";
          return entryKind === kind;
        });
      } catch {
        entries = [];
      }
    }
    if (epoch !== this.graphSubmenuEpoch[kind]) return;
    if (!isWorkflow && entries.length === 0) {
      reconcileKeyedChildren(submenu, [], {
        key: () => "",
        create: () => document.createElement("div"),
      });
      submenu.hidden = true;
      wrap.hidden = true;
      return;
    }
    wrap.hidden = isWorkflow ? !this.allowWorkflows : false;
    reconcileKeyedChildren(submenu, entries, {
      key: (entry) => entry.id,
      signature: (entry) =>
        `${entry.name}|${entry.color ?? ""}|${this.runMode === "custom" && this.customGraphId === entry.id ? 1 : 0}`,
      create: (entry) => {
        const color = normalizeHexColor(entry.color) ?? DEFAULT_CUSTOM_GRAPH_COLOR;
        const row = document.createElement("button");
        row.type = "button";
        row.className = "composer-plus-menu-item composer-plus-mode-item composer-plus-custom-item";
        row.setAttribute("role", "menuitemradio");
        const leading = document.createElement("span");
        leading.className = "composer-plus-menu-item-leading";
        leading.append(createComposerMenuIcon(iconName));
        const label = document.createElement("span");
        label.className = "composer-plus-menu-item-label";
        const rowCheck = document.createElement("span");
        rowCheck.className = "composer-plus-menu-item-check";
        rowCheck.setAttribute("aria-hidden", "true");
        rowCheck.append(createLucideIcon(Check, { size: 14 }));
        row.append(leading, label, rowCheck);
        row.addEventListener("click", (event) => {
          event.stopPropagation();
          this.setPlusMenuOpen(false);
          this.onCustomGraphSelect?.({ id: entry.id, name: entry.name, color, kind });
        });
        const selected = this.runMode === "custom" && this.customGraphId === entry.id;
        row.classList.toggle("is-selected", selected);
        row.setAttribute("aria-checked", selected ? "true" : "false");
        row.title = entry.name;
        label.textContent = entry.name;
        return row;
      },
      update: (row, entry) => {
        const selected = this.runMode === "custom" && this.customGraphId === entry.id;
        row.classList.toggle("is-selected", selected);
        row.setAttribute("aria-checked", selected ? "true" : "false");
        row.title = entry.name;
        const label = row.querySelector<HTMLElement>(".composer-plus-menu-item-label");
        if (label && label.textContent !== entry.name) label.textContent = entry.name;
      },
      empty: {
        key: emptyText,
        create: () => {
          const empty = document.createElement("div");
          empty.className = "composer-plus-custom-empty";
          empty.textContent = emptyText;
          return empty;
        },
      },
    });
  }

  setOnRemoveAttachment(handler: ((id: string) => void) | null): void {
    this.onRemoveAttachment = handler;
  }

  setOnRemovePluginContext(handler: ((id: string) => void) | null): void {
    this.onRemovePluginContext = handler;
  }

  setPluginContextItems(items: readonly ComposerPluginContextItem[]): void {
    this.pluginContextStrip.hidden = items.length === 0;
    reconcileKeyedChildren(this.pluginContextStrip, items, {
      key: (item) => item.id,
      signature: (item) => `${item.label}|${item.content}`,
      create: (item) => {
        const pill = document.createElement("span");
        pill.className = "composer-plugin-context-pill";
        pill.title = item.content;
        const label = document.createElement("span");
        label.className = "composer-plugin-context-label";
        label.textContent = item.label;
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "composer-plugin-context-remove";
        removeBtn.setAttribute("aria-label", t("Remove context"));
        removeBtn.append(createLucideIcon(X, { size: 11 }));
        removeBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          this.onRemovePluginContext?.(item.id);
        });
        pill.append(label, removeBtn);
        return pill;
      },
      update: (pill, item) => {
        pill.title = item.content;
        const label = pill.querySelector<HTMLElement>(".composer-plugin-context-label");
        if (label && label.textContent !== item.label) label.textContent = item.label;
      },
    });
  }

  setDemoAnnotationHandlers(
    handlers: ComposerDemoAnnotationHandlers | null,
  ): void {
    this.demoAnnotationHandlers = handlers;
  }

  setDemoAnnotations(model: ComposerDemoAnnotationsModel | null): void {
    const items = model?.items ?? [];
    if (!model || items.length === 0) {
      this.demoAnnotationsCard.hidden = true;
      this.renderDemoAnnotationThumbs([]);
      this.renderDemoAnnotationList([]);
      this.demoAnnotationsList.classList.remove("is-fade-top", "is-fade-bottom");
      this.lastDemoAnnotationCount = 0;
      return;
    }

    const grew = items.length > this.lastDemoAnnotationCount;
    this.lastDemoAnnotationCount = items.length;
    this.demoAnnotationsCard.hidden = false;

    this.renderDemoAnnotationThumbs(model.screenshots);
    this.renderDemoAnnotationList(items);

    if (grew) {
      this.demoAnnotationsList.scrollTop = this.demoAnnotationsList.scrollHeight;
    }
    syncScrollFade(this.demoAnnotationsList);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => syncScrollFade(this.demoAnnotationsList));
    }
  }

  private renderDemoAnnotationThumbs(
    screenshots: ComposerDemoAnnotationsModel["screenshots"],
  ): void {
    const firstShot = screenshots[0];
    const items = firstShot && firstShot.src ? [{ src: firstShot.src, total: screenshots.length }] : [];
    this.demoAnnotationsThumbs.hidden = items.length === 0;
    reconcileKeyedChildren(this.demoAnnotationsThumbs, items, {
      key: () => "primary-shot",
      signature: (shot) => `${shot.src}|${shot.total}`,
      create: (shot) => {
        const thumbBtn = document.createElement("button");
        thumbBtn.type = "button";
        thumbBtn.className = "composer-demo-ref-thumb-btn";
        thumbBtn.setAttribute("aria-label", "Preview annotated screenshot");
        const img = document.createElement("img");
        img.src = shot.src;
        img.alt = "Annotated preview";
        img.decoding = "async";
        thumbBtn.append(img);
        const countBadge = document.createElement("span");
        countBadge.className = "composer-demo-ref-thumb-badge";
        countBadge.hidden = shot.total <= 1;
        countBadge.textContent = String(shot.total);
        thumbBtn.append(countBadge);
        thumbBtn.addEventListener("click", () => {
          this.demoAnnotationHandlers?.onPreviewScreenshots?.(0);
        });
        return thumbBtn;
      },
      update: (thumbBtn, shot) => {
        const img = thumbBtn.querySelector<HTMLImageElement>("img");
        if (img && img.src !== shot.src) img.src = shot.src;
        const badge = thumbBtn.querySelector<HTMLElement>(".composer-demo-ref-thumb-badge");
        if (badge) {
          badge.hidden = shot.total <= 1;
          badge.textContent = String(shot.total);
        }
      },
    });
  }

  private renderDemoAnnotationList(
    items: ComposerDemoAnnotationsModel["items"],
  ): void {
    reconcileKeyedChildren(this.demoAnnotationsList, items, {
      key: (item) => item.id,
      signature: (item, idx) => `${idx}|${item.comment}|${item.label}|${item.selector}`,
      create: (item, idx) => {
        const row = document.createElement("div");
        row.className = "composer-demo-ref-item";

        const num = document.createElement("span");
        num.className = "composer-demo-ref-num";
        num.textContent = String(idx + 1);

        const text = document.createElement("span");
        text.className = `composer-demo-ref-comment${item.comment ? "" : " is-empty"}`;
        text.textContent = item.comment || item.label;
        text.title = item.comment ? `${item.label}: ${item.comment}` : item.selector;

        const del = document.createElement("button");
        del.type = "button";
        del.className = "composer-demo-ref-del action-ghost";
        del.setAttribute("aria-label", "Remove annotation");
        del.append(createLucideIcon(X, { size: 12 }));
        del.addEventListener("click", (event) => {
          event.stopPropagation();
          this.demoAnnotationHandlers?.onRemove(item.id);
        });

        row.addEventListener("click", () => {
          this.demoAnnotationHandlers?.onFocus(item.id);
        });

        row.append(num, text, del);
        return row;
      },
      update: (row, item, idx) => {
        const num = row.querySelector<HTMLElement>(".composer-demo-ref-num");
        if (num) num.textContent = String(idx + 1);
        const text = row.querySelector<HTMLElement>(".composer-demo-ref-comment");
        if (text) {
          text.className = `composer-demo-ref-comment${item.comment ? "" : " is-empty"}`;
          text.textContent = item.comment || item.label;
          text.title = item.comment ? `${item.label}: ${item.comment}` : item.selector;
        }
      },
    });
  }

  setOnRunModeSelect(handler: ((mode: ComposerRunMode) => void) | null): void {
    this.onRunModeSelect = handler;
  }

  setOnCustomGraphSelect(
    handler: ((graph: ComposerGraphSelection) => void) | null,
  ): void {
    this.onCustomGraphSelect = handler;
  }

  setWorkflowsAllowed(allowed: boolean): void {
    const next = allowed === true;
    if (this.allowWorkflows === next) return;
    this.allowWorkflows = next;
    this.workflowsWrap.hidden = !next;
    if (!next) {
      this.workflowsSubmenu.hidden = true;
      this.workflowsButton.setAttribute("aria-expanded", "false");
      if (this.workflowSubmenuCloseTimer !== null) {
        clearTimeout(this.workflowSubmenuCloseTimer);
        this.workflowSubmenuCloseTimer = null;
      }
      if (this.runMode === "custom" && this.customGraphKind === "workflow") {
        this.setComposerRunMode("agent");
        return;
      }
      this.syncWorkflowPromptLock();
    }
  }

  isWorkflowSelected(): boolean {
    return (
      this.allowWorkflows &&
      this.runMode === "custom" &&
      this.customGraphKind === "workflow" &&
      Boolean(this.customGraphId)
    );
  }

  setOnSlashCommand(
    handler: ((command: SlashCommand) => boolean) | null,
  ): void {
    this.onSlashCommand = handler;
  }

  setSlashCommandScope(names: readonly string[] | null): void {
    this.slashCommandScope = names ? new Set(names) : null;
    this.refreshSlashMenu();
  }

  trySubmitSlashCommand(): boolean {
    if (!this.onSlashCommand) return false;
    const command = matchSlashCommand(this.textarea.value);
    if (!command) return false;
    if (!this.onSlashCommand(command)) return false;
    this.textarea.value = "";
    this.syncTextareaHeight();
    this.setSlashMenuOpen(false);
    return true;
  }

  private refreshSlashMenu(): void {
    if (this.voiceMode || !this.onSlashCommand) {
      this.setSlashMenuOpen(false);
      return;
    }
    const filtered = filterSlashCommands(this.textarea.value);
    const scope = this.slashCommandScope;
    const matches = scope
      ? filtered.filter((command) => scope.has(command.name))
      : filtered;
    if (matches.length === 0) {
      this.setSlashMenuOpen(false);
      return;
    }
    this.renderSlashMenu(matches);
    this.setSlashMenuOpen(true);
  }

  private renderSlashMenu(matches: SlashCommand[]): void {
    const items: HTMLButtonElement[] = [];
    for (const command of matches) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "composer-slash-item";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      item.title = command.description;
      const name = document.createElement("span");
      name.className = "composer-slash-item-name";
      name.textContent = command.name;
      const desc = document.createElement("span");
      desc.className = "composer-slash-item-desc";
      desc.textContent = command.description;
      item.append(name, desc);
      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        this.applySlashCompletion(command);
      });
      items.push(item);
    }
    this.slashMenu.replaceChildren(...items);
    this.slashMenuItems = items;
    this.slashMenuCommands = matches;
    this.slashMenuSelected = -1;
  }

  private handleSlashMenuKeydown(event: KeyboardEvent): boolean {
    if (isImeComposing(event)) return false;
    switch (event.key) {
      case "ArrowDown":
        this.moveSlashSelection(1);
        return true;
      case "ArrowUp":
        this.moveSlashSelection(-1);
        return true;
      case "Tab": {
        if (event.metaKey || event.ctrlKey || event.altKey) return false;
        this.applySlashSelection();
        return true;
      }
      case "Enter": {
        if (event.shiftKey) return false;
        if (this.slashMenuSelected < 0) return false;
        this.applySlashSelection();
        return true;
      }
      case "Escape":
        this.setSlashMenuOpen(false);
        return true;
      default:
        return false;
    }
  }

  private moveSlashSelection(delta: number): void {
    const count = this.slashMenuItems.length;
    if (count === 0) return;
    const next =
      this.slashMenuSelected < 0
        ? delta > 0
          ? 0
          : count - 1
        : (this.slashMenuSelected + delta + count) % count;
    this.setSlashSelection(next);
  }

  private applySlashSelection(): void {
    const index = this.slashMenuSelected >= 0 ? this.slashMenuSelected : 0;
    const command = this.slashMenuCommands[index];
    if (!command) return;
    this.applySlashCompletion(command);
  }

  private applySlashCompletion(command: SlashCommand): void {
    let next = command.name;
    if (command.acceptsArgs === true) {
      const trimmed = this.textarea.value.trimStart();
      const rest = trimmed.slice(command.name.length);
      next = /^\s/.test(rest) ? command.name + rest : `${command.name} `;
    }
    this.textarea.value = next;
    this.syncTextareaHeight();
    this.textarea.setSelectionRange(next.length, next.length);
    this.refreshSlashMenu();
    this.textarea.focus();
  }

  private setSlashSelection(index: number): void {
    this.slashMenuSelected = index;
    for (const [i, item] of this.slashMenuItems.entries()) {
      const selected = i === index;
      item.classList.toggle("is-selected", selected);
      item.setAttribute("aria-selected", selected ? "true" : "false");
    }
  }

  private setSlashMenuOpen(open: boolean): void {
    if (this.slashMenuOpen === open) return;
    this.slashMenuOpen = open;
    if (open) {
      if (this.slashMenuCloseTimer !== null) {
        clearTimeout(this.slashMenuCloseTimer);
        this.slashMenuCloseTimer = null;
      }
      this.slashMenu.hidden = false;
      void this.slashMenu.offsetWidth;
      this.slashMenu.classList.add("is-open");
    } else {
      this.slashMenu.classList.remove("is-open");
      if (this.slashMenuCloseTimer === null) {
        this.slashMenuCloseTimer = setTimeout(() => {
          this.slashMenuCloseTimer = null;
          this.slashMenu.hidden = true;
        }, 180);
      }
    }
  }

  setOnInfiniteSelect(
    handler: ((enabled: boolean) => void) | null,
  ): void {
    this.onInfiniteSelect = handler;
  }

  setOnPermissionsSelect(
    handler: ((fullPermissions: boolean) => void) | null,
  ): void {
    this.onPermissionsSelect = handler;
  }

  setOnAutoSkillSummarizeSelect(
    handler: ((enabled: boolean) => void) | null,
  ): void {
    this.onAutoSkillSummarizeSelect = handler;
  }

  setFileDragOver(active: boolean): void {
    this.root.classList.toggle("is-file-drag", active);
  }

  setAttachments(items: ComposerAttachmentChip[]): void {
    this.attachmentsStrip.hidden = items.length === 0;

    const imageCount = items.filter((item) => item.kind === "image").length;
    const fileCount = items.length - imageCount;
    this.imagesButton.classList.toggle("is-active", imageCount > 0);
    this.imagesButton.title =
      imageCount > 0 ? t("Image ({imageCount})", { imageCount: imageCount }) : t("Image");
    this.imagesButton.setAttribute(
      "aria-label",
      imageCount > 0 ? t("Image, {imageCount} selected", { imageCount: imageCount }) : t("Image"),
    );
    this.attachmentsButton.classList.toggle("is-active", fileCount > 0);
    this.attachmentsButton.title =
      fileCount > 0 ? t("Attachments ({fileCount})", { fileCount: fileCount }) : t("Attachments");
    this.attachmentsButton.setAttribute(
      "aria-label",
      fileCount > 0 ? t("Attachments, {fileCount} selected", { fileCount: fileCount }) : t("Attachments"),
    );

    reconcileKeyedChildren(this.attachmentsStrip, items, {
      key: (item) => item.id,
      signature: (item) => `${item.kind}|${item.name}|${item.path ?? ""}`,
      create: (item) => {
        const chip = document.createElement("div");
        chip.className = "composer-attachment-chip";
        chip.title = item.name;
        if (item.kind === "image") {
          chip.classList.add("is-image");
        } else if (item.kind === "audio") {
          chip.classList.add("is-audio");
        } else if (item.kind === "video") {
          chip.classList.add("is-video");
        }

        let leading: Element;
        const mediaUrl = item.path ? localFileMediaUrl(item.path) : "";
        if (item.kind === "image" && mediaUrl) {
          chip.classList.add("has-thumb");
          const thumb = document.createElement("img");
          thumb.className = "composer-attachment-chip-thumb";
          thumb.alt = item.name;
          thumb.decoding = "async";
          thumb.src = mediaUrl;
          thumb.addEventListener("error", () => {
            chip.classList.remove("has-thumb");
            const fallback = createLucideIcon(iconForAttachmentKind(item.kind), {
              size: 12,
            });
            fallback.classList.add("composer-attachment-chip-icon");
            thumb.replaceWith(fallback);
          });
          leading = thumb;
        } else if (item.kind === "audio" && mediaUrl) {
          chip.classList.add("has-thumb");
          const audioBtn = document.createElement("button");
          audioBtn.type = "button";
          audioBtn.className = "composer-attachment-chip-audio-play";
          audioBtn.title = t("Preview audio");
          audioBtn.setAttribute("aria-label", t("Preview audio"));
          audioBtn.append(createLucideIcon(Play, { size: 10 }));
          const previewAudio = document.createElement("audio");
          previewAudio.src = mediaUrl;
          previewAudio.preload = "metadata";
          const stopAudio = () => {
            if (!previewAudio.paused) previewAudio.pause();
            chip.classList.remove("is-playing");
            audioBtn.replaceChildren(createLucideIcon(Play, { size: 10 }));
          };
          const handle = { pause: stopAudio };
          const unregister = registerMediaPlayer(handle);
          audioBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            if (!chip.isConnected) {
              unregister();
              return;
            }
            if (previewAudio.paused) {
              claimExclusiveMediaPlay(handle);
              void previewAudio.play().catch(() => {});
              chip.classList.add("is-playing");
              audioBtn.replaceChildren(createLucideIcon(Pause, { size: 10 }));
            } else {
              stopAudio();
            }
          });
          previewAudio.addEventListener("ended", () => {
            previewAudio.currentTime = 0;
            stopAudio();
          });
          leading = audioBtn;
        } else if (item.kind === "video" && mediaUrl) {
          chip.classList.add("has-thumb");
          const thumbWrap = document.createElement("span");
          thumbWrap.className = "composer-attachment-chip-video-thumb";
          const vid = document.createElement("video");
          vid.src = mediaUrl;
          vid.muted = true;
          vid.preload = "metadata";
          vid.playsInline = true;
          const playBadge = document.createElement("span");
          playBadge.className = "composer-attachment-chip-video-play";
          playBadge.setAttribute("aria-hidden", "true");
          playBadge.append(createLucideIcon(Play, { size: 9 }));
          vid.addEventListener("error", () => {
            chip.classList.remove("has-thumb");
            const fallback = createLucideIcon(iconForAttachmentKind(item.kind), {
              size: 12,
            });
            fallback.classList.add("composer-attachment-chip-icon");
            thumbWrap.replaceWith(fallback);
          });
          thumbWrap.append(vid, playBadge);
          leading = thumbWrap;
        } else {
          const icon = createLucideIcon(iconForAttachmentKind(item.kind), {
            size: 12,
          });
          icon.classList.add("composer-attachment-chip-icon");
          leading = icon;
        }

        const label = document.createElement("span");
        label.className = "composer-attachment-chip-name";
        label.textContent = item.name;

        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "composer-attachment-chip-remove";
        remove.setAttribute("aria-label", t("Remove {name}", { name: item.name }));
        remove.append(createLucideIcon(X, { size: 12 }));
        remove.addEventListener("click", (event) => {
          event.stopPropagation();
          this.onRemoveAttachment?.(item.id);
        });

        chip.append(leading, label, remove);
        return chip;
      },
      update: (chip, item) => {
        chip.title = item.name;
        const label = chip.querySelector<HTMLElement>(".composer-attachment-chip-name");
        if (label && label.textContent !== item.name) label.textContent = item.name;
      },
    });
  }

  setPlusMenuOpen(open: boolean): void {
    this.plusMenuOpen = open;
    this.plusButton.setAttribute("aria-expanded", open ? "true" : "false");
    this.plusButton.setAttribute(
      "aria-label",
      open ? t("Close actions") : t("More actions"),
    );
    this.plusButton.classList.toggle("is-open", open);
    this.root.classList.toggle("is-plus-open", open);
    if (open) {
      if (this.plusMenuCloseTimer !== null) {
        clearTimeout(this.plusMenuCloseTimer);
        this.plusMenuCloseTimer = null;
      }
      this.plusMenu.hidden = false;
      void this.plusMenu.offsetWidth;
      this.plusMenu.classList.add("is-open");
      this.setProviderMenuOpen(false);
      if (!this.root.classList.contains("is-acp-composer")) {
        void this.refreshGraphSubmenu("interactive");
        if (this.allowWorkflows) void this.refreshGraphSubmenu("workflow");
      }
    } else {
      if (this.customSubmenuCloseTimer !== null) {
        clearTimeout(this.customSubmenuCloseTimer);
        this.customSubmenuCloseTimer = null;
      }
      if (this.workflowSubmenuCloseTimer !== null) {
        clearTimeout(this.workflowSubmenuCloseTimer);
        this.workflowSubmenuCloseTimer = null;
      }
      this.customGraphsSubmenu.hidden = true;
      this.workflowsSubmenu.hidden = true;
      this.plusMenu.classList.remove("is-open");
      if (this.plusMenuCloseTimer === null) {
        this.plusMenuCloseTimer = setTimeout(() => {
          this.plusMenuCloseTimer = null;
          this.plusMenu.hidden = true;
        }, 180);
      }
    }
  }

  setCompact(): void {
    this.setPlusMenuOpen(false);
    this.setProviderMenuOpen(false);
    this.plusWrap.hidden = true;
    this.providerWrap.hidden = true;
  }

  setActionsExpanded(expanded: boolean): void {
    this.setPlusMenuOpen(expanded);
  }

  setPermissionsEnabled(enabled: boolean): void {
    this.fullPermissions = enabled;
    for (const item of this.permissionItems) {
      const selected = item.full === enabled;
      item.button.classList.toggle("is-selected", selected);
      item.button.setAttribute("aria-checked", selected ? "true" : "false");
    }
  }

  setAutoSkillSummarizeEnabled(enabled: boolean): void {
    this.autoSkillSummarize = enabled;
    this.autoSkillSummarizeItem.button.classList.toggle("is-selected", enabled);
    this.autoSkillSummarizeItem.button.setAttribute(
      "aria-checked",
      enabled ? "true" : "false",
    );
  }

  setComposerRunMode(mode: ComposerRunMode): void {
    this.runMode = mode;
    if (mode !== "custom") {
      this.customGraphId = null;
      this.customGraphName = null;
      this.customGraphColor = null;
      this.customGraphKind = "interactive";
    }
    for (const item of this.modeItems) {
      const selected = item.mode === mode;
      item.button.classList.toggle("is-selected", selected);
      item.button.setAttribute("aria-checked", selected ? "true" : "false");
    }
    const customSelected = mode === "custom";
    const autoV2Selected =
      customSelected && this.customGraphId === AUTO_V2_COMPOSER_GRAPH.id;
    const workflowSelected = this.isWorkflowSelected();
    this.autoV2Button.classList.toggle("is-selected", autoV2Selected);
    this.autoV2Button.setAttribute(
      "aria-checked",
      autoV2Selected ? "true" : "false",
    );
    const triggerSelected = customSelected && !autoV2Selected && !workflowSelected;
    this.customGraphsButton.classList.toggle("is-selected", triggerSelected);
    this.customGraphsButton.setAttribute(
      "aria-checked",
      triggerSelected ? "true" : "false",
    );
    const label =
      triggerSelected && this.customGraphName
        ? `Custom graphs · ${this.customGraphName}`
        : "Custom graphs";
    this.customGraphsButton.setAttribute("aria-label", label);
    const labelEl = this.customGraphsButton.querySelector(
      ".composer-plus-menu-item-label",
    );
    if (labelEl) {
      labelEl.textContent =
        triggerSelected && this.customGraphName
          ? this.customGraphName
          : t("Custom graphs");
    }

    this.workflowsButton.classList.toggle("is-selected", workflowSelected);
    this.workflowsButton.setAttribute(
      "aria-checked",
      workflowSelected ? "true" : "false",
    );
    this.workflowsButton.setAttribute(
      "aria-label",
      workflowSelected && this.customGraphName
        ? `Workflows · ${this.customGraphName}`
        : "Workflows",
    );
    const wfLabelEl = this.workflowsButton.querySelector(
      ".composer-plus-menu-item-label",
    );
    if (wfLabelEl) {
      wfLabelEl.textContent =
        workflowSelected && this.customGraphName
          ? this.customGraphName
          : t("Workflows");
    }
    this.syncWorkflowPromptLock();
    this.applyModeAccent();
  }

  private syncWorkflowPromptLock(): void {
    const locked = this.isWorkflowSelected();
    this.root.classList.toggle("is-workflow-mode", locked);
    this.workflowBanner.hidden = !locked;
    this.workflowBannerName.textContent = this.customGraphName ?? "";
    this.textarea.hidden = locked;
    this.textarea.disabled = locked || this.inputDisabled;
    this.imagesButton.disabled = locked;
    this.attachmentsButton.disabled = locked;
    if (locked) {
      this.attachmentsStrip.hidden = true;
      this.setSlashMenuOpen(false);
      if (this.voiceMode) setComposerVoiceMode(false);
    } else if (this.attachmentsStrip.childElementCount > 0) {
      this.attachmentsStrip.hidden = false;
    }
    this.syncSendButtonFace();
  }

  setCustomGraphSelection(
    graph:
      | {
          id: string;
          name: string;
          color?: string | null | undefined;
          kind?: "interactive" | "workflow" | undefined;
        }
      | null,
  ): void {
    if (!graph) {
      if (this.runMode === "custom") this.setComposerRunMode("agent");
      return;
    }
    const kind = graph.kind === "workflow" ? "workflow" : "interactive";
    if (kind === "workflow" && !this.allowWorkflows) {
      this.setComposerRunMode("agent");
      return;
    }
    this.customGraphId = graph.id;
    this.customGraphName = graph.name;
    this.customGraphColor = normalizeHexColor(graph.color);
    this.customGraphKind = kind;
    this.setComposerRunMode("custom");
  }

  private applyModeAccent(): void {
    const accent = composerAccentColor(this.runMode, this.customGraphColor);
    if (accent) {
      this.root.style.setProperty("--composer-accent", accent);
      this.root.classList.add("has-accent");
    } else {
      this.root.style.removeProperty("--composer-accent");
      this.root.classList.remove("has-accent");
    }
  }

  setInfiniteEnabled(enabled: boolean): void {
    this.infiniteEnabled = enabled === true;
    this.infiniteSwitchButton.classList.toggle("is-on", this.infiniteEnabled);
    this.infiniteSwitchButton.setAttribute(
      "aria-checked",
      this.infiniteEnabled ? "true" : "false",
    );
    const label = this.infiniteEnabled ? "Infinite on" : "Infinite";
    this.infiniteSwitchButton.title = this.infiniteEnabled
      ? t("Infinite on — no round or token limits in any mode")
      : t("Infinite — no round or token limits in any mode (⌘⇧M toggles Infinite + Effort MAX)");
    this.infiniteSwitchButton.setAttribute("aria-label", label);
  }

  setPlanModeEnabled(enabled: boolean): void {
    this.setComposerRunMode(enabled ? "plan" : "agent");
  }

  setReasoningEffort(level: ReasoningEffortLevel): void {
    this.reasoningEffort = level;
    this.reasoningSeg.setLevel(level);
    const active =
      this.providers.find((p) => p.id === this.activeProviderId) ??
      this.providers[0];
    this.refreshProviderLabel(active);
    this.updateProviderTitle(active);
    this.renderProviderMenu();
  }

  setOnReasoningEffortSelect(
    handler: ((level: ReasoningEffortLevel) => void) | null,
  ): void {
    this.onReasoningEffortSelect = handler;
  }

  setSendEnabled(enabled: boolean): void {
    if (this.stopMode || this.voiceMode) {
      this.sendButton.disabled = false;
      return;
    }
    this.sendButton.disabled = !enabled;
  }

  setTurnRunning(running: boolean): void {
    this.turnRunning = running;
    this.sendWrap.classList.toggle("is-running", running);
    this.providerMenu.classList.toggle("is-locked", running);
    this.providerLockedHint.hidden = !running;
    this.reasoningSeg.setDisabled(running);
    this.infiniteSwitchButton.disabled = running;
    const active =
      this.providers.find((p) => p.id === this.activeProviderId) ??
      this.providers[0];
    this.updateProviderTitle(active);
    if (running) this.setProviderMenuOpen(false);
  }

  setStopMode(stop: boolean, options?: { steer?: boolean }): void {
    this.stopMode = stop;
    this.steerSendLabel = !stop && options?.steer === true;
    this.syncSendButtonFace();
    this.sendButton.classList.toggle("is-stop", stop);
    this.sendWrap.classList.toggle("is-running", this.turnRunning);
    if (stop) {
      this.sendButton.disabled = false;
    }
  }

  setVoiceMode(on: boolean): void {
    if (this.voiceMode === on) return;
    this.voiceMode = on;
    this.root.classList.toggle("voice-mode", on);
    this.setSlashMenuOpen(false);
    this.syncSendButtonFace();
    if (on) {
      this.sendButton.disabled = false;
    } else if (!this.stopMode) {
      this.sendButton.disabled = this.textarea.value.trim().length === 0;
    }
  }

  setVoiceRecording(state: { active: boolean; level?: number }): void {
    if (state.active) {
      if (!this.voiceRecording) {
        this.voiceRecording = true;
        this.root.classList.add("voice-recording");
        this.setPlusMenuOpen(false);
        this.setProviderMenuOpen(false);
        this.voiceWaveform.setActive(true);
        this.syncSendButtonFace();
      }
      if (typeof state.level === "number") {
        this.voiceWaveform.pushLevel(state.level);
      }
      return;
    }
    if (this.voiceRecording) {
      this.voiceRecording = false;
      this.root.classList.remove("voice-recording");
      this.voiceWaveform.setActive(false);
      this.syncSendButtonFace();
    }
  }

  setVoiceStatus(
    status: { kind: "waiting" | "error"; message: string } | null,
  ): void {
    this.voiceStatus.classList.toggle("is-error", status?.kind === "error");
    this.voiceStatus.textContent = status?.message ?? "";
    this.voiceStatus.hidden = status === null;
  }

  private syncSendButtonFace(): void {
    if (this.voiceMode) {
      this.sendButton.classList.remove("is-workflow");
      if (this.stopMode && !this.voiceRecording) {
        this.sendButton.replaceChildren(this.stopIcon);
        this.sendButton.setAttribute("aria-label", t("Stop"));
        return;
      }
      this.sendButton.replaceChildren(this.micIcon);
      this.sendButton.setAttribute("aria-label", t("Voice input"));
      return;
    }
    const workflowMode = this.isWorkflowSelected();
    this.sendButton.classList.toggle("is-workflow", !this.stopMode && workflowMode);
    this.sendButton.replaceChildren(
      this.stopMode
        ? this.stopIcon
        : workflowMode
          ? this.runWorkflowIcon
          : this.sendIcon,
    );
    this.sendButton.setAttribute(
      "aria-label",
      this.stopMode
        ? t("Stop")
        : workflowMode
          ? t("Run workflow")
          : this.steerSendLabel
            ? t("Queue for after this turn")
            : t("Send"),
    );
  }

  setInputDisabled(disabled: boolean): void {
    this.inputDisabled = disabled;
    this.textarea.disabled = disabled || this.isWorkflowSelected();
  }

  setPlaceholder(text: string): void {
    this.textarea.placeholder = text;
  }

  setPrompt(text: string): void {
    this.textarea.value = text;
    this.syncTextareaHeight();
  }

  insertFileReference(path: string): boolean {
    const input = this.textarea;
    if (input.disabled || input.readOnly || this.voiceRecording) return false;
    if (this.voiceMode) setComposerVoiceMode(false);

    const position = input.selectionEnd;
    const leadingSpace = position > 0 && !/\s/.test(input.value.charAt(position - 1)) ? " " : "";
    const trailingSpace = /\s/.test(input.value.charAt(position)) ? "" : " ";
    const ticks = path.match(/`+/g) ?? [];
    const fence = "`".repeat(1 + Math.max(0, ...ticks.map(run => run.length)));
    const pad = ticks.length ? " " : "";
    const text = leadingSpace + fence + pad + path + pad + fence + trailingSpace;
    input.setRangeText(text, position, position, "end");
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: text,
    }));
    this.focusInput();
    return true;
  }

  isTurnRunning(): boolean {
    return this.turnRunning;
  }

  setContextUsageVisible(visible: boolean): void {
    this.sendControl.setContextUsageVisible(visible);
  }

  setContextUsage(usage: ContextUsage): void {
    const previous = this.displayedContextUsage.usedTokens;
    this.displayedContextUsage = mergeContextUsage(
      this.displayedContextUsage,
      usage,
    );
    if (
      previous !== this.displayedContextUsage.usedTokens ||
      (usage.usedTokens === 0 && previous > 0)
    ) {
      console.debug("[context-usage] composer ring", {
        incoming: usage,
        previous,
        displayed: this.displayedContextUsage,
      });
    }
    this.sendControl.setContextUsage(this.displayedContextUsage);
  }

  setOnProviderSelect(handler: ((providerId: string) => void) | null): void {
    this.onProviderSelect = handler;
  }

  setProviders(
    providers: ComposerProviderOption[],
    activeProviderId: string,
  ): void {
    this.providers = providers.map((p) => ({ ...p }));
    this.activeProviderId = activeProviderId;
    const active =
      this.providers.find((p) => p.id === activeProviderId) ??
      this.providers[0];
    this.syncEffortLevels(active);
    this.refreshProviderIndicator(active);
    this.refreshProviderLabel(active);
    this.updateProviderTitle(active);
    this.renderProviderMenu();
  }

  private syncEffortLevels(active?: ComposerProviderOption): void {
    const levels =
      active?.reasoningLevels !== undefined
        ? active.reasoningLevels
        : effortLevelsForProvider(active?.baseUrl ?? "", active?.modelId);
    const shouldUseDefault =
      Boolean(
        active?.reasoningDefaultLevel &&
          levels.includes(active.reasoningDefaultLevel) &&
          !levels.includes(this.reasoningEffort),
      );
    let effective = this.reasoningSeg.setLevels(levels);
    if (shouldUseDefault && active?.reasoningDefaultLevel) {
      this.reasoningSeg.setLevel(active.reasoningDefaultLevel);
      effective = active.reasoningDefaultLevel;
    }
    const adjustable = this.effortAdjustable();
    this.reasoningRow.hidden = !adjustable;
    if (adjustable && effective !== this.reasoningEffort) {
      this.reasoningEffort = effective;
      this.onReasoningEffortSelect?.(effective);
    }
  }

  setHealthOk(ok: boolean): void {
    this.healthOk = ok;
    this.providerButton.classList.toggle("is-ok", ok);
    this.providerButton.classList.toggle("is-down", !ok);
    const active =
      this.providers.find((p) => p.id === this.activeProviderId) ??
      this.providers[0];
    this.refreshProviderIndicator(active);
    this.updateProviderTitle(active);
  }

  private refreshProviderIndicator(active?: ComposerProviderOption): void {
    const brand = this.healthOk && active ? matchModelBrand(active) : null;
    if (brand) {
      if (this.renderedProviderBrand !== brand) {
        this.providerBrandSlot.replaceChildren(createBrandIcon(brand, 14));
        this.renderedProviderBrand = brand;
      }
      this.providerBrandSlot.hidden = false;
      this.healthDot.hidden = true;
      return;
    }
    if (this.renderedProviderBrand !== null) {
      this.providerBrandSlot.replaceChildren();
      this.renderedProviderBrand = null;
    }
    this.providerBrandSlot.hidden = true;
    this.healthDot.hidden = false;
  }

  private refreshProviderLabel(active?: ComposerProviderOption): void {
    this.providerLabel.textContent = active?.name ?? t("Provider");
    const showChip = this.effortAdjustable();
    this.providerEffortChip.hidden = !showChip;
    if (showChip) {
      this.providerEffortChip.textContent = effortLevelShort(this.reasoningEffort);
      this.providerEffortChip.classList.toggle("is-max", this.reasoningEffort === "max");
      this.providerEffortChip.dataset.level = this.reasoningEffort;
    }
    this.providerButton.classList.toggle("has-effort", showChip);
  }

  private effortAdjustable(): boolean {
    return this.reasoningSeg.getLevels().length > 1;
  }

  private updateProviderTitle(active?: ComposerProviderOption): void {
    const health = this.healthOk ? "connected" : "unavailable";
    const levelSuffix = this.effortAdjustable()
      ? ` · ${effortLevelShort(this.reasoningEffort)}`
      : "";
    const base = active
      ? active.hideModelSubtitle
        ? `${active.name}${levelSuffix}`
        : `${active.name} (${active.modelId}${levelSuffix})`
      : "Select LLM provider";
    const readonlySuffix = this.turnRunning ? " · read-only while running" : "";
    this.providerButton.title = `${base} · ${health}${readonlySuffix}`;
    this.providerButton.setAttribute(
      "aria-label",
      t("{base}, LLM {health}{readonlySuffix}", { base: base, health: health, readonlySuffix: readonlySuffix }),
    );
  }

  private setProviderMenuOpen(open: boolean): void {
    this.providerMenuOpen = open;
    this.providerButton.setAttribute("aria-expanded", open ? "true" : "false");
    this.providerButton.classList.toggle("is-open", open);
    if (open) {
      if (this.providerMenuCloseTimer !== null) {
        clearTimeout(this.providerMenuCloseTimer);
        this.providerMenuCloseTimer = null;
      }
      this.providerMenu.hidden = false;
      void this.providerMenu.offsetWidth;
      this.providerMenu.classList.add("is-open");
      this.setPlusMenuOpen(false);
    } else {
      this.providerMenu.classList.remove("is-open");
      if (this.providerMenuCloseTimer === null) {
        this.providerMenuCloseTimer = setTimeout(() => {
          this.providerMenuCloseTimer = null;
          this.providerMenu.hidden = true;
        }, 180);
      }
    }
  }

  private renderProviderMenu(): void {
    const buildProviderItem = (provider: ComposerProviderOption): HTMLButtonElement => {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "composer-provider-item";
      item.setAttribute("role", "option");
      const brand = matchModelBrand(provider);
      const brandIcon = brand ? createBrandIcon(brand, 14) : null;
      const name = document.createElement("span");
      name.className = "composer-provider-item-name";
      const nameRow = document.createElement("span");
      nameRow.className = "composer-provider-item-name-row";
      if (brandIcon) nameRow.append(brandIcon);
      nameRow.append(name);
      const model = document.createElement("span");
      model.className = "composer-provider-item-model";
      item.append(nameRow, model);
      item.addEventListener("click", (event) => {
        event.stopPropagation();
        this.setProviderMenuOpen(false);
        if (this.turnRunning || this.providerButton.disabled) return;
        if (provider.id !== this.activeProviderId) {
          this.onProviderSelect?.(provider.id);
        }
      });
      this.patchProviderMenuItem(item, provider);
      return item;
    };

    reconcileKeyedChildren(this.providerMenuList, this.providers, {
      key: (provider) => provider.id,
      signature: (provider) => {
        const active = provider.id === this.activeProviderId;
        const levelSuffix =
          this.effortAdjustable() && active ? ` · ${effortLevelShort(this.reasoningEffort)}` : "";
        return `${provider.name}|${provider.modelId}|${active ? 1 : 0}|${levelSuffix}|${provider.hideModelSubtitle ? 1 : 0}`;
      },
      create: (provider) => buildProviderItem(provider),
      update: (item, provider) => this.patchProviderMenuItem(item, provider),
    });
  }

  private patchProviderMenuItem(
    item: HTMLElement,
    provider: ComposerProviderOption,
  ): void {
    const active = provider.id === this.activeProviderId;
    item.classList.toggle("is-active", active);
    item.setAttribute("aria-selected", active ? "true" : "false");
    const name = item.querySelector<HTMLElement>(".composer-provider-item-name");
    if (name && name.textContent !== provider.name) name.textContent = provider.name;
    const model = item.querySelector<HTMLElement>(".composer-provider-item-model");
    if (model) {
      if (provider.hideModelSubtitle) {
        model.hidden = true;
      } else {
        model.hidden = false;
        const levelSuffix =
          this.effortAdjustable() && active
            ? ` · ${effortLevelShort(this.reasoningEffort)}`
            : "";
        const nextModel = `${provider.modelId}${levelSuffix}`;
        if (model.textContent !== nextModel) model.textContent = nextModel;
      }
    }
  }

  getPrompt(): string {
    return this.textarea.value;
  }

  clearPrompt(): void {
    this.textarea.value = "";
    this.syncTextareaHeight();
    this.setSlashMenuOpen(false);
  }

  isStopMode(): boolean {
    return this.stopMode;
  }

  focusInput(): void {
    this.textarea.focus();
  }

  destroy(): void {
    this.sendControl.destroy();
    this.voiceWaveform.destroy();
    document.removeEventListener("click", this.documentClickHandler);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.initialResizeRafId !== null) {
      cancelAnimationFrame(this.initialResizeRafId);
      this.initialResizeRafId = null;
    }
    for (const timer of [
      this.customSubmenuCloseTimer,
      this.workflowSubmenuCloseTimer,
      this.slashMenuCloseTimer,
      this.plusMenuCloseTimer,
      this.providerMenuCloseTimer,
    ]) {
      if (timer !== null) clearTimeout(timer);
    }
    this.customSubmenuCloseTimer = null;
    this.workflowSubmenuCloseTimer = null;
    this.slashMenuCloseTimer = null;
    this.plusMenuCloseTimer = null;
    this.providerMenuCloseTimer = null;
    this.onProviderSelect = null;
    this.onRunModeSelect = null;
    this.onInfiniteSelect = null;
    this.onPermissionsSelect = null;
    this.onAutoSkillSummarizeSelect = null;
    this.disposeDemoAnnotationsFade();
    this.demoAnnotationHandlers = null;
    this.onRemoveAttachment = null;
    this.onCustomGraphSelect = null;
    this.onSlashCommand = null;
  }

  private syncTextareaHeight(): void {
    const el = this.textarea;
    const style = getComputedStyle(el);
    const fontSize = parseFloat(style.fontSize) || 14;
    let lineHeight = parseFloat(style.lineHeight);
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
      lineHeight = fontSize * 1.5;
    }
    const paddingY =
      (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
    const borderY =
      (parseFloat(style.borderTopWidth) || 0) +
      (parseFloat(style.borderBottomWidth) || 0);
    const minHeight = lineHeight * this.minRows + paddingY + borderY;
    const maxHeight =
      lineHeight * TASK_COMPOSER_MAX_ROWS + paddingY + borderY;

    el.style.height = "0px";
    const contentHeight = el.scrollHeight;
    const next = Math.min(Math.max(contentHeight, minHeight), maxHeight);
    el.style.height = `${next}px`;
    el.style.overflowY = contentHeight > maxHeight + 0.5 ? "auto" : "hidden";
  }
}

function iconForAttachmentKind(kind: string): IconNode {
  switch (kind) {
    case "image":
      return FileImage;
    case "audio":
      return FileAudio;
    case "video":
      return FileVideo;
    case "source_code":
      return FileCode;
    case "file":
      return FileIcon;
    default:
      return Paperclip;
  }
}
