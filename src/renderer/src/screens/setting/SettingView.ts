import {
  ArchiveRestore,
  Check,
  ChevronRight,
  Download,
  Eye,
  FileDown,
  Fingerprint,
  FolderOpen,
  GripVertical,
  Info,
  Plus,
  Sparkles,
  RefreshCw,
  Search,
  Server,
  Trash2,
  TriangleAlert,
  X,
  createElement,
  type IconNode,
} from "lucide";
import { createLucideIcon } from "../../ui/icons.js";
import { BrushCleaning, createLucideIcon as createOriginalIcon } from "../../ui/originalIcons.js";
import { bindScrollFade } from "../../ui/scrollFade.js";
import { createMonoIcon, type MonoIconName } from "../../ui/monoIcon.js";
import {
  createBrandIcon,
  matchModelBrand,
  type ModelBrandSource,
} from "../../ui/modelBrand.js";
import { createStorageProviderBrandIcon, type StorageProviderBrandKey } from "../../ui/storageBrand.js";
import { reconcileKeyedChildren } from "../../ui/reconcileKeyedChildren.js";
import {
  EffortSegView,
  effortLevelsForProvider,
  type ReasoningEffortLevel,
} from "../../ui/effortSeg/EffortSegView.js";
import { THEMES, type ThemeId } from "../../state/theme.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import { AccentPicker } from "./AccentPicker.js";
import { SidebarNavSettingsCard } from "./SidebarNavSettingsCard.js";
import { createSettingCategoryIcon, type SettingCategoryId } from "./settingCategoryIcon.js";
import type { SidebarNavConfig } from "../../../../settings/sidebarNav.js";
import { bindCliAgentsSettingsBodies } from "./CliAgentsSettingsCard.js";
import {
  imageGenEndpoint,
  modelEndpoint,
  normalizeImageGenApiProtocol,
  normalizeLlmProviderOptions,
  resolveImageGenApiProtocol,
  resolveLlmApiProtocol,
  resolveResponsesStateful,
  type ImageGenApiProtocol,
  type LlmProviderApiOptions,
} from "../../../../llm/apiProtocol.js";
import {
  buildLlmUserAgent,
  formatLlmUserAgentPlatform,
  LLM_USER_AGENT_APP_NAME,
  LLM_USER_AGENT_NAME_MAX_LENGTH,
  resolveLlmUserAgentAppName,
} from "../../../../llm/userAgent.js";
import { resolveToolRoleImageSupport } from "../../../../settings/toolRoleImageDefaults.js";
import "./setting.css";
import "./llmProviderSettings.css";
import { createCocoSettingsPanels } from "../coco/CocoSettingsPanel.js";
import { ComputerUseDataPanel } from "./ComputerUseDataPanel.js";
import { RulesSettings } from "./RulesSettings.js";
import { HooksSettings } from "./HooksSettings.js";
import { JevModelSettingsView } from "./JevModelSettingsView.js";
import { createKeyField, createKeyStatusBadge } from "./keyStatusBadge.js";
import { KnowledgeSettingsView } from "./KnowledgeSettingsView.js";
import { ShortcutSettingsView } from "./ShortcutSettingsView.js";
import {
  DEFAULT_DEV_MODE_PREFERENCES, DEV_MODE_FONT_SIZE_MAX, DEV_MODE_FONT_SIZE_MIN, DEV_MODE_SYNTAX_THEMES,
  normalizeDevModePreferences, type DevModePreferences,
} from "../../../../settings/devModePreferences.js";
import { DEV_MODE_EDITOR_PALETTES, getDevModeEditorFont, getDevModeEditorPalette, resolveDevModeFontOptions } from "../../state/devModePreferences.js";
import { DEFAULT_UPDATE_SERVER_URL } from "../../../../settings/updateServerUrl.js";
import { getUiLanguage, t as uiText } from "../../../../i18n/t.js";

const PROVIDER_ROW_GAP_PX = 4;
const PROVIDER_DRAG_START_THRESHOLD_PX = 5;
const PROVIDER_EDGE_SCROLL_PX = 26;
const PROVIDER_EDGE_SCROLL_SPEED_PX = 10;

const BACKUP_SECTION_LABELS: Record<string, string> = {
  settings: "Providers & preferences",
  cocoSettings: "CoCo settings",
  tools: "Tools & MCP",
  secrets: "API keys",
  skills: "Skills",
  userMemory: "User memory",
  fsmGraphs: "FSM graphs",
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return uiText("0 B");
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 || unit === 0 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

const storageFileCountFormat = new Intl.NumberFormat("en-US");

function storageShares(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => 0);
  const raw = values.map((value) => (value / total) * 100);
  const shares = raw.map((value) => Math.floor(value));
  let leftover = 100 - shares.reduce((sum, value) => sum + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction);
  for (const entry of order) {
    if (leftover <= 0) break;
    shares[entry.index] = (shares[entry.index] ?? 0) + 1;
    leftover -= 1;
  }
  return shares;
}

function storageRampColor(midpoint: number): string {
  const t = Math.min(1, Math.max(0, midpoint));
  return `color-mix(in oklab, var(--usage-bar-end) ${(t * 100).toFixed(1)}%, var(--usage-bar-start))`;
}

function isMoonshotProviderBaseUrl(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    return (
      host === "api.moonshot.cn" ||
      host.endsWith(".moonshot.cn") ||
      host === "api.moonshot.ai" ||
      host.endsWith(".moonshot.ai") ||
      host === "api.kimi.com" ||
      host.endsWith(".kimi.com")
    );
  } catch {
    return false;
  }
}

export type SettingProviderForm = LlmProviderApiOptions & {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  supportsMultimodal: boolean;
  imageInput: "url" | "base64" | "file";
  toolRoleImages?: boolean;
  rawEndpoint: boolean;
};

export type SettingImageGenForm = {
  id: string;
  name: string;
  baseUrl: string;
  modelId: string;
  apiProtocol?: ImageGenApiProtocol;
  rawEndpoint: boolean;
  watermark?: boolean;
  imageInput?: "base64" | "url";
};

export type SettingObjectStorageForm = {
  provider: "amazon" | "tencent" | "azure" | "gcs" | "firebase" | "volcengine";
  region: string;
  bucket: string;
  accessKeyId: string;
  endpoint: string;
  keyPrefix: string;
  urlMode: "presigned" | "public";
  enabled: boolean;
};

export type SettingFormState = {
  providers: SettingProviderForm[];
  activeProviderId: string;
  selectedProviderId: string;
  apiKeyConfiguredByProviderId: Record<string, boolean>;
  visionProviderId: string | null;
  inlineCompletionProviderId: string | null;
  imageGenProviders: SettingImageGenForm[];
  activeImageGenProviderId: string;
  selectedImageGenProviderId: string;
  imageGenApiKeyConfiguredByProviderId: Record<string, boolean>;
  objectStorage: SettingObjectStorageForm | null;
  objectStorageSecretConfigured: boolean;
  fullPermissionsDefault: boolean;
  autoSkillSummarizeDefault: boolean;
  autoApproveSkillUpdates?: boolean;
  autoDecideApprovals: boolean;
  autoDecideStrictness: "cautious" | "standard" | "aggressive";
  composerInfinite: boolean;
  reasoningEffort: ReasoningEffortLevel;
  contextLimitTokens: number;
  compactTriggerRatio: number;
  iterationProtectRawIterationCount: number;
  iterationProtectTokenRatio: number;
  maxModelIterations: number;
  maxTurnTokens: number;
  llmRequestTimeoutMs: number;
  llmUserAgentName: string;
  environmentContext: {
    workspace: boolean;
    timezone: boolean;
    locale: boolean;
    location: boolean;
    repository: boolean;
  };
  userMemoryAutoExtract: boolean;
  toolStatsEnabled: boolean;
  virtualCursorEnabled: boolean;
  pointerTakeoverEnabled: boolean;
  computerUseToolsIncluded: boolean;
  computerUseShortcutsEnabled: boolean;
  browserAutoSaveLogins: boolean;
  devMode: DevModePreferences;
  userMemoryProfile: string;
  userMemoryUpdatedAt: number;
  themeId: ThemeId;
  uiLanguage?: "en" | "zh";
  accentColor: string;
  uiFontScale: number;
  chatFontScale: number;
  sidebarNav?: SidebarNavConfig;
};

export type SettingCardId =
  | "coco"
  | "coco-wake"
  | "cli-agents"
  | "cli-shared-memory"
  | "providers"
  | "vision"
  | "completion"
  | "imagegen"
  | "objectstorage"
  | "permissions"
  | "safety"
  | "agent"
  | "rules"
  | "hooks"
  | "computer-use-behavior"
  | "computer-use-data"
  | "jev"
  | "shortcuts"
  | "build"
  | "editor"
  | "remote"
  | "update"
  | "appearance"
  | "sidebar-nav"
  | "user"
  | "knowledge"
  | "storage"
  | "backup";

type SettingCategory = {
  id: SettingCategoryId;
  label: string;
  group: string;
  cards: SettingCardId[];
};

const SETTING_CATEGORIES: SettingCategory[] = [
  { id: "appearance", label: uiText("Appearance"), group: uiText("Preferences"), cards: ["appearance", "sidebar-nav"] },
  { id: "models", label: uiText("Models"), group: uiText("Preferences"), cards: ["providers", "vision", "completion", "imagegen", "jev"] },
  { id: "cli-agents", label: uiText("CLI Agents"), group: uiText("Preferences"), cards: ["cli-agents", "cli-shared-memory"] },
  { id: "composer", label: uiText("Composer"), group: uiText("Preferences"), cards: ["permissions"] },
  { id: "agent", label: uiText("Agent"), group: uiText("Preferences"), cards: ["agent", "rules", "hooks"] },
  { id: "computer-use", label: uiText("Computer Use"), group: uiText("Preferences"), cards: ["computer-use-behavior", "computer-use-data"] },
  { id: "dev-mode", label: uiText("Dev Mode"), group: uiText("Preferences"), cards: ["shortcuts", "build", "editor"] },
  { id: "coco", label: uiText("CoCo"), group: uiText("Preferences"), cards: ["coco", "coco-wake"] },
  { id: "memory", label: uiText("Memory"), group: uiText("Preferences"), cards: ["user"] },
  { id: "knowledge", label: uiText("Knowledge"), group: uiText("Preferences"), cards: ["knowledge"] },
  { id: "security", label: uiText("Security"), group: uiText("System"), cards: ["safety"] },
  { id: "remote", label: uiText("Remote Control"), group: uiText("System"), cards: ["remote"] },
  { id: "update", label: uiText("Update"), group: uiText("System"), cards: ["update"] },
  { id: "data", label: uiText("Data & Backup"), group: uiText("System"), cards: ["objectstorage", "storage", "backup"] },
];

function createCategoryLayout(cards: Record<SettingCardId, HTMLElement>, initialCategory: SettingCategoryId): HTMLElement {
  const layout = document.createElement("div");
  layout.className = "setting-layout";
  const nav = document.createElement("nav");
  nav.className = "setting-categories";
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", uiText("Settings categories"));
  nav.setAttribute("aria-orientation", "vertical");
  const content = document.createElement("div");
  content.className = "setting-content scroll-fade";
  bindScrollFade(content);
  const tabs: HTMLButtonElement[] = [];
  const panels: HTMLElement[] = [];
  const scrollPositions = new Map<number, number>();
  let selectedIndex = Math.max(0, SETTING_CATEGORIES.findIndex(category => category.id === initialCategory));
  let group = "";

  const select = (index: number): void => {
    if (index === selectedIndex) return;
    scrollPositions.set(selectedIndex, content.scrollTop);
    selectedIndex = index;
    tabs.forEach((tab, i) => {
      tab.setAttribute("aria-selected", String(i === index));
      tab.setAttribute("tabindex", i === index ? "0" : "-1");
      panels[i]!.hidden = i !== index;
    });
    content.scrollTop = scrollPositions.get(index) ?? 0;
  };

  SETTING_CATEGORIES.forEach((category, index) => {
    if (category.group !== group) {
      group = category.group;
      const heading = document.createElement("p");
      heading.className = "setting-category-group";
      heading.textContent = group;
      heading.setAttribute("role", "presentation");
      nav.append(heading);
    }
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "setting-category-tab";
    tab.id = `setting-tab-${category.id}`;
    tab.dataset.category = category.id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `setting-panel-${category.id}`);
    tab.setAttribute("aria-selected", String(index === selectedIndex));
    tab.setAttribute("tabindex", index === selectedIndex ? "0" : "-1");
    tab.append(createSettingCategoryIcon(category.id), document.createTextNode(category.label));
    tab.addEventListener("click", () => select(index));
    tabs.push(tab);
    nav.append(tab);

    const panel = document.createElement("section");
    panel.className = "setting-category-panel";
    panel.id = `setting-panel-${category.id}`;
    panel.dataset.category = category.id;
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    panel.tabIndex = 0;
    panel.hidden = index !== selectedIndex;
    const list = document.createElement("div");
    list.className = "setting-card-list";
    for (const cardId of category.cards) {
      cards[cardId].dataset.card = cardId;
      list.append(cards[cardId]);
    }
    panel.append(list);
    panels.push(panel);
    content.append(panel);
  });

  nav.addEventListener("keydown", (event) => {
    const index = tabs.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = (index + 1) % tabs.length; break;
      case "ArrowUp": next = (index - 1 + tabs.length) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    select(next);
    tabs[next]!.focus({ preventScroll: true });
  });
  layout.append(nav, content);
  return layout;
}

const UI_FONT_SCALE_OPTIONS = [
  { value: "0.9", label: uiText("Compact"), hint: "90%" },
  { value: "1", label: uiText("Default"), hint: "100%" },
  { value: "1.15", label: uiText("Large"), hint: "115%" },
  { value: "1.3", label: uiText("Extra Large"), hint: "130%" },
];

const CHAT_FONT_SCALE_OPTIONS = [
  { value: "0.9", label: uiText("Small"), hint: "90%" },
  { value: "1", label: uiText("Default"), hint: "100%" },
  { value: "1.1", label: uiText("Large"), hint: "110%" },
  { value: "1.25", label: uiText("Extra Large"), hint: "125%" },
  { value: "1.5", label: uiText("Huge"), hint: "150%" },
];

export function snapFontScale(
  value: number,
  options: readonly { value: string }[],
): string {
  let best = options[0]?.value ?? "1";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const option of options) {
    const distance = Math.abs(parseFloat(option.value) - value);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = option.value;
    }
  }
  return best;
}

function fieldLabel(text: string): HTMLSpanElement {
  const label = document.createElement("span");
  label.className = "setting-field-label";
  label.textContent = text;
  return label;
}

function fieldRow(labelText: string, control: HTMLElement): HTMLLabelElement {
  const row = document.createElement("label");
  row.className = "setting-field";
  row.append(fieldLabel(labelText), control);
  return row;
}

function inlineField(labelText: string, control: HTMLElement): HTMLElement {
  const row = document.createElement("div");
  row.className = "setting-toggle-row setting-inline-field";
  row.append(fieldLabel(labelText), control);
  return row;
}

function switchRow(labelText: string, control: HTMLInputElement): HTMLLabelElement {
  const row = document.createElement("label");
  row.className = "setting-toggle-row";
  row.append(fieldLabel(labelText), control);
  return row;
}

function fieldGrid(...fields: HTMLElement[]): HTMLElement {
  const row = document.createElement("div");
  row.className = "setting-field-row setting-field-row-2";
  row.append(...fields);
  return row;
}

function settingGuidance(id: string, text: string, control: HTMLElement): HTMLParagraphElement {
  const guidance = document.createElement("p");
  guidance.className = "setting-guidance";
  guidance.id = id;
  guidance.textContent = text;
  control.setAttribute("aria-describedby", id);
  return guidance;
}

function textInput(
  name: string,
  options?: { type?: string; placeholder?: string; autocomplete?: "off" | "on" },
): HTMLInputElement {
  const input = document.createElement("input");
  input.className = "setting-input";
  input.name = name;
  input.type = options?.type ?? "text";
  input.spellcheck = false;
  if (options?.placeholder) input.placeholder = options.placeholder;
  if (options?.autocomplete) input.autocomplete = options.autocomplete;
  return input;
}

function switchInput(name: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "checkbox";
  input.className = "setting-toggle";
  input.name = name;
  input.setAttribute("role", "switch");
  input.setAttribute("aria-checked", "false");
  input.addEventListener("change", () => syncSwitchAria(input));
  return input;
}

function syncSwitchAria(input: HTMLInputElement): void {
  input.setAttribute("aria-checked", input.checked ? "true" : "false");
}

function strokeLucide(icon: IconNode, size: number, strokeWidth = 2): SVGElement {
  return createElement(icon, {
    width: size,
    height: size,
    "stroke-width": strokeWidth,
    "aria-hidden": "true",
    focusable: "false",
  });
}

function createCard(
  icon: MonoIconName | HTMLElement | SVGElement,
  title: string,
  description: string,
  options?: { collapsible?: boolean; collapsed?: boolean; onExpand?: () => void },
): {
  card: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
  footer: HTMLElement;
  status: HTMLElement;
} {
  const card = document.createElement("article");
  card.className = "setting-card";

  const header = document.createElement("div");
  header.className = "setting-card-header";

  const iconWrap = document.createElement("div");
  iconWrap.className = "setting-card-icon";
  iconWrap.append(typeof icon === "string" ? createMonoIcon(icon, 20) : icon);
  header.append(iconWrap);

  const titles = document.createElement("div");
  titles.className = "setting-card-titles";

  const titleEl = document.createElement("h3");
  titleEl.className = "setting-card-title";
  titleEl.textContent = title;

  const descEl = document.createElement("p");
  descEl.className = "setting-card-desc";
  descEl.textContent = description;

  titles.append(titleEl, descEl);
  header.append(titles);

  const body = document.createElement("div");
  body.className = "setting-card-body";

  const footer = document.createElement("div");
  footer.className = "setting-card-footer";

  const status = document.createElement("p");
  status.className = "setting-card-status";
  status.hidden = true;

  footer.append(status);

  if (options?.collapsible) {
    card.classList.add("setting-card-collapsible");
    const collapseToggle = document.createElement("button");
    collapseToggle.type = "button";
    collapseToggle.className = "setting-card-collapse-toggle";
    collapseToggle.append(createOriginalIcon(ChevronRight, { size: 16 }));
    header.append(collapseToggle);

    let collapsed = options.collapsed === true;
    const syncCollapsed = (): void => {
      card.classList.toggle("is-collapsed", collapsed);
      body.hidden = collapsed;
      footer.hidden = collapsed;
      collapseToggle.setAttribute("aria-expanded", String(!collapsed));
      collapseToggle.setAttribute(
        "aria-label",
        collapsed ? uiText("Expand") : uiText("Collapse"),
      );
    };
    const toggle = (): void => {
      collapsed = !collapsed;
      syncCollapsed();
      if (!collapsed) options.onExpand?.();
    };
    collapseToggle.addEventListener("click", (event) => {
      event.stopPropagation();
      toggle();
    });
    header.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("button, a, input, select, textarea, label")) return;
      toggle();
    });
    syncCollapsed();
  }

  card.append(header, body, footer);

  return { card, header, body, footer, status };
}

type ProviderRowGeometry = {
  top: number;
  height: number;
};

type ProviderDragState = {
  pointerId: number;
  sourceRow: HTMLElement;
  sourceIndex: number;
  rows: HTMLElement[];
  geometry: ProviderRowGeometry[];
  stepPx: number;
  startX: number;
  startY: number;
  grabOffsetY: number;
  started: boolean;
  insertIndex: number;
  ghost: HTMLElement | null;
  frame: number | null;
  lastClientY: number;
};

export class SettingView {
  readonly shortcuts = new ShortcutSettingsView();
  readonly root: HTMLElement;
  readonly providerProfilesScrollEl: HTMLElement;
  readonly providerListEl: HTMLElement;
  private readonly providerEditor: HTMLElement;
  private readonly providerTitle: HTMLElement;
  readonly addProviderButton: HTMLButtonElement;
  readonly saveProvidersButton: HTMLButtonElement;
  readonly detectProviderModelsButton: HTMLButtonElement;
  readonly deleteProviderButton: HTMLButtonElement;
  readonly setDefaultProviderButton: HTMLButtonElement;
  readonly nameInput: HTMLInputElement;
  readonly baseUrlInput: HTMLInputElement;
  readonly modelIdInput: HTMLInputElement;
  private readonly modelIdBrandIcon: HTMLSpanElement;
  readonly multimodalToggle: HTMLInputElement;
  readonly toolRoleImagesToggle: HTMLInputElement;
  readonly imageInputSelect: AppDropdown;
  readonly rawEndpointToggle: HTMLInputElement;
  readonly apiProtocolSelect: AppDropdown;
  readonly responsesToolsInput: HTMLTextAreaElement;
  readonly responsesStatefulToggle: HTMLInputElement;
  readonly responsesWebSearchToggle: HTMLInputElement;
  readonly responsesUrlContextToggle: HTMLInputElement;
  readonly responsesCodeExecutionToggle: HTMLInputElement;
  readonly responsesImageGenerationToggle: HTMLInputElement;
  private readonly responsesOptionsBlock: HTMLElement;
  private readonly responsesStatefulRow: HTMLElement;
  private readonly responsesUrlContextRow: HTMLElement;
  private readonly responsesImageGenerationRow: HTMLElement;
  readonly apiKeyInput: HTMLInputElement;
  readonly apiKeyStatus: HTMLElement;
  readonly clearApiKeyButton: HTMLButtonElement;
  readonly visionProviderSelect: AppDropdown;
  readonly completionProviderSelect: AppDropdown;
  readonly imageGenProviderListEl: HTMLElement;
  readonly addImageGenProviderButton: HTMLButtonElement;
  readonly saveImageGenButton: HTMLButtonElement;
  readonly deleteImageGenProviderButton: HTMLButtonElement;
  readonly setActiveImageGenProviderButton: HTMLButtonElement;
  readonly imageGenNameInput: HTMLInputElement;
  readonly imageGenBaseUrlInput: HTMLInputElement;
  readonly imageGenModelIdInput: HTMLInputElement;
  readonly imageGenApiProtocolSelect: AppDropdown;
  readonly imageGenRawEndpointToggle: HTMLInputElement;
  readonly imageGenOpenAiOptionsBlock: HTMLElement;
  readonly imageGenWatermarkSelect: AppDropdown;
  readonly imageGenImageInputSelect: AppDropdown;
  readonly imageGenApiKeyInput: HTMLInputElement;
  readonly imageGenApiKeyStatus: HTMLElement;
  readonly clearImageGenApiKeyButton: HTMLButtonElement;
  readonly objectStorageProviderSelect: AppDropdown;
  private readonly objectStorageProviderBrandIcon: HTMLSpanElement;
  private readonly objectStorageRegionRow: HTMLLabelElement;
  private readonly objectStorageBucketLabel: HTMLSpanElement;
  private readonly objectStorageAccessKeyIdLabel: HTMLSpanElement;
  private readonly objectStorageSecretLabel: HTMLLabelElement;
  readonly objectStorageRegionInput: HTMLInputElement;
  readonly objectStorageBucketInput: HTMLInputElement;
  readonly objectStorageAccessKeyIdInput: HTMLInputElement;
  readonly objectStorageEndpointInput: HTMLInputElement;
  readonly objectStorageKeyPrefixInput: HTMLInputElement;
  readonly objectStorageUrlModeSelect: AppDropdown;
  readonly objectStorageEnabledToggle: HTMLInputElement;
  readonly objectStorageSecretInput: HTMLInputElement;
  readonly objectStorageSecretStatus: HTMLElement;
  readonly objectStorageTestButton: HTMLButtonElement;
  readonly clearObjectStorageButton: HTMLButtonElement;
  readonly clearObjectStorageSecretButton: HTMLButtonElement;
  readonly fullPermissionsToggle: HTMLInputElement;
  readonly autoSkillSummarizeToggle: HTMLInputElement;
  readonly autoApproveSkillUpdatesToggle: HTMLInputElement;
  readonly autoDecideToggle: HTMLInputElement;
  readonly autoDecideStrictnessSelect: AppDropdown;
  readonly autoDecideGuidance: HTMLParagraphElement;
  autoDecideAvailable = false;
  readonly shellSafetyToggle: HTMLInputElement;
  readonly shellSafetyPolicySelect: AppDropdown;
  readonly newTaskInfiniteToggle: HTMLInputElement;
  readonly newTaskReasoningSeg: EffortSegView;
  onReasoningEffortChange: (level: ReasoningEffortLevel) => void = () => {};
  readonly themeSelect: AppDropdown;
  readonly uiLanguageSelect: AppDropdown;
  readonly accentPicker: AccentPicker;
  readonly uiFontScaleSelect: AppDropdown;
  readonly chatFontScaleSelect: AppDropdown;
  readonly sidebarNavCard: SidebarNavSettingsCard;
  readonly contextLimitInput: HTMLInputElement;
  readonly compactTriggerRatioInput: HTMLInputElement;
  readonly iterationProtectRawIterationCountInput: HTMLInputElement;
  readonly iterationProtectTokenRatioInput: HTMLInputElement;
  readonly maxRoundsInput: HTMLInputElement;
  readonly maxTurnTokensInput: HTMLInputElement;
  readonly llmRequestTimeoutInput: HTMLInputElement;
  readonly llmUserAgentNameInput: HTMLInputElement;
  private readonly llmUserAgentPreview: HTMLElement;
  private appVersion = "";
  readonly envWorkspaceToggle: HTMLInputElement;
  readonly envTimezoneToggle: HTMLInputElement;
  readonly envLocaleToggle: HTMLInputElement;
  readonly envLocationToggle: HTMLInputElement;
  readonly envRepositoryToggle: HTMLInputElement;
  readonly toolStatsEnabledToggle: HTMLInputElement;
  readonly virtualCursorEnabledToggle: HTMLInputElement;
  readonly pointerTakeoverEnabledToggle: HTMLInputElement;
  readonly computerUseToolsIncludedToggle: HTMLInputElement;
  readonly computerUseShortcutsEnabledToggle: HTMLInputElement;
  readonly browserAutoSaveLoginsToggle: HTMLInputElement;
  readonly computerUseData: ComputerUseDataPanel;
  readonly rules: RulesSettings;
  readonly hooks: HooksSettings;
  readonly jevModel: JevModelSettingsView;
  readonly knowledge: KnowledgeSettingsView;
  readonly precompileToggle: HTMLInputElement;
  readonly liveCodingToggle: HTMLInputElement;
  readonly skipAssertsToggle: HTMLInputElement;
  readonly editorThemeSelect: AppDropdown;
  readonly editorFontSelect: AppDropdown;
  readonly editorFontSizeInput: HTMLInputElement;
  private readonly editorPreview: HTMLPreElement;
  private editorFontOptionsSignature = "";
  private modeControlsEnabled = true;
  readonly resetUserPromptButton: HTMLButtonElement;
  readonly userMemoryAutoExtractToggle: HTMLInputElement;
  readonly userMemoryProfileInput: HTMLTextAreaElement;
  readonly clearMemoryButton: HTMLButtonElement;
  readonly cleanupButton: HTMLButtonElement;
  readonly exportBackupButton: HTMLButtonElement;
  readonly chooseBackupButton: HTMLButtonElement;
  readonly applyBackupButton: HTMLButtonElement;
  private readonly backupSummaryBox: HTMLElement;
  private readonly backupImportTitle: HTMLElement;
  private readonly backupSummaryPath: HTMLElement;
  private readonly backupSummarySections: HTMLElement;
  private readonly backupSummaryMeta: HTMLElement;
  private readonly backupProgressBar: HTMLElement;
  private backupImportPath = "";
  private readonly storageTotalValue: HTMLElement;
  private readonly storageUsageRows: Array<{
    key: Exclude<keyof StorageUsage, "totalBytes">;
    segment: HTMLElement;
    swatch: HTMLElement;
    files: HTMLElement;
    value: HTMLElement;
    share: HTMLElement;
  }> = [];

  private readonly statusByCard: Record<SettingCardId, HTMLElement>;
  private readonly versionEl: HTMLElement;
  private providers: SettingProviderForm[] = [];
  private selectedProviderId = "";
  private activeProviderId = "";
  private apiKeyConfiguredByProviderId: Record<string, boolean> = {};
  private imageGenProviders: SettingImageGenForm[] = [];
  private selectedImageGenProviderId = "";
  private activeImageGenProviderId = "";
  private imageGenApiKeyConfiguredByProviderId: Record<string, boolean> = {};

  private busyCard: SettingCardId | null = null;
  private onSelectProvider: ((id: string) => void) | null = null;
  private onProviderOrderChange: (() => void) | null = null;
  private onSelectImageGenProvider: ((id: string) => void) | null = null;

  private providerDrag: ProviderDragState | null = null;
  private providerDragBound = false;
  private suppressNextRowClick = false;

  private remoteEnableToggle!: HTMLInputElement;
  private remoteServerUrlInput!: HTMLInputElement;
  private remoteApiKeyInput!: HTMLInputElement;
  private remoteDeviceNameInput!: HTMLInputElement;
  private remoteModeSelect!: AppDropdown;
  private remotePushSelect!: AppDropdown;
  private remoteConnStatusLine!: HTMLElement;
  private remoteConfigCache: RemoteRelayConfig | null = null;
  private remoteStatusUnsubscribe: (() => void) | null = null;
  private remoteSyncActionButtons: (() => void) | null = null;

  private updateChip!: HTMLElement;
  private updateVersionLine!: HTMLElement;
  private updateMetaLine!: HTMLElement;
  private updateNote!: HTMLElement;
  private updateLive!: HTMLElement;
  private updateServerInput!: HTMLInputElement;
  private updateSaveServerButton!: HTMLButtonElement;
  private updateCheckButton!: HTMLButtonElement;
  private updateRunButton!: HTMLButtonElement;
  private updateStateUnsubscribe: (() => void) | null = null;
  private updateLiveRefs: { pct?: HTMLElement; track?: HTMLElement; fill?: HTMLElement; label?: HTMLElement; rate?: HTMLElement } = {};
  private updateSnapshot: {
    currentVersion: string;
    platform: string;
    serverUrl: string;
    defaultServerUrl: string;
    serverDirty: boolean;
    savingServer: boolean;
    latest: { version: string; url: string; sha256?: string } | null;
    upToDate: boolean;
    checkedAt: number | null;
    checking: boolean;
    requesting: boolean;
    checkError: string | null;
    maintenance: UpdateMaintenanceState | null;
  } = {
    currentVersion: "",
    platform: "",
    serverUrl: "",
    defaultServerUrl: DEFAULT_UPDATE_SERVER_URL,
    serverDirty: false,
    savingServer: false,
    latest: null,
    upToDate: false,
    checkedAt: null,
    checking: false,
    requesting: false,
    checkError: null,
    maintenance: null,
  };

  constructor(initialCategory: SettingCategoryId = "appearance") {
    this.root = document.createElement("section");
    this.root.className = "screen setting-screen";

    const header = document.createElement("div");
    header.className = "screen-header setting-screen-header";
    const titleRow = document.createElement("div");
    titleRow.className = "setting-title-row";
    const title = document.createElement("h1");
    title.className = "screen-title";
    title.textContent = uiText("Settings");
    this.versionEl = document.createElement("span");
    this.versionEl.className = "setting-app-version";
    this.versionEl.hidden = true;
    titleRow.append(title, this.versionEl);
    header.append(titleRow);

    const appearance = createCard(
      "appearance",
      uiText("Appearance"),
      uiText("Choose the theme, accent color, text sizes, and interface language."),
    );

    this.themeSelect = new AppDropdown(
      THEMES.map((theme) => ({ value: theme.id, label: theme.name })),
      "dark",
      { ariaLabel: uiText("Theme") },
    );
    this.uiLanguageSelect = new AppDropdown(
      [
        { value: "en", label: "English" },
        { value: "zh", label: "中文" },
      ],
      getUiLanguage(),
      { ariaLabel: uiText("Language") },
    );
    this.uiLanguageSelect.el.title = uiText("Interface language. The window reloads to apply it.");
    this.uiFontScaleSelect = new AppDropdown(UI_FONT_SCALE_OPTIONS, "1", { ariaLabel: uiText("Interface text") });
    this.chatFontScaleSelect = new AppDropdown(CHAT_FONT_SCALE_OPTIONS, "1", { ariaLabel: uiText("Conversation text") });
    this.accentPicker = new AccentPicker();
    const accentField = document.createElement("div");
    accentField.className = "setting-field";
    accentField.append(fieldLabel(uiText("Highlight color")), this.accentPicker.el);
    appearance.body.append(
      fieldGrid(
        fieldRow(uiText("Theme"), this.themeSelect.el),
        fieldRow(uiText("Language"), this.uiLanguageSelect.el),
      ),
      fieldGrid(
        fieldRow(uiText("Interface text"), this.uiFontScaleSelect.el),
        fieldRow(uiText("Conversation text"), this.chatFontScaleSelect.el),
      ),
      accentField,
    );

    this.sidebarNavCard = new SidebarNavSettingsCard();

    const providers = createCard(
      "providers",
      uiText("LLM Providers"),
      uiText("Configure model providers and choose a default for new tasks."),
    );
    providers.card.classList.add("setting-llm-providers");
    const profilePane = document.createElement("div");
    profilePane.className = "setting-llm-provider-profiles";
    const listLabel = document.createElement("span");
    listLabel.id = "setting-llm-profile-label";
    listLabel.className = "setting-field-label";
    listLabel.textContent = uiText("Profiles");
    this.addProviderButton = document.createElement("button");
    this.addProviderButton.type = "button";
    this.addProviderButton.className = "setting-btn";
    this.addProviderButton.append(
      createLucideIcon(Plus, { size: 14 }),
      document.createTextNode(uiText("Add profile")),
    );
    providers.header.append(this.addProviderButton);

    this.providerListEl = document.createElement("div");
    this.providerListEl.className = "setting-provider-list";
    this.providerListEl.setAttribute("role", "listbox");
    this.providerListEl.setAttribute("aria-labelledby", listLabel.id);
    this.providerProfilesScrollEl = document.createElement("div");
    this.providerProfilesScrollEl.className = "setting-llm-provider-profiles-scroll scroll-fade";
    this.providerProfilesScrollEl.append(listLabel, this.providerListEl);
    profilePane.append(this.providerProfilesScrollEl);
    bindScrollFade(this.providerProfilesScrollEl);

    this.providerEditor = document.createElement("section");
    this.providerEditor.className = "setting-llm-provider-editor";
    this.providerEditor.hidden = true;
    const editorHeader = document.createElement("header");
    editorHeader.className = "setting-llm-provider-editor-header";
    this.providerTitle = document.createElement("h4");
    this.providerTitle.id = "setting-llm-provider-title";
    this.providerTitle.className = "setting-llm-provider-title";
    this.providerEditor.setAttribute("aria-labelledby", this.providerTitle.id);

    this.nameInput = textInput("name", { placeholder: uiText("Display name") });
    this.baseUrlInput = textInput("baseUrl", {
      placeholder: "https://api.openai.com/v1",
    });
    this.modelIdInput = textInput("modelId", { placeholder: "gpt-4o-mini" });
    const modelIdWrap = document.createElement("div");
    modelIdWrap.className = "setting-input-with-icon";
    this.modelIdBrandIcon = document.createElement("span");
    this.modelIdBrandIcon.className = "setting-model-brand-icon";
    modelIdWrap.append(this.modelIdInput, this.modelIdBrandIcon);
    const syncModelBrandIcon = (): void => {
      this.updateModelIdBrandIcon({
        name: this.nameInput.value,
        baseUrl: this.baseUrlInput.value,
        modelId: this.modelIdInput.value,
      });
    };
    this.nameInput.addEventListener("input", syncModelBrandIcon);
    this.nameInput.addEventListener("input", () => {
      this.providerTitle.textContent = this.nameInput.value.trim() || uiText("Unnamed profile");
    });
    this.baseUrlInput.addEventListener("input", syncModelBrandIcon);
    this.modelIdInput.addEventListener("input", syncModelBrandIcon);
    this.multimodalToggle = switchInput("supportsMultimodal");
    this.toolRoleImagesToggle = switchInput("toolRoleImages");
    this.multimodalToggle.addEventListener("change", () => {
      const selected = this.providers.find(
        (provider) => provider.id === this.selectedProviderId,
      );
      const enabled = this.multimodalToggle.checked;
      this.toolRoleImagesToggle.disabled = !enabled;
      this.toolRoleImagesToggle.checked =
        enabled && selected
          ? resolveToolRoleImageSupport({
              ...selected,
              supportsMultimodal: true,
            }).enabled
          : false;
      syncSwitchAria(this.toolRoleImagesToggle);
    });
    this.rawEndpointToggle = switchInput("rawEndpoint");
    this.apiProtocolSelect = new AppDropdown(
      [
        { value: "auto", label: uiText("Auto (from URL)") },
        { value: "chat_completions", label: uiText("Chat Completions") },
        { value: "responses", label: uiText("Responses") },
        { value: "gemini", label: uiText("Gemini") },
        { value: "anthropic", label: uiText("Anthropic") },
      ],
      "auto",
      { ariaLabel: uiText("API protocol") },
    );
    this.responsesToolsInput = document.createElement("textarea");
    this.responsesToolsInput.className = "setting-input";
    this.responsesToolsInput.rows = 4;
    this.responsesToolsInput.spellcheck = false;
    this.responsesToolsInput.placeholder = '[{"type":"web_search"}]';
    this.responsesToolsInput.setAttribute("aria-label", uiText("Responses hosted tools JSON"));
    this.responsesStatefulToggle = switchInput("responsesStateful");
    this.responsesStatefulToggle.addEventListener("change", () => {
      const selected = this.providers.find((provider) => provider.id === this.selectedProviderId);
      if (selected) selected.responsesStateful = this.responsesStatefulToggle.checked;
    });
    this.responsesOptionsBlock = document.createElement("div");
    this.responsesOptionsBlock.className = "setting-responses-options";
    const statefulRow = switchRow(uiText("Keep Responses conversation state"), this.responsesStatefulToggle);
    this.responsesStatefulRow = statefulRow;
    const hostedToggle = (name: string, title: string): { input: HTMLInputElement; row: HTMLElement } => {
      const input = switchInput(name);
      return { input, row: switchRow(uiText(title), input) };
    };
    const searchToggle = hostedToggle("responsesWebSearch", "Web search");
    const urlContextToggle = hostedToggle("responsesUrlContext", "URL context");
    const codeToggle = hostedToggle("responsesCodeExecution", "Code execution");
    const imageToggle = hostedToggle("responsesImageGeneration", "Image generation");
    this.responsesWebSearchToggle = searchToggle.input;
    this.responsesUrlContextToggle = urlContextToggle.input;
    this.responsesCodeExecutionToggle = codeToggle.input;
    this.responsesImageGenerationToggle = imageToggle.input;
    this.responsesUrlContextRow = urlContextToggle.row;
    this.responsesImageGenerationRow = imageToggle.row;
    for (const [input, type] of [
      [this.responsesWebSearchToggle, "web_search"],
      [this.responsesUrlContextToggle, "url_context"],
      [this.responsesCodeExecutionToggle, "code_interpreter"],
      [this.responsesImageGenerationToggle, "image_generation"],
    ] as const) {
      input.addEventListener("change", () => this.setResponsesToolEnabled(type, input));
    }
    const advanced = document.createElement("details");
    advanced.className = "setting-responses-advanced";
    const advancedTitle = document.createElement("summary");
    advancedTitle.className = "setting-field-label";
    advancedTitle.append(
      document.createTextNode(uiText("Advanced hosted tool configuration")),
      createOriginalIcon(ChevronRight, { size: 14 }),
    );
    advanced.append(advancedTitle, fieldRow(uiText("Hosted tools (JSON)"), this.responsesToolsInput));
    this.responsesOptionsBlock.append(
      statefulRow,
      searchToggle.row,
      urlContextToggle.row,
      codeToggle.row,
      imageToggle.row,
      advanced,
    );
    const updateProtocol = (): void => this.refreshApiProtocol();
    this.baseUrlInput.addEventListener("input", updateProtocol);
    this.modelIdInput.addEventListener("input", updateProtocol);
    this.apiProtocolSelect.addEventListener("change", updateProtocol);
    this.rawEndpointToggle.addEventListener("change", updateProtocol);
    this.responsesToolsInput.addEventListener("input", () => {
      if (this.validateResponsesTools()) this.syncResponsesToolToggles();
    });

    this.imageInputSelect = new AppDropdown(
      [
        { value: "url", label: uiText("Image URL (via Cloud Storage)") },
        { value: "base64", label: "Base64" },
      ],
      "url",
      { ariaLabel: uiText("Image input mode") },
    );
    this.refreshImageInputOptions("url");
    this.baseUrlInput.addEventListener("input", () => {
      this.refreshImageInputOptions();
    });
    const imageInputRow = inlineField(uiText("Image input"), this.imageInputSelect.el);

    const toolRoleImagesRow = document.createElement("div");
    toolRoleImagesRow.className = "setting-row-with-guidance";
    toolRoleImagesRow.append(
      switchRow(uiText("Send tool images directly to the model"), this.toolRoleImagesToggle),
      settingGuidance(
        "setting-tool-images-guidance",
        uiText("When on, the chat model sees images from Read Image and some Computer Use screenshots. When off, Read Image uses a vision model and returns its text description. Direct images require a model that accepts images in tool results."),
        this.toolRoleImagesToggle,
      ),
    );

    const rawEndpointRow = switchRow(uiText("Full endpoint URL"), this.rawEndpointToggle);

    const multimodalRow = switchRow(uiText("Supports multimodal"), this.multimodalToggle);

    const apiHeading = document.createElement("h5");
    apiHeading.className = "setting-llm-provider-advanced-title";
    apiHeading.textContent = uiText("API options");
    const apiOptions = document.createElement("section");
    apiOptions.className = "setting-llm-provider-advanced-group";
    apiOptions.append(
      apiHeading,
      inlineField(uiText("API protocol"), this.apiProtocolSelect.el),
      rawEndpointRow,
      this.responsesOptionsBlock,
    );
    const capabilitiesHeading = document.createElement("h5");
    capabilitiesHeading.className = "setting-llm-provider-advanced-title";
    capabilitiesHeading.textContent = uiText("Model capabilities");
    const capabilities = document.createElement("section");
    capabilities.className = "setting-llm-provider-advanced-group";
    capabilities.append(capabilitiesHeading, multimodalRow, imageInputRow, toolRoleImagesRow);
    const advancedSettings = document.createElement("details");
    advancedSettings.className = "setting-llm-provider-advanced";
    const advancedSummary = document.createElement("summary");
    advancedSummary.append(
      document.createTextNode(uiText("Advanced settings")),
      createOriginalIcon(ChevronRight, { size: 14 }),
    );
    const advancedBody = document.createElement("div");
    advancedBody.className = "setting-llm-provider-advanced-body";
    advancedBody.append(apiOptions, capabilities);
    advancedSettings.append(advancedSummary, advancedBody);

    this.apiKeyStatus = document.createElement("div");
    this.apiKeyInput = textInput("apiKey", {
      type: "password",
      placeholder: uiText("Enter API key"),
      autocomplete: "off",
    });
    this.apiKeyInput.id = "setting-llm-api-key";
    this.apiKeyInput.title = uiText("Paste API key — click Save to apply");
    const apiKeyField = createKeyField(uiText("API key"), this.apiKeyInput, this.apiKeyStatus);
    this.clearApiKeyButton = document.createElement("button");
    this.clearApiKeyButton.type = "button";
    this.clearApiKeyButton.className = "setting-btn";
    this.clearApiKeyButton.hidden = true;
    this.clearApiKeyButton.title = uiText("Clear saved API key");
    this.clearApiKeyButton.setAttribute("aria-label", this.clearApiKeyButton.title);
    this.clearApiKeyButton.append(createOriginalIcon(BrushCleaning, { size: 16 }));
    const keyControl = document.createElement("div");
    keyControl.className = "setting-llm-provider-key-control";
    keyControl.append(apiKeyField.control, this.clearApiKeyButton);
    const apiKeyBlock = document.createElement("div");
    apiKeyBlock.className = "setting-llm-provider-key";
    apiKeyBlock.append(apiKeyField.label, keyControl);

    this.detectProviderModelsButton = document.createElement("button");
    this.detectProviderModelsButton.type = "button";
    this.detectProviderModelsButton.className = "setting-btn";
    this.detectProviderModelsButton.title = uiText("Detect other models from this Base URL");
    this.detectProviderModelsButton.append(
      createLucideIcon(Search, { size: 14 }),
      document.createTextNode(uiText("Detect models")),
    );

    this.deleteProviderButton = document.createElement("button");
    this.deleteProviderButton.type = "button";
    this.deleteProviderButton.className = "setting-btn action-danger action-danger-list";
    this.deleteProviderButton.title = uiText("Delete profile");
    this.deleteProviderButton.append(
      createLucideIcon(Trash2, { size: 14 }),
      document.createTextNode(uiText(" Delete")),
    );

    this.saveProvidersButton = document.createElement("button");
    this.saveProvidersButton.type = "button";
    this.saveProvidersButton.className = "setting-btn action-primary";
    this.saveProvidersButton.textContent = uiText("Save");

    this.setDefaultProviderButton = document.createElement("button");
    this.setDefaultProviderButton.type = "button";
    this.setDefaultProviderButton.className = "setting-btn";
    this.setDefaultProviderButton.textContent = uiText("Set as default");
    this.setDefaultProviderButton.title =
      uiText("Use this profile for new tasks (does not change existing tasks)");

    const providerActions = document.createElement("div");
    providerActions.className = "setting-llm-provider-actions";
    providerActions.append(
      this.saveProvidersButton,
      this.setDefaultProviderButton,
      this.detectProviderModelsButton,
      this.deleteProviderButton,
    );
    editorHeader.append(this.providerTitle, providerActions);
    const detail = document.createElement("div");
    detail.className = "setting-llm-provider-detail";
    detail.append(
      fieldGrid(fieldRow(uiText("Name"), this.nameInput), fieldRow(uiText("Model ID"), modelIdWrap)),
      fieldRow(uiText("Base URL"), this.baseUrlInput),
      apiKeyBlock,
      advancedSettings,
    );
    this.providerEditor.append(editorHeader, detail);
    const providerMain = document.createElement("div");
    providerMain.className = "setting-llm-provider-main";
    providerMain.append(this.providerEditor, providers.status);
    providers.body.append(profilePane, providerMain);

    const vision = createCard(
      "vision",
      uiText("Vision"),
      uiText("Use a fallback model when the chat model cannot read images."),
    );

    this.visionProviderSelect = new AppDropdown(
      [{ value: "", label: uiText("None — vision disabled") }],
      "",
      { ariaLabel: uiText("Vision provider") },
    );
    vision.body.append(
      fieldRow(uiText("Provider"), this.visionProviderSelect.el),
    );

    const completion = createCard(
      createLucideIcon(Sparkles, { size: 20 }),
      uiText("Completion"),
      uiText("Model used for Dev Mode ghost text while you type."),
    );
    this.completionProviderSelect = new AppDropdown(
      [{ value: "", label: uiText("Default — new-task provider") }],
      "",
      { ariaLabel: uiText("Completion provider") },
    );
    completion.body.append(
      fieldRow(uiText("Provider"), this.completionProviderSelect.el),
    );

    const imageGen = createCard(
      "imagegen",
      uiText("ImageGen"),
      uiText("Manage image generation profiles and choose the active model."),
    );

    const imageGenListHeader = document.createElement("div");
    imageGenListHeader.className = "setting-provider-list-header";
    const imageGenListLabel = document.createElement("span");
    imageGenListLabel.className = "setting-field-label";
    imageGenListLabel.textContent = uiText("Profiles");
    this.addImageGenProviderButton = document.createElement("button");
    this.addImageGenProviderButton.type = "button";
    this.addImageGenProviderButton.className = "setting-btn setting-btn-icon";
    this.addImageGenProviderButton.setAttribute("aria-label", uiText("Add image profile"));
    this.addImageGenProviderButton.title = uiText("Add image profile");
    this.addImageGenProviderButton.append(createLucideIcon(Plus, { size: 14 }));
    imageGenListHeader.append(imageGenListLabel, this.addImageGenProviderButton);

    this.imageGenProviderListEl = document.createElement("div");
    this.imageGenProviderListEl.className = "setting-provider-list";
    this.imageGenProviderListEl.setAttribute("role", "listbox");

    this.imageGenNameInput = textInput("imageGenName", {
      placeholder: uiText("ImageGen"),
    });
    this.imageGenBaseUrlInput = textInput("imageGenBaseUrl", {
      placeholder: "https://open.bigmodel.cn/api/paas/v4",
    });
    this.imageGenModelIdInput = textInput("imageGenModelId", {
      placeholder: "cogview-4-250304",
    });
    this.imageGenApiProtocolSelect = new AppDropdown(
      [
        { value: "auto", label: uiText("Auto (from URL)") },
        { value: "openai_images", label: uiText("OpenAI Images") },
        { value: "gemini", label: uiText("Gemini") },
      ],
      "auto",
      { ariaLabel: uiText("API protocol") },
    );
    this.imageGenRawEndpointToggle = switchInput("imageGenRawEndpoint");

    this.imageGenWatermarkSelect = new AppDropdown(
      [
        { value: "default", label: uiText("Provider default") },
        { value: "on", label: uiText("On") },
        { value: "off", label: uiText("Off") },
      ],
      "default",
      { ariaLabel: uiText("Watermark") },
    );

    const imageGenWatermarkRow = inlineField(uiText("Watermark"), this.imageGenWatermarkSelect.el);

    this.imageGenImageInputSelect = new AppDropdown(
      [
        { value: "disabled", label: uiText("Disabled") },
        { value: "base64", label: uiText("Base64 (inline)") },
        { value: "url", label: uiText("Cloud Storage URL") },
      ],
      "disabled",
      { ariaLabel: uiText("Image input") },
    );

    const imageGenImageInputRow = inlineField(uiText("Image input"), this.imageGenImageInputSelect.el);

    this.imageGenOpenAiOptionsBlock = document.createElement("div");
    this.imageGenOpenAiOptionsBlock.className = "setting-imagegen-openai-options";
    this.imageGenOpenAiOptionsBlock.append(
      imageGenWatermarkRow,
      imageGenImageInputRow,
    );

    const imageGenRawEndpointRow = switchRow(uiText("Full endpoint URL"), this.imageGenRawEndpointToggle);
    const updateImageGenProtocol = (): void => this.refreshImageGenApiProtocol();
    this.imageGenBaseUrlInput.addEventListener("input", updateImageGenProtocol);
    this.imageGenModelIdInput.addEventListener("input", updateImageGenProtocol);
    this.imageGenApiProtocolSelect.addEventListener("change", updateImageGenProtocol);
    this.imageGenRawEndpointToggle.addEventListener("change", updateImageGenProtocol);
    this.imageGenApiKeyStatus = document.createElement("div");
    this.imageGenApiKeyInput = textInput("imageGenApiKey", {
      type: "password",
      placeholder: uiText("Paste API key — click Save to apply"),
      autocomplete: "off",
    });
    this.imageGenApiKeyInput.id = "setting-imagegen-api-key";

    const imageGenDetail = document.createElement("div");
    imageGenDetail.className = "setting-provider-detail";
    imageGenDetail.append(
      fieldGrid(fieldRow(uiText("Name"), this.imageGenNameInput), fieldRow(uiText("Model ID"), this.imageGenModelIdInput)),
      fieldRow(uiText("Base URL"), this.imageGenBaseUrlInput),
      inlineField(uiText("API protocol"), this.imageGenApiProtocolSelect.el),
      imageGenRawEndpointRow,
      this.imageGenOpenAiOptionsBlock,
    );
    const imageGenApiKeyBlock = document.createElement("div");
    imageGenApiKeyBlock.className = "setting-api-key-block";
    const imageGenKeyField = createKeyField(
      uiText("API key"),
      this.imageGenApiKeyInput,
      this.imageGenApiKeyStatus,
    );
    imageGenApiKeyBlock.append(imageGenKeyField.label, imageGenKeyField.control);
    imageGen.body.append(
      imageGenListHeader,
      this.imageGenProviderListEl,
      imageGenDetail,
      imageGenApiKeyBlock,
    );

    this.saveImageGenButton = document.createElement("button");
    this.saveImageGenButton.type = "button";
    this.saveImageGenButton.className = "setting-btn action-primary";
    this.saveImageGenButton.textContent = uiText("Save");

    this.setActiveImageGenProviderButton = document.createElement("button");
    this.setActiveImageGenProviderButton.type = "button";
    this.setActiveImageGenProviderButton.className = "setting-btn";
    this.setActiveImageGenProviderButton.textContent = uiText("Set as active");
    this.setActiveImageGenProviderButton.title =
      uiText("Use this profile for image generation");

    this.deleteImageGenProviderButton = document.createElement("button");
    this.deleteImageGenProviderButton.type = "button";
    this.deleteImageGenProviderButton.className = "setting-btn action-danger";
    this.deleteImageGenProviderButton.append(
      createLucideIcon(Trash2, { size: 14 }),
      document.createTextNode(uiText(" Delete")),
    );

    this.clearImageGenApiKeyButton = document.createElement("button");
    this.clearImageGenApiKeyButton.type = "button";
    this.clearImageGenApiKeyButton.className = "setting-btn action-danger";
    this.clearImageGenApiKeyButton.textContent = uiText("Clear key");

    const imageGenActions = document.createElement("div");
    imageGenActions.className = "setting-card-actions";
    imageGenActions.append(
      this.saveImageGenButton,
      this.setActiveImageGenProviderButton,
      this.deleteImageGenProviderButton,
      this.clearImageGenApiKeyButton,
    );
    imageGen.footer.prepend(imageGenActions);

    const objectStorage = createCard(
      "object-storage",
      uiText("Object Storage"),
      uiText("Use cloud object storage to send image attachments as links."),
    );

    const objectStorageProviders: { value: StorageProviderBrandKey; label: string }[] = [
      { value: "amazon", label: uiText("Amazon S3") },
      { value: "tencent", label: uiText("Tencent COS") },
      { value: "volcengine", label: uiText("Volcengine TOS") },
      { value: "azure", label: uiText("Azure Blob Storage") },
      { value: "gcs", label: uiText("Google Cloud Storage") },
      { value: "firebase", label: uiText("Firebase Storage") },
    ];
    this.objectStorageProviderSelect = new AppDropdown(
      objectStorageProviders.map(({ value, label }) => ({
        value,
        label,
        renderIcon: () => createStorageProviderBrandIcon(value),
      })),
      "amazon",
      { ariaLabel: uiText("Object storage provider") },
    );

    this.objectStorageProviderBrandIcon = document.createElement("span");
    this.objectStorageProviderBrandIcon.className =
      "setting-model-brand-icon";
    this.objectStorageProviderBrandIcon.setAttribute("aria-hidden", "true");
    const objectStorageProviderWrap = document.createElement("div");
    objectStorageProviderWrap.className = "setting-select-with-brand";
    objectStorageProviderWrap.append(
      this.objectStorageProviderBrandIcon,
      this.objectStorageProviderSelect.el,
    );

    this.objectStorageRegionInput = textInput("objectStorageRegion", {
      placeholder: uiText("us-east-1 / ap-guangzhou"),
    });
    this.objectStorageBucketInput = textInput("objectStorageBucket", {
      placeholder: uiText("my-bucket (COS: name-appid)"),
    });
    this.objectStorageAccessKeyIdInput = textInput(
      "objectStorageAccessKeyId",
      { placeholder: uiText("Access Key ID") },
    );
    this.objectStorageEndpointInput = textInput("objectStorageEndpoint", {
      placeholder: uiText("Optional — custom endpoint / CDN domain"),
    });
    this.objectStorageKeyPrefixInput = textInput("objectStorageKeyPrefix", {
      placeholder: "jellybot/",
    });

    this.objectStorageUrlModeSelect = new AppDropdown(
      [
        {
          value: "presigned",
          label: uiText("Presigned (7-day signed URLs, private bucket)"),
        },
        {
          value: "public",
          label: uiText("Public (permanent URLs, bucket needs public read)"),
        },
      ],
      "presigned",
      { ariaLabel: uiText("Object storage URL mode") },
    );

    this.objectStorageEnabledToggle = switchInput("objectStorageEnabled");
    this.objectStorageEnabledToggle.setAttribute("aria-label", uiText("Object storage enabled"));
    this.objectStorageEnabledToggle.title = uiText("Object storage enabled");
    objectStorage.header.append(this.objectStorageEnabledToggle);

    this.objectStorageSecretStatus = document.createElement("div");
    this.objectStorageSecretInput = textInput("objectStorageSecret", {
      type: "password",
      placeholder: uiText("Paste Secret Access Key — saved when you leave the field"),
      autocomplete: "off",
    });
    this.objectStorageSecretInput.id = "setting-object-storage-secret";

    this.objectStorageRegionRow = fieldRow(
      uiText("Region"),
      this.objectStorageRegionInput,
    );
    const objectStorageBucketRow = fieldRow(
      uiText("Bucket"),
      this.objectStorageBucketInput,
    );
    this.objectStorageBucketLabel = objectStorageBucketRow.querySelector(
      ".setting-field-label",
    ) as HTMLSpanElement;
    const objectStorageAccessKeyIdRow = fieldRow(
      uiText("Access Key ID"),
      this.objectStorageAccessKeyIdInput,
    );
    this.objectStorageAccessKeyIdLabel = objectStorageAccessKeyIdRow.querySelector(
      ".setting-field-label",
    ) as HTMLSpanElement;

    const objectStorageSecretField = createKeyField(
      uiText("Secret Access Key"),
      this.objectStorageSecretInput,
      this.objectStorageSecretStatus,
    );
    this.objectStorageSecretLabel = objectStorageSecretField.label;
    const objectStorageSecretColumn = document.createElement("div");
    objectStorageSecretColumn.className = "setting-field";
    objectStorageSecretColumn.append(
      objectStorageSecretField.label,
      objectStorageSecretField.control,
    );

    const objectStorageDetail = document.createElement("div");
    objectStorageDetail.className = "setting-provider-detail";
    objectStorageDetail.append(
      fieldGrid(
        fieldRow(uiText("Provider"), objectStorageProviderWrap),
        this.objectStorageRegionRow,
        objectStorageBucketRow,
        objectStorageAccessKeyIdRow,
        fieldRow(uiText("Endpoint"), this.objectStorageEndpointInput),
        fieldRow(uiText("Key prefix"), this.objectStorageKeyPrefixInput),
        fieldRow(uiText("URL mode"), this.objectStorageUrlModeSelect.el),
        objectStorageSecretColumn,
      ),
    );

    this.objectStorageProviderSelect.addEventListener("change", () => {
      this.syncObjectStorageProviderFields();
    });
    this.syncObjectStorageProviderFields();

    objectStorage.body.append(objectStorageDetail);

    this.objectStorageTestButton = document.createElement("button");
    this.objectStorageTestButton.type = "button";
    this.objectStorageTestButton.className = "setting-btn";
    this.objectStorageTestButton.textContent = uiText("Test connection");

    this.clearObjectStorageButton = document.createElement("button");
    this.clearObjectStorageButton.type = "button";
    this.clearObjectStorageButton.className = "setting-btn action-danger";
    this.clearObjectStorageButton.textContent = uiText("Clear config");

    this.clearObjectStorageSecretButton = document.createElement("button");
    this.clearObjectStorageSecretButton.type = "button";
    this.clearObjectStorageSecretButton.className = "setting-btn action-danger";
    this.clearObjectStorageSecretButton.textContent = uiText("Clear key");

    const objectStorageActions = document.createElement("div");
    objectStorageActions.className = "setting-card-actions";
    objectStorageActions.append(
      this.clearObjectStorageButton,
      this.clearObjectStorageSecretButton,
      this.objectStorageTestButton,
    );
    objectStorage.footer.prepend(objectStorageActions);

    const permissions = createCard(
      "composer",
      uiText("Composer defaults"),
      uiText("Choose defaults for permissions, self-learning, and new tasks."),
    );
    this.fullPermissionsToggle = switchInput("fullPermissionsDefault");

    const bypassRow = document.createElement("div");
    bypassRow.className = "setting-row-with-guidance";
    bypassRow.append(
      switchRow(uiText("Bypass permissions by default"), this.fullPermissionsToggle),
      settingGuidance(
        "setting-bypass-guidance",
        uiText("When enabled, level-1 tools (write / shell) start with Bypass permissions on. Level-2 tools still require approval."),
        this.fullPermissionsToggle,
      ),
    );

    this.autoSkillSummarizeToggle = switchInput("autoSkillSummarizeDefault");
    const selfLearningRow = document.createElement("div");
    selfLearningRow.className = "setting-row-with-guidance";
    selfLearningRow.append(
      switchRow(uiText("Self-learning by default"), this.autoSkillSummarizeToggle),
      settingGuidance(
        "setting-self-learning-guidance",
        uiText("When enabled, Self-learning starts on at app load: after eligible turns (with Bypass permissions on) the agent reviews and saves reusable skills. CoCo tasks follow this setting."),
        this.autoSkillSummarizeToggle,
      ),
    );

    this.newTaskInfiniteToggle = switchInput("composerInfinite");

    const infiniteRow = document.createElement("div");
    infiniteRow.className = "setting-row-with-guidance";
    infiniteRow.append(
      switchRow(uiText("New Task starts with Infinite"), this.newTaskInfiniteToggle),
      settingGuidance(
        "setting-infinite-guidance",
        uiText("When enabled, new task composers open with Infinite on — no round or token limits in any run mode."),
        this.newTaskInfiniteToggle,
      ),
    );

    this.newTaskReasoningSeg = new EffortSegView({
      onSelect: (level) => this.onReasoningEffortChange(level),
      ariaLabel: uiText("New Task default effort"),
    });

    const reasoningRow = document.createElement("div");
    reasoningRow.className = "setting-row-with-guidance";
    reasoningRow.append(
      inlineField(uiText("New Task starts with Effort"), this.newTaskReasoningSeg.root),
      settingGuidance(
        "setting-effort-guidance",
        uiText("Default dial level for new task composers. Available levels follow the active provider; tasks can retune their own dial and ⌘⇧M still toggles Infinite + MAX."),
        this.newTaskReasoningSeg.root,
      ),
    );

    this.autoDecideToggle = switchInput("autoDecideApprovals");
    this.autoDecideGuidance = settingGuidance(
      "setting-auto-decide-guidance",
      uiText("In Safe Mode the decision model approves or rejects confirmations for you, and only clearly safe actions run without a card."),
      this.autoDecideToggle,
    );
    const autoDecideRow = document.createElement("div");
    autoDecideRow.className = "setting-row-with-guidance";
    autoDecideRow.append(
      switchRow(
        uiText("Let the decision model approve for me"),
        this.autoDecideToggle,
      ),
      this.autoDecideGuidance,
    );

    this.autoDecideStrictnessSelect = new AppDropdown(
      [
        { value: "cautious", label: uiText("Cautious") },
        { value: "standard", label: uiText("Standard") },
        { value: "aggressive", label: uiText("Aggressive") },
      ],
      "standard",
      { ariaLabel: uiText("Auto-approval strictness") },
    );
    const autoDecideStrictnessRow = inlineField(
      uiText("Strictness"),
      this.autoDecideStrictnessSelect.el,
    );
    this.autoDecideToggle.addEventListener("change", () => this.syncBusy());

    this.autoApproveSkillUpdatesToggle = switchInput("autoApproveSkillUpdates");
    const autoApproveSkillRow = switchRow(
      uiText("Auto-apply skill updates"),
      this.autoApproveSkillUpdatesToggle,
    );

    permissions.body.append(
      bypassRow,
      selfLearningRow,
      autoApproveSkillRow,
      infiniteRow,
      reasoningRow,
    );

    const safety = createCard(
      "security",
      uiText("Shell Safe Mode"),
      uiText("Review risky shell commands and control access outside the workspace."),
    );

    this.shellSafetyToggle = switchInput("shellSafetyEnabled");
    const shellSafetyRow = document.createElement("div");
    shellSafetyRow.className = "setting-row-with-guidance";
    shellSafetyRow.append(
      switchRow(uiText("Enabled"), this.shellSafetyToggle),
      settingGuidance(
        "setting-shell-safety-guidance",
        uiText("Assesses every shell command before it runs. Turn off to run commands unchanged (not recommended)."),
        this.shellSafetyToggle,
      ),
    );

    this.shellSafetyPolicySelect = new AppDropdown(
      [
        { value: "ask", label: uiText("Ask before running") },
        { value: "block", label: uiText("Block outright") },
      ],
      "ask",
      { ariaLabel: uiText("Outside-workspace command policy") },
    );

    const shellSafetyPolicyRow = inlineField(uiText("Outside-workspace commands"), this.shellSafetyPolicySelect.el);

    safety.body.append(
      shellSafetyRow,
      shellSafetyPolicyRow,
      autoDecideRow,
      autoDecideStrictnessRow,
    );

    const agent = createCard(
      "agent",
      uiText("Agent"),
      uiText("Context limits, compaction, and environment injection."),
    );
    this.contextLimitInput = textInput("contextLimitTokens", {
      type: "number",
    });
    this.contextLimitInput.min = "1024";
    this.contextLimitInput.step = "1024";
    this.contextLimitInput.value = "128000";

    this.compactTriggerRatioInput = textInput("compactTriggerRatio", {
      type: "number",
    });
    this.compactTriggerRatioInput.min = "0.5";
    this.compactTriggerRatioInput.max = "0.95";
    this.compactTriggerRatioInput.step = "0.01";
    this.compactTriggerRatioInput.value = "0.55";

    this.iterationProtectRawIterationCountInput = textInput(
      "iterationProtectRawIterationCount",
      { type: "number" },
    );
    this.iterationProtectRawIterationCountInput.min = "1";
    this.iterationProtectRawIterationCountInput.step = "1";
    this.iterationProtectRawIterationCountInput.value = "20";

    this.iterationProtectTokenRatioInput = textInput("iterationProtectTokenRatio", {
      type: "number",
    });
    this.iterationProtectTokenRatioInput.min = "0.05";
    this.iterationProtectTokenRatioInput.max = "0.9";
    this.iterationProtectTokenRatioInput.step = "0.01";
    this.iterationProtectTokenRatioInput.value = "0.2";

    this.maxRoundsInput = textInput("maxModelIterations", { type: "number" });
    this.maxRoundsInput.min = "1";
    this.maxRoundsInput.step = "1";
    this.maxRoundsInput.value = "128";

    this.maxTurnTokensInput = textInput("maxTurnTokens", { type: "number" });
    this.maxTurnTokensInput.min = "1";
    this.maxTurnTokensInput.step = "1000";
    this.maxTurnTokensInput.value = "3000000";

    this.llmRequestTimeoutInput = textInput("llmRequestTimeout", {
      type: "number",
    });
    this.llmRequestTimeoutInput.min = "1";
    this.llmRequestTimeoutInput.max = "600";
    this.llmRequestTimeoutInput.step = "1";
    this.llmRequestTimeoutInput.value = "30";

    this.llmUserAgentNameInput = textInput("llmUserAgentName", {
      placeholder: LLM_USER_AGENT_APP_NAME,
      autocomplete: "off",
    });
    this.llmUserAgentNameInput.maxLength = LLM_USER_AGENT_NAME_MAX_LENGTH;
    this.llmUserAgentNameInput.value = LLM_USER_AGENT_APP_NAME;
    this.llmUserAgentPreview = document.createElement("p");
    this.llmUserAgentPreview.className = "setting-guidance setting-user-agent-preview";
    this.llmUserAgentPreview.id = "setting-user-agent-preview";
    this.llmUserAgentNameInput.setAttribute("aria-describedby", this.llmUserAgentPreview.id);
    this.llmUserAgentNameInput.addEventListener("input", () => this.refreshLlmUserAgentPreview());
    const userAgentBlock = document.createElement("div");
    userAgentBlock.className = "setting-row-with-guidance";
    userAgentBlock.append(
      fieldRow(uiText("User-Agent"), this.llmUserAgentNameInput),
      this.llmUserAgentPreview,
    );
    this.refreshLlmUserAgentPreview();

    this.envWorkspaceToggle = switchInput("envWorkspace");
    this.envWorkspaceToggle.checked = true;
    this.envWorkspaceToggle.setAttribute("aria-checked", "true");

    this.envTimezoneToggle = switchInput("envTimezone");
    this.envTimezoneToggle.checked = true;
    this.envTimezoneToggle.setAttribute("aria-checked", "true");

    this.envLocaleToggle = switchInput("envLocale");
    this.envLocaleToggle.checked = true;
    this.envLocaleToggle.setAttribute("aria-checked", "true");

    this.envLocationToggle = switchInput("envLocation");
    this.envLocationToggle.checked = true;
    this.envLocationToggle.setAttribute("aria-checked", "true");

    this.envRepositoryToggle = switchInput("envRepository");
    this.envRepositoryToggle.checked = true;
    this.envRepositoryToggle.setAttribute("aria-checked", "true");

    this.toolStatsEnabledToggle = switchInput("toolStatsEnabled");
    this.toolStatsEnabledToggle.checked = true;
    this.toolStatsEnabledToggle.setAttribute("aria-checked", "true");

    this.virtualCursorEnabledToggle = switchInput("virtualCursorEnabled");
    this.virtualCursorEnabledToggle.checked = true;
    this.virtualCursorEnabledToggle.setAttribute("aria-checked", "true");

    this.pointerTakeoverEnabledToggle = switchInput("pointerTakeoverEnabled");
    this.pointerTakeoverEnabledToggle.checked = false;
    syncSwitchAria(this.pointerTakeoverEnabledToggle);

    this.computerUseToolsIncludedToggle = switchInput("computerUseToolsIncluded");
    this.computerUseToolsIncludedToggle.checked = true;
    syncSwitchAria(this.computerUseToolsIncludedToggle);

    this.computerUseShortcutsEnabledToggle = switchInput("computerUseShortcutsEnabled");
    this.computerUseShortcutsEnabledToggle.checked = true;
    syncSwitchAria(this.computerUseShortcutsEnabledToggle);

    this.browserAutoSaveLoginsToggle = switchInput("browserAutoSaveLogins");
    this.browserAutoSaveLoginsToggle.checked = true;
    syncSwitchAria(this.browserAutoSaveLoginsToggle);

    const envSection = document.createElement("div");
    envSection.className = "setting-env-section";
    envSection.append(
      fieldLabel(uiText("Inject environment context")),
      switchRow(uiText("Workspace"), this.envWorkspaceToggle),
      switchRow(uiText("Timezone"), this.envTimezoneToggle),
      switchRow(uiText("Language & locale"), this.envLocaleToggle),
      switchRow(uiText("Location"), this.envLocationToggle),
      switchRow(uiText("Repository snapshot"), this.envRepositoryToggle),
    );

    const statsToggleRow = switchRow(uiText("Tool call stats"), this.toolStatsEnabledToggle);

    const computerUseBehavior = createCard(
      "computer-use-behavior",
      uiText("Behavior"),
      uiText("Configure tool availability, virtual pointer, auto shortcuts, and login capture."),
    );
    const computerUseBehaviorRows = document.createElement("div");
    computerUseBehaviorRows.className = "setting-mode-rows";
    computerUseBehaviorRows.append(
      switchRow(uiText("Include Computer Use tools by default"), this.computerUseToolsIncludedToggle),
      switchRow(uiText("Virtual cursor"), this.virtualCursorEnabledToggle),
      switchRow(uiText("Pause when I use the mouse"), this.pointerTakeoverEnabledToggle),
      switchRow(uiText("Auto shortcuts"), this.computerUseShortcutsEnabledToggle),
      switchRow(uiText("Auto-save logins"), this.browserAutoSaveLoginsToggle),
    );
    computerUseBehavior.body.append(computerUseBehaviorRows);

    const computerUseData = createCard(
      "computer-use-data",
      uiText("Saved data"),
      uiText("Inspect and clear saved logins, browsing history, and learned shortcuts."),
    );
    this.computerUseData = new ComputerUseDataPanel({
      onStatus: (message, tone) => this.setCardStatus("computer-use-data", message, tone),
    });
    computerUseData.body.append(this.computerUseData.root);
    const jev = createCard(
      "decision-model",
      uiText("Decision model"),
      uiText("Speed up OCR-based Computer Use and approval checks with a decision model (System One or Gemini Decisions)."),
    );
    this.jevModel = new JevModelSettingsView(jev);

    const shortcuts = this.buildShortcutsCard();
    const build = createCard(
      "build",
      uiText("Build"),
      uiText("Configure Unreal Engine precompilation and Live Coding."),
    );
    this.precompileToggle = switchInput("precompile");
    this.precompileToggle.checked = DEFAULT_DEV_MODE_PREFERENCES.precompile;
    syncSwitchAria(this.precompileToggle);
    const precompileRow = document.createElement("label");
    precompileRow.className = "setting-toggle-row";
    const precompileTitle = document.createElement("span");
    precompileTitle.className = "setting-field-label";
    precompileTitle.textContent = uiText("Precompile");
    precompileRow.title = uiText("Automatically build Unreal projects before Run or Debug");
    precompileRow.append(precompileTitle, this.precompileToggle);
    this.liveCodingToggle = switchInput("liveCoding");
    this.liveCodingToggle.checked = DEFAULT_DEV_MODE_PREFERENCES.liveCoding;
    syncSwitchAria(this.liveCodingToggle);
    const liveCodingRow = document.createElement("label");
    liveCodingRow.className = "setting-toggle-row";
    const liveCodingTitle = document.createElement("span");
    liveCodingTitle.className = "setting-field-label";
    liveCodingTitle.textContent = uiText("Live Coding");
    liveCodingRow.title =
      uiText("Compile C++ and patch the running Unreal Editor from the Debug panel. Off by default — Live Coding keeps a patch compiler resident in memory.");
    liveCodingRow.append(liveCodingTitle, this.liveCodingToggle);
    this.skipAssertsToggle = switchInput("skipAsserts");
    this.skipAssertsToggle.checked = DEFAULT_DEV_MODE_PREFERENCES.skipAsserts;
    syncSwitchAria(this.skipAssertsToggle);
    const skipAssertsRow = document.createElement("label");
    skipAssertsRow.className = "setting-toggle-row";
    const skipAssertsTitle = document.createElement("span");
    skipAssertsTitle.className = "setting-field-label";
    skipAssertsTitle.textContent = uiText("Skip asserts");
    skipAssertsRow.title =
      uiText("Automatically resume unowned debug-break traps and assertion stops while debugging.");
    skipAssertsRow.append(skipAssertsTitle, this.skipAssertsToggle);
    build.body.append(precompileRow, liveCodingRow, skipAssertsRow);

    const editor = createCard(
      "dev-mode",
      uiText("Editor"),
      uiText("Customize syntax highlighting, font, and size in Dev Mode."),
    );
    this.editorThemeSelect = new AppDropdown(
      Object.entries(DEV_MODE_SYNTAX_THEMES).map(([value, label]) => ({ value, label: uiText(label) })),
      DEFAULT_DEV_MODE_PREFERENCES.syntaxTheme,
      { ariaLabel: uiText("Syntax highlighting") },
    );
    const fontOptions = resolveDevModeFontOptions(DEFAULT_DEV_MODE_PREFERENCES.fontFamily);
    this.editorFontSelect = new AppDropdown(fontOptions, DEFAULT_DEV_MODE_PREFERENCES.fontFamily, {
      ariaLabel: uiText("Font family"),
    });
    this.editorFontOptionsSignature = fontOptions.map((option) => option.value).join("|");
    this.editorFontSizeInput = textInput("editorFontSize", { type: "number" });
    this.editorFontSizeInput.min = String(DEV_MODE_FONT_SIZE_MIN);
    this.editorFontSizeInput.max = String(DEV_MODE_FONT_SIZE_MAX);
    this.editorFontSizeInput.step = "0.5";
    this.editorFontSizeInput.value = String(DEFAULT_DEV_MODE_PREFERENCES.fontSize);
    const editorFonts = document.createElement("div");
    editorFonts.className = "setting-field-row setting-field-row-2";
    editorFonts.append(fieldRow(uiText("Font family"), this.editorFontSelect.el), fieldRow(uiText("Font size (px)"), this.editorFontSizeInput));
    this.editorPreview = document.createElement("pre");
    this.editorPreview.className = "setting-editor-preview";
    this.editorPreview.setAttribute("aria-label", uiText("Editor preview"));
    const code = document.createElement("code");
    const token = (kind: string, text: string): HTMLElement => {
      const span = document.createElement("span");
      span.dataset.token = kind;
      span.textContent = text;
      return span;
    };
    const keyword = (text: string): HTMLElement => token("keyword", text);
    const fn = (text: string): HTMLElement => token("function", text);
    const str = (text: string): HTMLElement => token("string", text);
    code.append(
      token("comment", "// Run the queued tasks."), "\n",
      keyword("class"), " ", fn("AgentClient"), " {\n",
      keyword("public"), ":\n",
      "  ", keyword("explicit"), " ", fn("AgentClient"), "(", keyword("const"), " std::string& name) : name_(name) {}\n",
      "\n",
      "  ", keyword("int"), " ", fn("Run"), "(", keyword("const"), " std::vector<int>& tasks) {\n",
      "    ", keyword("int"), " completed = ", token("number", "0"), ";\n",
      "    ", keyword("for"), " (", keyword("int"), " task : tasks) {\n",
      "      ", keyword("if"), " (task < ", token("number", "0"), ") ", keyword("continue"), ";\n",
      "      completed += ", fn("Execute"), "(task);\n",
      "    }\n",
      "    ", keyword("return"), " completed;\n",
      "  }\n",
      "\n",
      keyword("private"), ":\n",
      "  ", keyword("int"), " ", fn("Execute"), "(", keyword("int"), " task) { ", keyword("return"), " task * ", token("number", "2"), "; }\n",
      "  std::string name_;\n",
      "};\n",
      "\n",
      fn("AgentClient"), " client(", str('"Larry"'), ");\n",
      keyword("int"), " total = client.", fn("Run"), "({",
      token("number", "1"), ", ", token("number", "2"), ", ", token("number", "3"), "});",
    );
    this.editorPreview.append(code);
    editor.body.append(fieldRow(uiText("Syntax highlighting"), this.editorThemeSelect.el), editorFonts, this.editorPreview);
    this.editorThemeSelect.addEventListener("change", () => this.refreshEditorPreview());
    this.editorFontSelect.addEventListener("change", () => this.refreshEditorPreview());
    this.editorFontSizeInput.addEventListener("input", () => this.refreshEditorPreview());
    this.editorFontSizeInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") this.editorFontSizeInput.blur();
    });
    this.refreshEditorPreview();

    agent.body.append(
      userAgentBlock,
      fieldGrid(
        fieldRow(uiText("Context limit (tokens)"), this.contextLimitInput),
        fieldRow(uiText("Compact trigger ratio"), this.compactTriggerRatioInput),
        fieldRow(uiText("Protected newest iterations"), this.iterationProtectRawIterationCountInput),
        fieldRow(uiText("Protect token ratio"), this.iterationProtectTokenRatioInput),
        fieldRow(uiText("Max model iterations"), this.maxRoundsInput),
        fieldRow(uiText("Max turn tokens"), this.maxTurnTokensInput),
        fieldRow(uiText("Request timeout (s)"), this.llmRequestTimeoutInput),
        statsToggleRow,
      ),
      envSection,
    );

    const rules = createCard(
      "rules",
      uiText("Rules"),
      uiText("Standing instructions injected into the system prompt of every turn."),
    );
    this.rules = new RulesSettings();
    this.rules.onStatus = (message, kind) => this.setCardStatus("rules", message, kind);
    rules.card.querySelector(".setting-card-header")!.append(this.rules.addButton);
    rules.body.append(this.rules.root);

    const hooksCard = createCard(
      "hooks",
      uiText("Hooks"),
      uiText("Claude Code-compatible lifecycle hooks for tool guards, automation, and verification."),
    );
    this.hooks = new HooksSettings();
    this.hooks.onStatus = (message, kind) => this.setCardStatus("hooks", message, kind);
    hooksCard.card.querySelector(".setting-card-header")!.append(this.hooks.addButton);
    hooksCard.body.append(this.hooks.root);

    const user = createCard(
      "memory",
      "USER.md",
      uiText("Manage personal preferences and project references shared across tasks."),
    );
    this.userMemoryAutoExtractToggle = switchInput("userMemoryAutoExtract");
    this.userMemoryAutoExtractToggle.checked = true;
    this.userMemoryAutoExtractToggle.setAttribute("aria-checked", "true");
    const memoryToggleRow = switchRow(uiText("Auto-update after each turn"), this.userMemoryAutoExtractToggle);
    this.userMemoryProfileInput = document.createElement("textarea");
    this.userMemoryProfileInput.className = "setting-input setting-textarea";
    this.userMemoryProfileInput.name = "userMemoryProfile";
    this.userMemoryProfileInput.spellcheck = true;
    this.userMemoryProfileInput.placeholder =
      uiText("Preferences, identity, Projects index (name — path), and other stable facts about you…");
    this.resetUserPromptButton = document.createElement("button");
    this.resetUserPromptButton.type = "button";
    this.resetUserPromptButton.className = "setting-btn setting-btn-ghost action-danger";
    this.resetUserPromptButton.textContent = uiText("Reset to default");
    user.body.append(
      memoryToggleRow,
      fieldRow(uiText("Profile"), this.userMemoryProfileInput),
    );
    this.clearMemoryButton = document.createElement("button");
    this.clearMemoryButton.type = "button";
    this.clearMemoryButton.className = "setting-btn action-danger";
    this.clearMemoryButton.textContent = uiText("Clear");
    const memoryActions = document.createElement("div");
    memoryActions.className = "setting-card-actions";
    memoryActions.append(this.resetUserPromptButton, this.clearMemoryButton);
    user.footer.prepend(memoryActions);

    const knowledge = createCard(
      "knowledge",
      uiText("Knowledge"),
      uiText("Browse built-in and custom knowledge documents."),
    );
    this.knowledge = new KnowledgeSettingsView(knowledge);

    const storage = createCard(
      "storage",
      uiText("Storage"),
      uiText("Review and clean up logs, caches, backups, and temporary files."),
    );

    const storageUsage = document.createElement("div");
    storageUsage.className = "setting-storage-usage";

    const storageTotalRow = document.createElement("div");
    storageTotalRow.className = "setting-storage-total";
    const storageTotalLabel = document.createElement("span");
    storageTotalLabel.className = "setting-storage-total-label";
    storageTotalLabel.textContent = uiText("Total");
    this.storageTotalValue = document.createElement("span");
    this.storageTotalValue.className = "setting-storage-total-value";
    this.storageTotalValue.textContent = "—";
    storageTotalRow.append(storageTotalLabel, this.storageTotalValue);

    const storageBar = document.createElement("div");
    storageBar.className = "setting-storage-bar";
    storageBar.setAttribute("aria-hidden", "true");

    const storageLegend = document.createElement("ul");
    storageLegend.className = "setting-storage-legend";

    const addUsageRow = (key: Exclude<keyof StorageUsage, "totalBytes">, label: string): void => {
      const row = document.createElement("li");
      row.className = "setting-storage-item";

      const swatch = document.createElement("span");
      swatch.className = "setting-storage-swatch";
      swatch.setAttribute("aria-hidden", "true");

      const name = document.createElement("span");
      name.className = "setting-storage-label";
      name.textContent = label;

      const files = document.createElement("span");
      files.className = "setting-storage-files";
      files.textContent = "—";
      const value = document.createElement("span");
      value.className = "setting-storage-size";
      value.textContent = "—";
      const share = document.createElement("span");
      share.className = "setting-storage-share";
      share.textContent = "—";

      row.append(swatch, name, files, value, share);
      storageLegend.append(row);

      const segment = document.createElement("span");
      segment.className = "setting-storage-segment";
      storageBar.append(segment);

      this.storageUsageRows.push({ key, segment, swatch, files, value, share });
    };
    addUsageRow("logs", uiText("Logs"));
    addUsageRow("caches", uiText("Caches"));
    addUsageRow("backup", uiText("Backups"));
    addUsageRow("tmp", uiText("Temp"));
    storageUsage.append(storageTotalRow, storageBar, storageLegend);
    storage.body.append(storageUsage);

    this.cleanupButton = document.createElement("button");
    this.cleanupButton.type = "button";
    this.cleanupButton.className = "setting-btn action-danger";
    this.cleanupButton.append(
      createLucideIcon(Trash2, { size: 14 }),
      document.createTextNode(uiText(" Clean up…")),
    );
    const storageActions = document.createElement("div");
    storageActions.className = "setting-card-actions";
    storageActions.append(this.cleanupButton);
    storage.footer.prepend(storageActions);

    const backup = createCard(
      "backup",
      uiText("Backup"),
      uiText("Export an encrypted backup or restore settings from a file."),
    );

    this.backupProgressBar = document.createElement("div");
    this.backupProgressBar.className = "setting-backup-progress";
    this.backupProgressBar.hidden = true;
    backup.body.append(this.backupProgressBar);

    this.backupImportTitle = document.createElement("h3");
    this.backupImportTitle.className = "setting-backup-group-title";
    this.backupImportTitle.textContent = uiText("Import");
    this.backupImportTitle.hidden = true;
    backup.body.append(this.backupImportTitle);

    this.backupSummaryBox = document.createElement("div");
    this.backupSummaryBox.className = "setting-backup-summary";
    this.backupSummaryBox.hidden = true;
    this.backupSummaryPath = document.createElement("p");
    this.backupSummaryPath.className = "setting-backup-summary-path";
    this.backupSummarySections = document.createElement("p");
    this.backupSummarySections.className = "setting-backup-summary-sections";
    this.backupSummaryMeta = document.createElement("p");
    this.backupSummaryMeta.className = "setting-backup-summary-meta";
    this.backupSummaryBox.append(
      this.backupSummaryPath,
      this.backupSummarySections,
      this.backupSummaryMeta,
    );
    backup.body.append(this.backupSummaryBox);

    this.applyBackupButton = document.createElement("button");
    this.applyBackupButton.type = "button";
    this.applyBackupButton.className = "setting-btn setting-btn-primary action-primary";
    this.applyBackupButton.hidden = true;
    this.applyBackupButton.append(
      createLucideIcon(ArchiveRestore, { size: 14 }),
      document.createTextNode(uiText(" Apply backup")),
    );

    this.exportBackupButton = document.createElement("button");
    this.exportBackupButton.type = "button";
    this.exportBackupButton.className = "setting-btn";
    this.exportBackupButton.append(
      createLucideIcon(FileDown, { size: 14 }),
      document.createTextNode(uiText(" Export backup…")),
    );

    this.chooseBackupButton = document.createElement("button");
    this.chooseBackupButton.type = "button";
    this.chooseBackupButton.className = "setting-btn";
    this.chooseBackupButton.append(
      createOriginalIcon(FolderOpen, { size: 14 }),
      document.createTextNode(uiText(" Choose backup file…")),
    );

    const backupActions = document.createElement("div");
    backupActions.className = "setting-card-actions";
    backupActions.append(
      this.exportBackupButton,
      this.chooseBackupButton,
      this.applyBackupButton,
    );
    backup.body.append(backupActions);

    const remoteCard = this.buildRemoteCard();

    const updateCard = this.buildUpdateCard();

    const coco = createCocoSettingsPanels();
    const cliAgentsCard = createCard(
      "cli-agents",
      uiText("CLI Agents"),
      uiText("Connect local Antigravity, Cursor, and Codex CLIs via ACP. Ready agents appear in the sidebar."),
    );
    const cliSharedMemoryCard = createCard(
      "memory",
      uiText("Shared Memory"),
      uiText("Expose Larry's project memory and history to connected CLI agents over local MCP."),
    );
    bindCliAgentsSettingsBodies({
      cliBody: cliAgentsCard.body,
      memoryBody: cliSharedMemoryCard.body,
    });
    this.statusByCard = {
      coco: document.createElement("span"),
      "coco-wake": coco.wake.status,
      "cli-agents": cliAgentsCard.status,
      "cli-shared-memory": cliSharedMemoryCard.status,
      providers: providers.status,
      vision: vision.status,
      completion: completion.status,
      imagegen: imageGen.status,
      objectstorage: objectStorage.status,
      permissions: permissions.status,
      safety: safety.status,
      agent: agent.status,
      rules: rules.status,
      hooks: hooksCard.status,
      "computer-use-behavior": computerUseBehavior.status,
      "computer-use-data": computerUseData.status,
      jev: jev.status,
      shortcuts: shortcuts.status,
      build: build.status,
      editor: editor.status,
      remote: remoteCard.status,
      update: updateCard.status,
      appearance: appearance.status,
      "sidebar-nav": this.sidebarNavCard.status,
      user: user.status,
      knowledge: knowledge.status,
      storage: storage.status,
      backup: backup.status,
    };

    this.root.append(header, createCategoryLayout({
      coco: coco.main,
      "coco-wake": coco.wake.card,
      "cli-agents": cliAgentsCard.card,
      "cli-shared-memory": cliSharedMemoryCard.card,
      appearance: appearance.card,
      "sidebar-nav": this.sidebarNavCard.card,
      providers: providers.card,
      vision: vision.card,
      completion: completion.card,
      imagegen: imageGen.card,
      objectstorage: objectStorage.card,
      permissions: permissions.card,
      safety: safety.card,
      agent: agent.card,
      rules: rules.card,
      hooks: hooksCard.card,
      "computer-use-behavior": computerUseBehavior.card,
      "computer-use-data": computerUseData.card,
      jev: jev.card,
      shortcuts: shortcuts.card,
      build: build.card,
      editor: editor.card,
      remote: remoteCard.card,
      update: updateCard.card,
      user: user.card,
      knowledge: knowledge.card,
      storage: storage.card,
      backup: backup.card,
    }, initialCategory));
  }

  private buildShortcutsCard(): ReturnType<typeof createCard> {
    const shortcuts = createCard(
      "keyboard-shortcuts",
      uiText("Keyboard shortcuts"),
      uiText("Click a shortcut to change it."),
    );
    shortcuts.header.append(this.shortcuts.platformMenu.el);
    shortcuts.body.append(this.shortcuts.rows);
    return shortcuts;
  }

  getDevModeValues(): DevModePreferences {
    return normalizeDevModePreferences({
      precompile: this.precompileToggle.checked,
      liveCoding: this.liveCodingToggle.checked,
      skipAsserts: this.skipAssertsToggle.checked,
      syntaxTheme: this.editorThemeSelect.value,
      fontFamily: this.editorFontSelect.value,
      fontSize: this.editorFontSizeInput.value.trim() ? Number(this.editorFontSizeInput.value) : undefined,
    });
  }

  setModeControlsEnabled(enabled: boolean): void {
    this.modeControlsEnabled = enabled;
    this.syncModeControls();
  }

  private syncModeControls(): void {
    this.shortcuts.setEnabled(this.modeControlsEnabled);
    const behaviorDisabled = !this.modeControlsEnabled || this.busyCard === "computer-use-behavior";
    this.virtualCursorEnabledToggle.disabled = behaviorDisabled;
    this.pointerTakeoverEnabledToggle.disabled = behaviorDisabled;
    this.computerUseToolsIncludedToggle.disabled = behaviorDisabled;
    this.computerUseShortcutsEnabledToggle.disabled = behaviorDisabled;
    this.browserAutoSaveLoginsToggle.disabled = behaviorDisabled;
    this.computerUseData.setControlsEnabled(this.modeControlsEnabled && this.busyCard !== "computer-use-data");
    this.precompileToggle.disabled = !this.modeControlsEnabled;
    this.liveCodingToggle.disabled = !this.modeControlsEnabled;
    this.skipAssertsToggle.disabled = !this.modeControlsEnabled;
    this.editorThemeSelect.disabled = !this.modeControlsEnabled;
    this.editorFontSelect.disabled = !this.modeControlsEnabled;
    this.editorFontSizeInput.disabled = !this.modeControlsEnabled;
  }

  syncEditorFontOptions(current: DevModePreferences["fontFamily"]): void {
    const options = resolveDevModeFontOptions(current);
    const signature = options.map((option) => option.value).join("|");
    if (signature === this.editorFontOptionsSignature) {
      this.editorFontSelect.value = current;
      return;
    }
    this.editorFontOptionsSignature = signature;
    this.editorFontSelect.update(options, current);
  }

  refreshEditorPreview(): void {
    const values = this.getDevModeValues();
    const { colors } = DEV_MODE_EDITOR_PALETTES[getDevModeEditorPalette(values.syntaxTheme)];
    const font = getDevModeEditorFont(values);
    this.editorPreview.style.fontFamily = font.fontFamily;
    this.editorPreview.style.fontSize = `${font.fontSize}px`;
    for (const name of ["background", "text", "keyword", "function", "string", "comment", "number"] as const) {
      this.editorPreview.style.setProperty(`--editor-preview-${name}`, colors[name]);
    }
  }

  private buildRemoteCard(): { card: HTMLElement; status: HTMLElement } {
    const { card, body, status } = createCard(
      "remote-control",
      uiText("Remote Control"),
      uiText("Connect this device to Relay for browser access and memory sync."),
    );

    const enableToggle = switchInput("remoteEnabled");
    const toggleRow = switchRow(uiText("Enable Remote"), enableToggle);

    const serverUrlInput = textInput("remoteServerUrl", {
      placeholder: "https://your-relay-host",
      autocomplete: "off",
    });

    const apiKeyInput = textInput("remoteApiKey", {
      type: "password",
      placeholder: uiText("jbr_… (saved securely)"),
      autocomplete: "off",
    });
    const keyRevealBtn = document.createElement("button");
    keyRevealBtn.type = "button";
    keyRevealBtn.className = "setting-btn setting-btn-icon";
    keyRevealBtn.title = uiText("Reveal");
    keyRevealBtn.setAttribute("aria-pressed", "false");
    keyRevealBtn.append(createLucideIcon(Eye, { size: 14 }));
    keyRevealBtn.addEventListener("click", () => {
      apiKeyInput.type = apiKeyInput.type === "password" ? "text" : "password";
      keyRevealBtn.setAttribute("aria-pressed", String(apiKeyInput.type === "text"));
    });
    const keyWrap = document.createElement("div");
    keyWrap.className = "setting-input-action";
    keyWrap.append(apiKeyInput, keyRevealBtn);

    const deviceNameInput = textInput("remoteDeviceName", {
      placeholder: uiText("Device name shown in the web console"),
      autocomplete: "off",
    });
    const regenerateIdBtn = document.createElement("button");
    regenerateIdBtn.type = "button";
    regenerateIdBtn.className = "setting-btn setting-btn-icon";
    regenerateIdBtn.title = uiText("Regenerate Device ID — fresh identity for this install");
    regenerateIdBtn.setAttribute("aria-label", uiText("Regenerate Device ID"));
    regenerateIdBtn.append(createOriginalIcon(Fingerprint, { size: 14 }));
    const nameWrap = document.createElement("div");
    nameWrap.className = "setting-input-action";
    nameWrap.append(deviceNameInput, regenerateIdBtn);

    const modeSelect = new AppDropdown(
      [
        { value: "readonly", label: uiText("Read-only — web can view tasks") },
        { value: "full", label: uiText("Full control — web can send messages") },
      ],
      "readonly",
      { ariaLabel: uiText("Control mode") },
    );
    const pushSelect = new AppDropdown(
      [
        { value: "all", label: uiText("All tasks") },
        { value: "active", label: uiText("Active task only") },
        { value: "off", label: uiText("Off — pull on demand") },
      ],
      "all",
      { ariaLabel: uiText("Push activity") },
    );

    const connectionFields = fieldGrid(
      fieldRow(uiText("API Key"), keyWrap),
      fieldRow(uiText("Device Name"), nameWrap),
      fieldRow(uiText("Control Mode"), modeSelect.el),
      fieldRow(uiText("Push Activity"), pushSelect.el),
    );

    const connLine = document.createElement("div");
    connLine.className = "setting-remote-status";
    connLine.textContent = uiText("Loading…");

    const msToggle = switchInput("memorySyncEnabled");
    const msToggleRow = switchRow(uiText("Memory Sync"), msToggle);

    const msCheck = (name: string, label: string): HTMLElement => {
      const row = document.createElement("label");
      row.className = "setting-check-row";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.name = name;
      input.className = "setting-check";
      const copy = document.createElement("span");
      copy.className = "setting-check-copy";
      copy.append(Object.assign(document.createElement("span"), { textContent: label }));
      row.append(input, copy);
      row.dataset.name = name;
      return row;
    };
    const msArchiveRow = msCheck("memorySyncArchive", uiText("Task archive"));
    const msDocsRow = msCheck("memorySyncDocs", uiText("Project docs"));

    const msSyncBtn = document.createElement("button");
    msSyncBtn.type = "button";
    msSyncBtn.className = "setting-btn";
    msSyncBtn.textContent = uiText("Sync now");
    const msResyncBtn = document.createElement("button");
    msResyncBtn.type = "button";
    msResyncBtn.className = "setting-btn";
    msResyncBtn.textContent = uiText("Full resync");
    const msBtnRow = document.createElement("div");
    msBtnRow.className = "setting-card-actions";
    msBtnRow.append(msSyncBtn, msResyncBtn);

    const msStatusLine = document.createElement("div");
    msStatusLine.className = "setting-remote-status";
    msStatusLine.textContent = uiText("Memory sync off");
    const msSection = document.createElement("div");
    msSection.className = "setting-memory-sync";
    msSection.append(msToggleRow, fieldGrid(msArchiveRow, msDocsRow), msStatusLine, msBtnRow);

    const formatMsStatus = (
      snap: { lastRunAt: number | null; lastResult: string | null; lastError: string | null; pushed: number; inserted: number; updated: number; cursor: number; pendingPush: number },
    ): string => {
      if (!msToggle.checked) return uiText("Memory sync off");
      if (!snap.lastRunAt) return uiText("Not synced yet · {pendingPush} pending", { pendingPush: snap.pendingPush });
      const when = new Date(snap.lastRunAt).toLocaleTimeString();
      if (snap.lastResult === "error") {
        return `${uiText("Last sync")} ${when} ${uiText("failed —")} ${snap.lastError ?? "unknown error"}`;
      }
      if (snap.lastResult === "off") return uiText("Sync disabled at {when}", { when: when });
      return uiText("Synced {when} · pushed {pushed} · merged {value} · {pendingPush} pending", { when: when, pushed: snap.pushed, value: snap.inserted + snap.updated, pendingPush: snap.pendingPush });
    };
    const refreshMsStatus = async (): Promise<void> => {
      try {
        const { status: snap } = await window.jellybot!.getMemorySyncStatus();
        msStatusLine.textContent = formatMsStatus(snap);
      } catch {
        msStatusLine.textContent = uiText("Memory sync status unavailable");
      }
    };
    const persistMs = async (
      patch: { enabled?: boolean; sessionArchive?: boolean; projectDocs?: boolean },
      enabled: boolean,
      sessionArchive: boolean,
      projectDocs: boolean,
    ): Promise<void> => {
      msSyncBtn.disabled = true;
      try {
        const { config } = await window.jellybot!.setRemoteConfig({
          memorySync: {
            enabled,
            sessionArchive,
            projectDocs,
            ...patch,
          },
        });
        this.remoteConfigCache = config;
        msSyncBtn.disabled = !(config.enabled && config.memorySync?.enabled);
        await refreshMsStatus();
      } catch (err) {
        msStatusLine.textContent = err instanceof Error ? err.message : uiText("Save failed");
      } finally {
        msSyncBtn.disabled = false;
        updateActionButtons();
        void refreshMsStatus();
      }
    };
    const msArchiveInput = msArchiveRow.querySelector("input") as HTMLInputElement;
    const msDocsInput = msDocsRow.querySelector("input") as HTMLInputElement;
    msToggle.addEventListener("change", () => {
      void persistMs({ enabled: msToggle.checked }, msToggle.checked, msArchiveInput.checked, msDocsInput.checked);
    });
    msArchiveInput.addEventListener("change", () => {
      void persistMs({ sessionArchive: msArchiveInput.checked }, msToggle.checked, msArchiveInput.checked, msDocsInput.checked);
    });
    msDocsInput.addEventListener("change", () => {
      void persistMs({ projectDocs: msDocsInput.checked }, msToggle.checked, msArchiveInput.checked, msDocsInput.checked);
    });
    msSyncBtn.addEventListener("click", async () => {
      msSyncBtn.disabled = true;
      msStatusLine.textContent = uiText("Syncing…");
      try {
        const { outcome, status: snap } = await window.jellybot!.syncMemoryNow();
        if (outcome.kind === "error") {
          msStatusLine.textContent = `${uiText("Sync failed —")} ${outcome.reason ?? "unknown error"}`;
        } else if (outcome.kind === "off") {
          msStatusLine.textContent = uiText("Memory sync is off");
        } else {
          msStatusLine.textContent =
            uiText("Synced · pushed {pushed} · merged {value} · {pendingPush} pending", { pushed: outcome.pushed, value: outcome.inserted + outcome.updated, pendingPush: snap.pendingPush });
        }
      } catch (err) {
        msStatusLine.textContent = err instanceof Error ? err.message : uiText("Sync failed");
      } finally {
        msSyncBtn.disabled = false;
      }
    });
    msResyncBtn.addEventListener("click", async () => {
      msResyncBtn.disabled = true;
      msStatusLine.textContent = uiText("Full resync…");
      try {
        const { outcome } = await window.jellybot!.fullResyncMemory();
        msStatusLine.textContent =
          outcome.kind === "error"
            ? `${uiText("Resync failed —")} ${outcome.reason ?? "unknown error"}`
            : uiText("Resynced · pushed {pushed} · merged {value}", { pushed: outcome.pushed, value: outcome.inserted + outcome.updated });
      } catch (err) {
        msStatusLine.textContent = err instanceof Error ? err.message : uiText("Resync failed");
      } finally {
        msResyncBtn.disabled = false;
      }
    });
    void refreshMsStatus();

    body.append(
      toggleRow,
      fieldRow(uiText("Server URL"), serverUrlInput),
      connectionFields,
      connLine,
    );

    const actions = document.createElement("div");
    actions.className = "setting-card-actions";
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "setting-btn setting-btn-primary action-primary";
    saveBtn.textContent = uiText("Save & Connect");
    const reconnectBtn = document.createElement("button");
    reconnectBtn.type = "button";
    reconnectBtn.className = "setting-btn";
    reconnectBtn.title = uiText("Reconnect");
    reconnectBtn.append(createLucideIcon(RefreshCw, { size: 14 }), document.createTextNode(uiText("Reconnect")));
    actions.append(reconnectBtn, saveBtn);
    body.append(actions, status, msSection);

    this.remoteEnableToggle = enableToggle;
    this.remoteServerUrlInput = serverUrlInput;
    this.remoteApiKeyInput = apiKeyInput;
    this.remoteDeviceNameInput = deviceNameInput;
    this.remoteModeSelect = modeSelect;
    this.remotePushSelect = pushSelect;
    this.remoteConnStatusLine = connLine;

    const updateActionButtons = (): void => {
      const on = enableToggle.checked;
      reconnectBtn.disabled = !on;
      saveBtn.textContent = on ? uiText("Save & Connect") : uiText("Save");
    };
    this.remoteSyncActionButtons = updateActionButtons;

    let statusTimer: number | undefined;
    const showStatus = (text: string, hideAfterMs?: number): void => {
      window.clearTimeout(statusTimer);
      statusTimer = undefined;
      status.textContent = text;
      status.hidden = false;
      if (hideAfterMs === undefined) return;
      statusTimer = window.setTimeout(() => {
        statusTimer = undefined;
        status.hidden = true;
      }, hideAfterMs);
    };

    const applyEnabled = async (checked: boolean): Promise<void> => {
      enableToggle.disabled = true;
      try {
        const { config } = await window.jellybot!.setRemoteConfig({ enabled: checked });
        this.remoteConfigCache = config;
        const { status: current } = await window.jellybot!.getRemoteStatus();
        this.setRemoteStatusLine(current, undefined, config.enabled);
      } catch (err) {
        enableToggle.checked = !checked;
        syncSwitchAria(enableToggle);
        showStatus(err instanceof Error ? err.message : uiText("Failed to apply"), 2500);
      } finally {
        enableToggle.disabled = false;
        updateActionButtons();
      }
    };

    const save = async (): Promise<void> => {
      saveBtn.disabled = true;
      saveBtn.setAttribute("aria-busy", "true");
      try {
        const patch: Partial<RemoteRelayConfig> = {
          enabled: enableToggle.checked,
          serverUrl: serverUrlInput.value.trim(),
          deviceName: deviceNameInput.value.trim(),
          mode: modeSelect.value as "readonly" | "full",
          pushActivity: pushSelect.value as "all" | "active" | "off",
        };
        const { config } = await window.jellybot!.setRemoteConfig(patch);
        this.remoteConfigCache = config;
        const key = apiKeyInput.value.trim();
        if (key) {
          await window.jellybot!.saveRemoteKey(key);
          apiKeyInput.value = "";
          apiKeyInput.placeholder = uiText("jbr_… (saved securely)");
        }
        const { status: current } = await window.jellybot!.getRemoteStatus();
        this.setRemoteStatusLine(current, undefined, config.enabled);
        showStatus(uiText("Saved"), 2000);
      } catch (err) {
        showStatus(err instanceof Error ? err.message : uiText("Save failed"));
      } finally {
        saveBtn.disabled = false;
        saveBtn.setAttribute("aria-busy", "false");
        updateActionButtons();
      }
    };
    saveBtn.addEventListener("click", () => void save());
    reconnectBtn.addEventListener("click", () => void save());
    regenerateIdBtn.addEventListener("click", async () => {
      regenerateIdBtn.disabled = true;
      regenerateIdBtn.setAttribute("aria-busy", "true");
      try {
        const { config } = await window.jellybot!.regenerateRemoteDeviceId();
        this.remoteConfigCache = config;
        const { status: current } = await window.jellybot!.getRemoteStatus();
        this.setRemoteStatusLine(current, undefined, config.enabled);
        showStatus(uiText("Device ID regenerated"), 2500);
      } catch (err) {
        showStatus(err instanceof Error ? err.message : uiText("Failed to regenerate"));
      } finally {
        regenerateIdBtn.disabled = false;
        regenerateIdBtn.setAttribute("aria-busy", "false");
      }
    });
    enableToggle.addEventListener("change", () => void applyEnabled(enableToggle.checked));
    updateActionButtons();

    void this.populateRemoteCard();

    return { card, status };
  }

  private async populateRemoteCard(): Promise<void> {
    try {
      const { config, hasKey } = await window.jellybot!.getRemoteConfig();
      this.remoteConfigCache = config;
      this.remoteEnableToggle.checked = config.enabled;
      syncSwitchAria(this.remoteEnableToggle);
      this.remoteSyncActionButtons?.();
      this.remoteServerUrlInput.value = config.serverUrl;
      this.remoteDeviceNameInput.value = config.deviceName;
      this.remoteModeSelect.value = config.mode;
      this.remotePushSelect.value = config.pushActivity;
      this.remoteApiKeyInput.placeholder = hasKey
        ? uiText("jbr_… (saved securely)")
        : uiText("jbr_… (not set)");
      const ms = config.memorySync ?? { enabled: false, sessionArchive: false, projectDocs: false };
      const msToggle = this.root.querySelector('input[name="memorySyncEnabled"]') as HTMLInputElement | null;
      const msArchive = this.root.querySelector('input[name="memorySyncArchive"]') as HTMLInputElement | null;
      const msDocs = this.root.querySelector('input[name="memorySyncDocs"]') as HTMLInputElement | null;
      if (msToggle) {
        msToggle.checked = ms.enabled;
        syncSwitchAria(msToggle);
      }
      if (msArchive) msArchive.checked = ms.sessionArchive;
      if (msDocs) msDocs.checked = ms.projectDocs;
      try {
        const { status: snap } = await window.jellybot!.getMemorySyncStatus();
        const line = this.root.querySelector<HTMLElement>(".setting-memory-sync .setting-remote-status");
        if (line) {
          line.textContent = ms.enabled
            ? snap.lastRunAt
              ? snap.lastResult === "error"
                ? `${uiText("Last sync")} ${new Date(snap.lastRunAt).toLocaleTimeString()} ${uiText("failed —")} ${snap.lastError ?? "unknown error"}`
                : uiText("Synced {value} · pushed {pushed} · merged {value2} · {pendingPush} pending", { value: new Date(snap.lastRunAt).toLocaleTimeString(), pushed: snap.pushed, value2: snap.inserted + snap.updated, pendingPush: snap.pendingPush })
              : uiText("Not synced yet · {pendingPush} pending", { pendingPush: snap.pendingPush })
            : uiText("Memory sync off");
        }
      } catch {  }
      const { status } = await window.jellybot!.getRemoteStatus();
      this.setRemoteStatusLine(status, undefined, config.enabled);
    } catch {
      this.remoteConnStatusLine.textContent = uiText("Remote unavailable");
    }
    if (this.remoteStatusUnsubscribe) this.remoteStatusUnsubscribe();
    this.remoteStatusUnsubscribe = window
      .jellybot!.onRemoteStatus(({ status, detail }) => {
        this.setRemoteStatusLine(status, detail, this.remoteEnableToggle.checked);
      });
  }

  private buildUpdateCard(): { card: HTMLElement; status: HTMLElement } {
    const { card, body, footer, status } = createCard(
      "update",
      uiText("Update"),
      uiText("Check for updates and install the latest version."),
    );

    this.updateVersionLine = document.createElement("div");
    this.updateVersionLine.className = "up-version-line";
    this.updateMetaLine = document.createElement("div");
    this.updateMetaLine.className = "up-meta";
    const versionBlock = document.createElement("div");
    versionBlock.append(this.updateVersionLine, this.updateMetaLine);

    this.updateChip = document.createElement("span");
    this.updateChip.className = "up-chip";
    const headRight = document.createElement("span");
    headRight.className = "up-head-right";
    headRight.append(this.updateChip);
    const versionRow = document.createElement("div");
    versionRow.className = "up-version-row";
    versionRow.append(versionBlock, headRight);

    this.updateNote = document.createElement("div");
    this.updateNote.className = "up-note";
    this.updateNote.setAttribute("aria-live", "polite");

    this.updateLive = document.createElement("div");
    this.updateLive.className = "up-live";

    this.updateServerInput = textInput("updateServerUrl", {
      type: "url",
      placeholder: DEFAULT_UPDATE_SERVER_URL,
      autocomplete: "off",
    });
    this.updateServerInput.spellcheck = false;
    this.updateServerInput.setAttribute("aria-label", uiText("Update server URL"));
    this.updateServerInput.title = uiText("Leave blank to reset to the default update server");

    this.updateSaveServerButton = document.createElement("button");
    this.updateSaveServerButton.type = "button";
    this.updateSaveServerButton.className = "setting-btn";
    this.updateSaveServerButton.textContent = uiText("Save");

    const serverWrap = document.createElement("div");
    serverWrap.className = "setting-input-action up-server-action";
    serverWrap.append(this.updateServerInput, this.updateSaveServerButton);
    const serverRow = fieldRow(uiText("Update Server"), serverWrap);
    serverRow.classList.add("up-server-row");

    body.append(versionRow, this.updateNote, this.updateLive, serverRow);

    this.updateCheckButton = document.createElement("button");
    this.updateCheckButton.type = "button";
    this.updateCheckButton.className = "setting-btn";
    this.updateRunButton = document.createElement("button");
    this.updateRunButton.type = "button";
    this.updateRunButton.className = "setting-btn setting-btn-primary";
    const actions = document.createElement("div");
    actions.className = "setting-card-actions";
    actions.append(this.updateCheckButton, this.updateRunButton);
    footer.prepend(actions);

    this.updateServerInput.addEventListener("input", () => {
      this.updateSnapshot.serverDirty =
        this.updateServerInput.value.trim() !== this.updateSnapshot.serverUrl;
      this.renderUpdateCard();
    });
    this.updateServerInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      if (this.updateSnapshot.serverDirty) void this.saveUpdateServerUrl(true);
    });
    this.updateSaveServerButton.addEventListener("click", () => void this.saveUpdateServerUrl(true));
    this.updateCheckButton.addEventListener("click", () => void this.triggerUpdateCheck());
    this.updateRunButton.addEventListener("click", () => void this.triggerUpdateRun());

    this.renderUpdateCard();
    void this.populateUpdateCard();
    return { card, status };
  }

  private async populateUpdateCard(): Promise<void> {
    const s = this.updateSnapshot;
    try {
      const state = await window.jellybot!.getUpdateState();
      s.currentVersion = state.currentVersion;
      s.platform = state.platform;
      if (state.defaultServerUrl) {
        s.defaultServerUrl = state.defaultServerUrl;
        this.updateServerInput.placeholder = state.defaultServerUrl;
      }
      if (state.serverUrl !== undefined) {
        s.serverUrl = state.serverUrl;
        if (!s.serverDirty) this.updateServerInput.value = state.serverUrl;
      }
      s.maintenance = state.maintenance ?? null;
      if (state.check) {
        s.latest = state.check.entry ?? null;
        s.upToDate = state.check.upToDate;
        s.checkedAt = state.check.at;
      }
    } catch {
    }
    this.renderUpdateCard();
    const active = s.maintenance?.phase === "running" || s.maintenance?.phase === "queued";
    if (!active) await this.applyUpdateCheck(await this.safeUpdateCheck(false));
    try {
      this.updateStateUnsubscribe = window
        .jellybot!.onUpdateState((state) => {
          this.updateSnapshot.maintenance = state;
          this.renderUpdateCard();
        });
    } catch {
    }
    this.renderUpdateCard();
  }

  private async saveUpdateServerUrl(recheck: boolean): Promise<boolean> {
    const s = this.updateSnapshot;
    const active = s.requesting || s.maintenance?.phase === "running" || s.maintenance?.phase === "queued";
    if (active || s.savingServer || typeof window.jellybot?.setUpdateConfig !== "function") {
      return false;
    }
    s.savingServer = true;
    s.checkError = null;
    this.renderUpdateCard();
    let result: { ok: boolean; serverUrl?: string; defaultServerUrl?: string; error?: string };
    try {
      result = await window.jellybot.setUpdateConfig({ serverUrl: this.updateServerInput.value });
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    s.savingServer = false;
    if (!result.ok) {
      s.checkError = result.error ?? uiText("Failed to save update server URL.");
      this.renderUpdateCard();
      return false;
    }
    const savedUrl = result.serverUrl ?? this.updateServerInput.value.trim();
    s.serverUrl = savedUrl;
    s.serverDirty = false;
    if (result.defaultServerUrl) {
      s.defaultServerUrl = result.defaultServerUrl;
      this.updateServerInput.placeholder = result.defaultServerUrl;
    }
    this.updateServerInput.value = savedUrl;
    s.latest = null;
    s.upToDate = false;
    s.checkedAt = null;
    s.checkError = null;
    this.renderUpdateCard();
    if (recheck) await this.triggerUpdateCheck();
    return true;
  }

  private async safeUpdateCheck(
    force: boolean,
  ): Promise<{ ok: boolean; error?: string; serverUrl?: string; entry?: { version: string; url: string; sha256?: string } | null; checkedAt?: number; currentVersion?: string; upToDate?: boolean }> {
    try {
      return await window.jellybot!.checkForUpdate({ force });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async applyUpdateCheck(
    result: Awaited<ReturnType<SettingView["safeUpdateCheck"]>>,
  ): Promise<void> {
    const s = this.updateSnapshot;
    if (result.ok) {
      if (result.serverUrl) {
        s.serverUrl = result.serverUrl;
        if (!s.serverDirty) this.updateServerInput.value = result.serverUrl;
      }
      s.latest = result.entry ?? null;
      s.upToDate = result.upToDate ?? false;
      s.checkedAt = result.checkedAt ?? null;
      if (result.currentVersion) s.currentVersion = result.currentVersion;
      s.checkError = null;
    } else {
      s.checkError = result.error ?? uiText("The release check failed.");
    }
  }

  private async triggerUpdateCheck(): Promise<void> {
    const s = this.updateSnapshot;
    if (s.checking || s.savingServer) return;
    if (s.serverDirty) {
      const saved = await this.saveUpdateServerUrl(false);
      if (!saved) return;
    }
    s.checking = true;
    s.checkError = null;
    this.renderUpdateCard();
    await this.applyUpdateCheck(await this.safeUpdateCheck(true));
    s.checking = false;
    this.renderUpdateCard();
  }

  private async triggerUpdateRun(): Promise<void> {
    const s = this.updateSnapshot;
    const active = s.maintenance?.phase === "running" || s.maintenance?.phase === "queued";
    if (active || s.checking || s.savingServer || s.serverDirty || s.requesting) return;
    s.requesting = true;
    this.renderUpdateCard();
    let result: { ok: boolean; error?: string };
    try {
      result = await window.jellybot!.runUpdate();
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
    s.requesting = false;
    if (!result.ok) s.checkError = result.error ?? uiText("The update failed to start.");
    this.renderUpdateCard();
  }

  private renderUpdateCard(): void {
    const s = this.updateSnapshot;
    const m = s.maintenance;
    const freshDone = m?.phase === "done" && Date.now() - m.ts < 15 * 60_000;
    const active = s.requesting || m?.phase === "running" || m?.phase === "queued";
    const failed = m?.phase === "failed";
    const step = m?.step;
    const relaunching =
      (m?.phase === "running" || m?.phase === "queued") &&
      (step === "install" || step === "switch" || step === "units" || step === "restart" || step === "smoke");
    const isMac = s.platform.startsWith("darwin");
    const buckets = (isMac ? ["Download", "Verify", "Extract"] : ["Download", "Verify"]).map((label) => uiText(label));
    const progress = m?.progress;
    const pct =
      progress?.pct ??
      (progress?.totalBytes && progress.totalBytes > 0
        ? Math.min(100, Math.floor((progress.receivedBytes / progress.totalBytes) * 100))
        : undefined);
    const mega = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;
    const checkedAtText =
      s.checkedAt != null
        ? new Date(s.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : null;
    const platformMeta = s.platform
      ? uiText("{platform} · {channel} channel", { platform: s.platform, channel: isMac ? "mac-zip" : "win-nsis" })
      : "";

    const sync = (host: HTMLElement, key: string, build: () => Node[]): void => {
      if (host.dataset.renderKey === key) return;
      host.dataset.renderKey = key;
      host.replaceChildren(...build());
    };
    const spinner = (): HTMLSpanElement => {
      const el = document.createElement("span");
      el.className = "spinner";
      el.setAttribute("aria-hidden", "true");
      return el;
    };

    const versionSpan = (text: string, cls?: string): HTMLSpanElement => {
      const el = document.createElement("span");
      if (cls) el.className = cls;
      el.textContent = text;
      return el;
    };
    if (freshDone && m?.version) {
      const version = m.version;
      sync(this.updateVersionLine, `done:${version}`, () => [versionSpan(version)]);
      this.updateMetaLine.textContent = uiText("Current version · {platformMeta}", { platformMeta: platformMeta });
    } else if (s.latest && !s.upToDate && s.latest.version) {
      const target = s.latest.version;
      sync(this.updateVersionLine, `upgrade:${s.currentVersion}:${target}`, () => {
        const arrow = versionSpan("→", "arrow");
        arrow.setAttribute("aria-hidden", "true");
        return [versionSpan(s.currentVersion || "—"), arrow, versionSpan(target, "target")];
      });
      this.updateMetaLine.textContent = `${active ? uiText("Updating") : uiText("Current version")} · ${platformMeta}`;
    } else {
      sync(this.updateVersionLine, `current:${s.currentVersion}`, () => [versionSpan(s.currentVersion || "—")]);
      this.updateMetaLine.textContent = uiText("Current version · {platformMeta}", { platformMeta: platformMeta });
    }

    const setChip = (cls: string | null, children: Node[], text: string): void => {
      this.updateChip.className = cls ? `up-chip ${cls}` : "up-chip";
      this.updateChip.hidden = !text;
      sync(this.updateChip, `${children.length}:${text}`, () => [...children, document.createTextNode(text)]);
    };
    const chipSpinner = spinner;
    if (active) {
      const busy = step === "verify" ? "Verifying"
        : step === "extract" ? "Extracting"
        : relaunching ? "Relaunching"
        : "Updating";
      setChip("is-busy", [chipSpinner()], uiText(busy));
    } else if (failed) {
      setChip("is-failed", [], uiText("Failed"));
    } else if (freshDone) {
      setChip("is-done", [], uiText("Update complete"));
    } else if (s.upToDate) {
      setChip(null, [], uiText("Up to date"));
    } else {
      setChip(null, [], "");
    }

    const setNote = (children: Node[], cls?: string): void => {
      this.updateNote.className = cls ? `up-note ${cls}` : "up-note";
      const key = children
        .map((c) => `${c.nodeName}.${c.nodeType === 1 ? (c as Element).getAttribute("class") ?? "" : ""}:${c.textContent ?? ""}`)
        .join("|");
      sync(this.updateNote, key, () => children);
    };
    const noteText = (text: string): HTMLSpanElement => {
      const el = document.createElement("span");
      el.textContent = text;
      return el;
    };
    const noteIcon = (icon: IconNode): SVGElement => strokeLucide(icon, 14);
    const noteSpinner = spinner;
    const checkedAtLabel = checkedAtText ? uiText(" · checked {time}", { time: checkedAtText }) : "";
    if (s.checking && !active) {
      setNote([noteSpinner(), noteText(uiText("Checking latest release…"))]);
    } else if (s.requesting && !m) {
      setNote([noteSpinner(), noteText(uiText("Starting the update…"))]);
    } else if (failed) {
      setNote(
        [noteIcon(TriangleAlert), noteText(uiText("Update failed — {error}, you can retry.", { error: m?.error ?? uiText("nothing was changed") }))],
        "is-error",
      );
    } else if (s.checkError && !active) {
      setNote([noteIcon(TriangleAlert), noteText(s.checkError)], "is-error");
    } else if (freshDone) {
      setNote([noteIcon(Info), noteText(uiText("Update installed · now on {version}", { version: m?.version ?? s.currentVersion }))]);
    } else if (!active && s.upToDate) {
      setNote([
        noteIcon(Info),
        noteText(uiText("Up to date — {version} is the newest release", { version: s.currentVersion }) + checkedAtLabel),
      ]);
    } else if (!active && s.latest && !s.upToDate) {
      const bold = document.createElement("b");
      bold.textContent = s.latest.version;
      setNote([
        noteIcon(Info),
        noteText(uiText("Latest release: ")),
        bold,
        noteText(checkedAtLabel),
      ]);
    } else {
      setNote([]);
    }

    const phaseText = active
      ? uiText(relaunching ? "Relaunching"
        : step === "download" ? "Downloading"
        : step === "verify" ? "Verifying"
        : step === "extract" ? "Extracting"
        : "Preparing update")
      : failed ? uiText("Update failed")
      : freshDone ? uiText("Update complete · {version}", { version: m?.version ?? s.currentVersion })
      : null;
    const showPct = !!phaseText && active && step === "download" && pct != null;
    const showBar = active && step === "download" && !!progress && pct != null;
    const stepIndex = step === "download" ? 0 : step === "verify" ? 1 : step === "extract" ? 2 : -1;
    const allDone = relaunching || (!active && !failed);
    const stepStates = active || failed || freshDone
      ? buckets.map((_, i) =>
        allDone ? "is-done"
        : failed ? (i === 0 ? "is-failed" : "")
        : active && stepIndex > i ? "is-done"
        : active && stepIndex === i ? "is-current"
        : "")
      : null;
    const hintText = active
      ? relaunching
        ? "Installing in place — the app relaunches itself on the new version in a moment."
        : "When these steps finish, the app installs the update and relaunches automatically — no further action needed."
      : null;
    const errorText = failed ? uiText("{error} — nothing was changed.", { error: m?.error ?? uiText("the update failed") }) : null;
    sync(this.updateLive, JSON.stringify([phaseText, showPct, showBar, buckets, stepStates, hintText, errorText]), () => {
      this.updateLiveRefs = {};
      const nodes: Node[] = [];
      if (phaseText) {
        const phaseRow = document.createElement("div");
        phaseRow.className = "up-phase-row";
        const phase = document.createElement("span");
        phase.className = "up-phase";
        phase.textContent = phaseText;
        phaseRow.append(phase);
        if (showPct) {
          const pctEl = document.createElement("span");
          pctEl.className = "up-phase-pct";
          phaseRow.append(pctEl);
          this.updateLiveRefs.pct = pctEl;
        }
        nodes.push(phaseRow);
      }
      if (showBar) {
        const bar = document.createElement("div");
        bar.className = "up-progress";
        const track = document.createElement("div");
        track.className = "up-progress-bar";
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-label", uiText("Download progress"));
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        const fill = document.createElement("div");
        fill.className = "up-progress-fill";
        track.append(fill);
        const metaRow = document.createElement("div");
        metaRow.className = "up-progress-meta";
        const label = document.createElement("span");
        label.className = "up-progress-label";
        const rate = document.createElement("span");
        rate.className = "up-progress-rate";
        metaRow.append(label, rate);
        bar.append(track, metaRow);
        Object.assign(this.updateLiveRefs, { track, fill, label, rate });
        nodes.push(bar);
      }
      if (stepStates) {
        const track = document.createElement("div");
        track.className = "up-steps";
        track.setAttribute("role", "list");
        track.setAttribute("aria-label", uiText("Update steps"));
        buckets.forEach((label, i) => {
          const state = stepStates[i] ?? "";
          const item = document.createElement("div");
          item.className = `up-step ${state}`.trim();
          item.setAttribute("role", "listitem");
          const dot = document.createElement("span");
          dot.className = "up-step-dot";
          if (state === "is-done" || state === "is-failed") {
            const glyph = document.createElement("span");
            glyph.className = "up-step-glyph";
            glyph.setAttribute("aria-hidden", "true");
            glyph.append(strokeLucide(state === "is-done" ? Check : X, 10, 3));
            dot.append(glyph);
          } else if (state === "is-current") {
            dot.append(spinner());
          }
          const text = document.createElement("span");
          text.className = "up-step-label";
          text.textContent = label;
          item.append(dot, text);
          track.append(item);
        });
        nodes.push(track);
      }
      if (hintText) {
        const hint = document.createElement("div");
        hint.className = "up-relaunch-hint";
        const text = document.createElement("span");
        text.textContent = uiText(hintText);
        hint.append(strokeLucide(Info, 14), text);
        nodes.push(hint);
      }
      if (errorText) {
        const err = document.createElement("div");
        err.className = "up-error";
        err.setAttribute("role", "alert");
        const text = document.createElement("span");
        text.textContent = errorText;
        err.append(strokeLucide(TriangleAlert, 12), text);
        nodes.push(err);
      }
      return nodes;
    });
    const live = this.updateLiveRefs;
    if (live.pct && pct != null) live.pct.textContent = `${pct}%`;
    if (live.fill && live.track && progress && pct != null) {
      live.fill.style.width = `${pct}%`;
      live.track.setAttribute("aria-valuenow", String(pct));
      live.label!.textContent =
        `${mega(progress.receivedBytes)}${progress.totalBytes ? ` / ${mega(progress.totalBytes)}` : ""}`;
      live.rate!.textContent = progress.bytesPerSec ? `${(progress.bytesPerSec / 1_000_000).toFixed(1)} MB/s` : "";
    }

    this.updateServerInput.disabled = active || s.savingServer;
    this.updateSaveServerButton.disabled = active || s.savingServer || s.checking || !s.serverDirty;
    this.updateCheckButton.disabled = active || s.checking || s.savingServer;
    sync(this.updateCheckButton, String(s.checking), () => [
      s.checking ? spinner() : strokeLucide(RefreshCw, 13),
      document.createTextNode(s.checking ? uiText("Checking…") : uiText("Check for Updates")),
    ]);
    this.updateRunButton.disabled = active || s.checking || s.savingServer || s.serverDirty || s.upToDate || !s.latest;
    this.updateRunButton.setAttribute("aria-busy", String(active));
    const runLabel = uiText(active ? "Updating…" : failed ? "Retry Update" : "Update");
    sync(this.updateRunButton, runLabel, () => [
      active ? spinner() : strokeLucide(Download, 13),
      document.createTextNode(runLabel),
    ]);
  }

  private setRemoteStatusLine(status: string, detail: string | undefined, enabled: boolean): void {
    const line = this.remoteConnStatusLine;
    if (!enabled) {
      line.textContent = uiText("Remote off — relay connection closed");
      line.classList.remove("is-online");
      return;
    }
    const labels: Record<string, string> = {
      connecting: "Connecting…",
      connected: "Connected",
      reconnecting: "Reconnecting…",
      error: "Error",
      stopped: "Stopped",
      disabled: "Remote off",
    };
    line.textContent = `${uiText(labels[status] ?? status)}${detail ? ` — ${detail}` : ""}`;
    line.classList.toggle("is-online", status === "connected");
  }

  setBackupSummary(summary: {
    path: string;
    sections: string[];
    exportedAt: string;
    appVersion: string;
  } | null): void {
    this.backupImportPath = summary?.path ?? "";
    const has = summary !== null;
    this.backupImportTitle.hidden = !has;
    this.backupSummaryBox.hidden = !has;
    this.applyBackupButton.hidden = !has;
    if (summary) {
      this.backupSummaryPath.textContent = summary.path;
      this.backupSummarySections.textContent = summary.sections
        .map((name) => uiText(BACKUP_SECTION_LABELS[name] ?? name))
        .join(" · ");
      const exported = summary.exportedAt
        ? new Date(summary.exportedAt).toLocaleString()
        : "";
      this.backupSummaryMeta.textContent = uiText("Exported {exported}{value}", { exported: exported, value: summary.appVersion ? ` · from v${summary.appVersion}` : "" });
    }
  }

  getBackupImportPath(): string {
    return this.backupImportPath;
  }

  setBackupWorking(working: boolean): void {
    this.backupProgressBar.hidden = !working;
  }

  setOnSelectProvider(handler: ((id: string) => void) | null): void {
    this.onSelectProvider = handler;
  }

  setOnProviderOrderChange(handler: (() => void) | null): void {
    this.onProviderOrderChange = handler;
  }

  setAppVersion(version: string): void {
    const trimmed = version.trim();
    if (!trimmed) {
      this.versionEl.hidden = true;
      this.versionEl.textContent = "";
      return;
    }
    this.versionEl.hidden = false;
    this.versionEl.textContent = uiText("ver.{trimmed}", { trimmed: trimmed });
    this.appVersion = trimmed;
    this.refreshLlmUserAgentPreview();
  }

  setForm(state: SettingFormState): void {
    this.providers = state.providers.map((p) => ({ ...p }));
    this.activeProviderId = state.activeProviderId;
    this.selectProviderProfile(
      state.selectedProviderId ||
      state.activeProviderId ||
      state.providers[0]?.id ||
      "",
    );
    this.apiKeyConfiguredByProviderId = {
      ...state.apiKeyConfiguredByProviderId,
    };
    this.imageGenProviders = state.imageGenProviders.map((p) => ({ ...p }));
    this.selectedImageGenProviderId =
      state.selectedImageGenProviderId ||
      state.activeImageGenProviderId ||
      state.imageGenProviders[0]?.id ||
      "";
    this.activeImageGenProviderId = state.activeImageGenProviderId;
    this.imageGenApiKeyConfiguredByProviderId = {
      ...state.imageGenApiKeyConfiguredByProviderId,
    };
    this.objectStorageSecretConfigured = state.objectStorageSecretConfigured;
    this.fullPermissionsToggle.checked = state.fullPermissionsDefault;
    this.autoSkillSummarizeToggle.checked = state.autoSkillSummarizeDefault;
    this.autoApproveSkillUpdatesToggle.checked = state.autoApproveSkillUpdates === true;
    this.autoDecideToggle.checked = state.autoDecideApprovals;
    this.autoDecideStrictnessSelect.value = state.autoDecideStrictness;
    this.newTaskInfiniteToggle.checked = state.composerInfinite;
    this.syncNewTaskReasoningLevels();
    this.newTaskReasoningSeg.setLevel(state.reasoningEffort);
    this.contextLimitInput.value = String(state.contextLimitTokens);
    this.themeSelect.value = state.themeId;
    if (state.uiLanguage === "zh" || state.uiLanguage === "en") {
      this.uiLanguageSelect.value = state.uiLanguage;
    }
    this.accentPicker.value = state.accentColor;
    this.uiFontScaleSelect.value = snapFontScale(
      state.uiFontScale ?? 1,
      UI_FONT_SCALE_OPTIONS,
    );
    this.chatFontScaleSelect.value = snapFontScale(
      state.chatFontScale ?? 1,
      CHAT_FONT_SCALE_OPTIONS,
    );
    if (state.sidebarNav) {
      this.sidebarNavCard.setValue(state.sidebarNav);
    }
    this.compactTriggerRatioInput.value = String(state.compactTriggerRatio);
    this.iterationProtectRawIterationCountInput.value = String(
      state.iterationProtectRawIterationCount,
    );
    this.iterationProtectTokenRatioInput.value = String(
      state.iterationProtectTokenRatio,
    );
    this.maxRoundsInput.value = String(state.maxModelIterations);
    this.maxTurnTokensInput.value = String(state.maxTurnTokens);
    this.llmRequestTimeoutInput.value = String(
      Math.round(state.llmRequestTimeoutMs / 1000),
    );
    this.llmUserAgentNameInput.value = resolveLlmUserAgentAppName(state.llmUserAgentName);
    this.refreshLlmUserAgentPreview();
    this.toolStatsEnabledToggle.checked = state.toolStatsEnabled;
    this.virtualCursorEnabledToggle.checked = state.virtualCursorEnabled;
    this.pointerTakeoverEnabledToggle.checked = state.pointerTakeoverEnabled;
    this.computerUseToolsIncludedToggle.checked = state.computerUseToolsIncluded;
    this.computerUseShortcutsEnabledToggle.checked = state.computerUseShortcutsEnabled;
    this.browserAutoSaveLoginsToggle.checked = state.browserAutoSaveLogins;
    const devMode = normalizeDevModePreferences(state.devMode);
    this.shortcuts.setOverrides(devMode.shortcuts);
    this.precompileToggle.checked = devMode.precompile;
    this.liveCodingToggle.checked = devMode.liveCoding;
    this.skipAssertsToggle.checked = devMode.skipAsserts;
    this.editorThemeSelect.value = devMode.syntaxTheme;
    this.editorFontSizeInput.value = String(devMode.fontSize);
    this.syncEditorFontOptions(devMode.fontFamily);
    this.refreshEditorPreview();
    this.envWorkspaceToggle.checked = state.environmentContext.workspace;
    this.envTimezoneToggle.checked = state.environmentContext.timezone;
    this.envLocaleToggle.checked = state.environmentContext.locale;
    this.envLocationToggle.checked = state.environmentContext.location;
    this.envRepositoryToggle.checked = state.environmentContext.repository;
    this.userMemoryAutoExtractToggle.checked = state.userMemoryAutoExtract;
    this.userMemoryProfileInput.value = state.userMemoryProfile;
    this.setVisionOptions(state.providers, state.visionProviderId);
    this.setCompletionOptions(state.providers, state.inlineCompletionProviderId);
    this.fillObjectStorageDetail(state.objectStorage);
    this.renderProviderList();
    this.fillSelectedDetail();
    this.renderImageGenProviderList();
    this.fillImageGenSelectedDetail();
    this.syncAllSwitchAria();
    this.syncBusy();
  }

  private syncAllSwitchAria(): void {
    for (const input of [
      this.multimodalToggle,
      this.toolRoleImagesToggle,
      this.rawEndpointToggle,
      this.responsesStatefulToggle,
      this.responsesWebSearchToggle,
      this.responsesUrlContextToggle,
      this.responsesCodeExecutionToggle,
      this.responsesImageGenerationToggle,
      this.imageGenRawEndpointToggle,
      this.fullPermissionsToggle,
      this.autoSkillSummarizeToggle,
      this.autoApproveSkillUpdatesToggle,
      this.shellSafetyToggle,
      this.newTaskInfiniteToggle,
      this.envWorkspaceToggle,
      this.envTimezoneToggle,
      this.envLocaleToggle,
      this.envLocationToggle,
      this.envRepositoryToggle,
      this.toolStatsEnabledToggle,
      this.virtualCursorEnabledToggle,
      this.pointerTakeoverEnabledToggle,
      this.computerUseToolsIncludedToggle,
      this.computerUseShortcutsEnabledToggle,
      this.browserAutoSaveLoginsToggle,
      this.precompileToggle,
      this.liveCodingToggle,
      this.skipAssertsToggle,
      this.userMemoryAutoExtractToggle,
      this.objectStorageEnabledToggle,
    ]) {
      syncSwitchAria(input);
    }
  }

  setVisionOptions(
    providers: SettingProviderForm[],
    selectedId?: string | null,
  ): void {
    const keep =
      typeof selectedId === "string"
        ? selectedId
        : this.visionProviderSelect.value;
    this.visionProviderSelect.update(
      [
        { value: "", label: uiText("None — vision disabled") },
        ...providers
          .filter((provider) => provider.supportsMultimodal === true)
          .map((provider) => ({
            value: provider.id,
            label: `${provider.name} — ${provider.modelId}`,
          })),
      ],
      keep,
    );
  }

  getVisionSelectedId(): string {
    return this.visionProviderSelect.value;
  }

  setCompletionOptions(
    providers: SettingProviderForm[],
    selectedId?: string | null,
  ): void {
    const keep =
      typeof selectedId === "string"
        ? selectedId
        : this.completionProviderSelect.value;
    this.completionProviderSelect.update(
      [
        { value: "", label: uiText("Default — new-task provider") },
        ...providers.map((provider) => ({
          value: provider.id,
          label: `${provider.name} — ${provider.modelId}`,
        })),
      ],
      keep,
    );
  }

  getCompletionSelectedId(): string {
    return this.completionProviderSelect.value;
  }

  setOnSelectImageGenProvider(handler: ((id: string) => void) | null): void {
    this.onSelectImageGenProvider = handler;
  }

  setImageGenProvidersLocal(
    providers: SettingImageGenForm[],
    selectedId: string,
    activeId: string,
  ): void {
    this.imageGenProviders = providers.map((p) => ({ ...p }));
    this.selectedImageGenProviderId = selectedId;
    this.activeImageGenProviderId = activeId;
    this.imageGenApiKeyInput.value = "";
    this.renderImageGenProviderList();
    this.fillImageGenSelectedDetail();
  }

  private renderImageGenProviderList(): void {
    reconcileKeyedChildren(this.imageGenProviderListEl, this.imageGenProviders, {
      key: (provider) => provider.id,
      signature: (provider) =>
        `${provider.name}|${provider.modelId}|${provider.id === this.selectedImageGenProviderId ? 1 : 0}|${provider.id === this.activeImageGenProviderId ? 1 : 0}`,
      create: (provider) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "setting-provider-row";
        row.setAttribute("role", "option");
        const title = document.createElement("span");
        title.className = "setting-provider-row-title";
        const meta = document.createElement("span");
        meta.className = "setting-provider-row-meta";
        const badge = document.createElement("span");
        badge.className = "setting-provider-active-badge";
        badge.textContent = uiText("Active");
        badge.title = uiText("Used for image generation");
        row.append(title, meta, badge);
        row.addEventListener("click", () => {
          this.commitSelectedImageGenDetailToModel();
          this.selectedImageGenProviderId = provider.id;
          this.imageGenApiKeyInput.value = "";
          this.renderImageGenProviderList();
          this.fillImageGenSelectedDetail();
          this.onSelectImageGenProvider?.(provider.id);
        });
        this.patchImageGenProviderRow(row, provider);
        return row;
      },
      update: (row, provider) => {
        this.patchImageGenProviderRow(row, provider);
      },
      empty: {
        key: "empty-imagegen",
        create: () => {
          const empty = document.createElement("div");
          empty.className = "setting-provider-list-empty";
          empty.textContent =
            uiText("No image generation profiles configured. Click + above to add one.");
          return empty;
        },
      },
    });
  }

  private patchImageGenProviderRow(
    row: HTMLElement,
    provider: SettingImageGenForm,
  ): void {
    const selected = provider.id === this.selectedImageGenProviderId;
    row.classList.toggle("is-selected", selected);
    row.setAttribute("aria-selected", String(selected));
    const title = row.querySelector<HTMLElement>(".setting-provider-row-title");
    if (title && title.textContent !== provider.name) title.textContent = provider.name;
    const meta = row.querySelector<HTMLElement>(".setting-provider-row-meta");
    if (meta && meta.textContent !== provider.modelId) meta.textContent = provider.modelId;
    const badge = row.querySelector<HTMLElement>(".setting-provider-active-badge");
    if (badge) badge.hidden = provider.id !== this.activeImageGenProviderId;
  }

  refreshImageGenProviderList(): void {
    this.renderImageGenProviderList();
  }

  syncImageGenState(
    providers: SettingImageGenForm[],
    activeId: string,
    selectedId: string,
  ): void {
    this.imageGenProviders = providers.map((p) => ({ ...p }));
    this.activeImageGenProviderId = activeId;
    this.selectedImageGenProviderId = selectedId;
    this.renderImageGenProviderList();
    this.syncBusy();
  }

  applyLlmProvidersSnapshot(input: {
    providers: SettingProviderForm[];
    activeProviderId: string;
    apiKeyConfiguredByProviderId: Record<string, boolean>;
    visionProviderId: string | null;
    inlineCompletionProviderId: string | null;
  }): void {
    this.providers = input.providers.map((p) => ({ ...p }));
    this.activeProviderId = input.activeProviderId;
    this.apiKeyConfiguredByProviderId = { ...input.apiKeyConfiguredByProviderId };
    const keepSelected = this.providers.some((p) => p.id === this.selectedProviderId)
      ? this.selectedProviderId
      : input.activeProviderId || this.providers[0]?.id || "";
    this.selectProviderProfile(keepSelected);
    this.setVisionOptions(this.providers, input.visionProviderId);
    this.setCompletionOptions(this.providers, input.inlineCompletionProviderId);
    this.renderProviderList();
    this.fillSelectedDetail();
    this.syncBusy();
  }

  applyImageGenProvidersSnapshot(input: {
    imageGenProviders: SettingImageGenForm[];
    activeImageGenProviderId: string;
    imageGenApiKeyConfiguredByProviderId: Record<string, boolean>;
  }): void {
    this.imageGenProviders = input.imageGenProviders.map((p) => ({ ...p }));
    this.activeImageGenProviderId = input.activeImageGenProviderId;
    this.imageGenApiKeyConfiguredByProviderId = {
      ...input.imageGenApiKeyConfiguredByProviderId,
    };
    this.selectedImageGenProviderId = this.imageGenProviders.some(
      (p) => p.id === this.selectedImageGenProviderId,
    )
      ? this.selectedImageGenProviderId
      : input.activeImageGenProviderId || this.imageGenProviders[0]?.id || "";
    this.renderImageGenProviderList();
    this.fillImageGenSelectedDetail();
    this.syncBusy();
  }

  applyObjectStorageSnapshot(input: {
    objectStorage: SettingObjectStorageForm | null;
    objectStorageSecretConfigured: boolean;
  }): void {
    this.objectStorageSecretConfigured = input.objectStorageSecretConfigured;
    this.fillObjectStorageDetail(input.objectStorage);
    syncSwitchAria(this.objectStorageEnabledToggle);
    this.syncBusy();
  }

  private fillImageGenSelectedDetail(): void {
    const selected = this.imageGenProviders.find(
      (p) => p.id === this.selectedImageGenProviderId,
    );
    if (selected) {
      this.imageGenNameInput.value = selected.name;
      this.imageGenBaseUrlInput.value = selected.baseUrl;
      this.imageGenModelIdInput.value = selected.modelId;
      this.imageGenApiProtocolSelect.value = selected.apiProtocol ?? "auto";
      this.imageGenRawEndpointToggle.checked = selected.rawEndpoint === true;
      this.imageGenWatermarkSelect.value =
        typeof selected.watermark === "boolean"
          ? selected.watermark
            ? "on"
            : "off"
          : "default";
      this.imageGenImageInputSelect.value =
        selected.imageInput === "base64" || selected.imageInput === "url"
          ? selected.imageInput
          : "disabled";
      const keyConfigured =
        this.imageGenApiKeyConfiguredByProviderId[selected.id] === true;
      this.renderImageGenApiKeyStatus(keyConfigured);
    } else {
      this.imageGenNameInput.value = "";
      this.imageGenBaseUrlInput.value = "";
      this.imageGenModelIdInput.value = "";
      this.imageGenApiProtocolSelect.value = "auto";
      this.imageGenRawEndpointToggle.checked = false;
      this.imageGenWatermarkSelect.value = "default";
      this.imageGenImageInputSelect.value = "disabled";
      this.renderImageGenApiKeyStatus(false);
    }
    this.refreshImageGenApiProtocol();
    syncSwitchAria(this.imageGenRawEndpointToggle);
    this.syncBusy();
  }

  private refreshImageGenApiProtocol(): void {
    const model = this.imageGenModelIdInput.value.trim();
    const apiProtocol = normalizeImageGenApiProtocol(
      this.imageGenApiProtocolSelect.value,
    );
    const config = {
      baseUrl: this.imageGenBaseUrlInput.value.trim(),
      ...(model ? { model } : {}),
      rawEndpoint: this.imageGenRawEndpointToggle.checked,
      ...(apiProtocol ? { apiProtocol } : {}),
    };
    const protocol = resolveImageGenApiProtocol(config);
    const label =
      protocol === "gemini" ? uiText("Gemini") : uiText("OpenAI Images");
    const explicit =
      apiProtocol === "openai_images" || apiProtocol === "gemini";
    this.imageGenApiProtocolSelect.el.title = `${explicit ? uiText("Selected: ") : uiText("Auto: ")}${label} · ${imageGenEndpoint(config, protocol)}`;
    this.imageGenOpenAiOptionsBlock.hidden = protocol === "gemini";
  }

  commitSelectedImageGenDetailToModel(): void {
    const selected = this.imageGenProviders.find(
      (p) => p.id === this.selectedImageGenProviderId,
    );
    if (!selected) return;
    const watermarkValue = this.imageGenWatermarkSelect.value;
    selected.name = this.imageGenNameInput.value;
    selected.baseUrl = this.imageGenBaseUrlInput.value;
    selected.modelId = this.imageGenModelIdInput.value;
    const apiProtocol = normalizeImageGenApiProtocol(
      this.imageGenApiProtocolSelect.value,
    );
    if (apiProtocol === "openai_images" || apiProtocol === "gemini") {
      selected.apiProtocol = apiProtocol;
    } else if (selected.apiProtocol === "auto") {
      selected.apiProtocol = "auto";
    } else {
      delete selected.apiProtocol;
    }
    selected.rawEndpoint = this.imageGenRawEndpointToggle.checked;
    if (watermarkValue === "on") {
      selected.watermark = true;
    } else if (watermarkValue === "off") {
      selected.watermark = false;
    } else {
      delete selected.watermark;
    }
    const imageInputValue = this.imageGenImageInputSelect.value;
    if (imageInputValue === "base64" || imageInputValue === "url") {
      selected.imageInput = imageInputValue;
    } else {
      delete selected.imageInput;
    }
  }

  getImageGenProvidersDraft(): SettingImageGenForm[] {
    this.commitSelectedImageGenDetailToModel();
    return this.imageGenProviders.map((p) => ({ ...p }));
  }

  getActiveImageGenProviderId(): string {
    return this.activeImageGenProviderId;
  }

  getSelectedImageGenProviderId(): string {
    return this.selectedImageGenProviderId;
  }

  setImageGenApiKeyConfigured(
    providerId: string,
    configured: boolean,
  ): void {
    this.imageGenApiKeyConfiguredByProviderId[providerId] = configured;
    if (providerId === this.selectedImageGenProviderId) {
      this.renderImageGenApiKeyStatus(configured);
      this.syncBusy();
    }
  }

  private renderImageGenApiKeyStatus(configured: boolean): void {
    this.imageGenApiKeyStatus.replaceChildren(createKeyStatusBadge(configured));
  }

  fillObjectStorageDetail(config: SettingObjectStorageForm | null): void {
    if (config) {
      this.objectStorageProviderSelect.value = config.provider;
      this.objectStorageRegionInput.value = config.region;
      this.objectStorageBucketInput.value = config.bucket;
      this.objectStorageAccessKeyIdInput.value = config.accessKeyId;
      this.objectStorageEndpointInput.value = config.endpoint;
      this.objectStorageKeyPrefixInput.value = config.keyPrefix;
      this.objectStorageUrlModeSelect.value = config.urlMode;
      this.objectStorageEnabledToggle.checked = config.enabled === true;
    } else {
      this.objectStorageProviderSelect.value = "amazon";
      this.objectStorageRegionInput.value = "";
      this.objectStorageBucketInput.value = "";
      this.objectStorageAccessKeyIdInput.value = "";
      this.objectStorageEndpointInput.value = "";
      this.objectStorageKeyPrefixInput.value = "";
      this.objectStorageUrlModeSelect.value = "presigned";
      this.objectStorageEnabledToggle.checked = false;
    }
    syncSwitchAria(this.objectStorageEnabledToggle);
    this.syncObjectStorageProviderFields();
    this.setObjectStorageSecretConfigured(this.objectStorageSecretConfigured);
  }

  private getSelectedObjectStorageProvider():
    | "amazon"
    | "tencent"
    | "azure"
    | "gcs"
    | "firebase"
    | "volcengine" {
    const value = this.objectStorageProviderSelect.value;
    if (
      value === "tencent" ||
      value === "azure" ||
      value === "gcs" ||
      value === "firebase" ||
      value === "volcengine"
    ) {
      return value;
    }
    return "amazon";
  }

  private syncObjectStorageProviderFields(): void {
    const provider = this.getSelectedObjectStorageProvider();
    const isAzure = provider === "azure";
    const isGoogle = provider === "gcs" || provider === "firebase";
    const needsRegion =
      provider === "amazon" ||
      provider === "tencent" ||
      provider === "volcengine";
    this.objectStorageProviderBrandIcon.replaceChildren(
      createStorageProviderBrandIcon(provider),
    );
    this.objectStorageRegionRow.hidden = !needsRegion;
    this.objectStorageRegionInput.placeholder =
      provider === "volcengine"
        ? uiText("cn-beijing / cn-shanghai")
        : uiText("us-east-1 / ap-guangzhou");
    this.objectStorageBucketLabel.textContent = isAzure
      ? uiText("Container")
      : uiText("Bucket");
    this.objectStorageBucketInput.placeholder = isAzure
      ? uiText("my-container")
      : provider === "firebase"
        ? uiText("my-app.firebasestorage.app")
        : provider === "gcs"
          ? uiText("my-gcs-bucket")
          : provider === "volcengine"
            ? uiText("my-bucket")
            : uiText("my-bucket (COS: name-appid)");
    this.objectStorageAccessKeyIdLabel.textContent = isAzure
      ? uiText("Storage Account")
      : isGoogle
        ? uiText("Access Key / Service Account")
        : uiText("Access Key ID");
    this.objectStorageAccessKeyIdInput.placeholder = isAzure
      ? uiText("mystorageaccount")
      : isGoogle
        ? uiText("GOOG1E… or service-account@project.iam.gserviceaccount.com")
        : uiText("Access Key ID");
    this.objectStorageEndpointInput.placeholder = isAzure
      ? uiText("Optional — custom endpoint / sovereign cloud host")
      : isGoogle
        ? uiText("Optional — custom endpoint (default: storage.googleapis.com)")
        : uiText("Optional — custom endpoint / CDN domain");
    this.objectStorageSecretLabel.textContent = isAzure
      ? uiText("Account Key / SAS")
      : isGoogle
        ? uiText("Secret / Service Account JSON")
        : uiText("Secret Access Key");
    this.objectStorageSecretInput.placeholder = isAzure
      ? uiText("Paste Account Key or SAS token — saved when you leave the field")
      : isGoogle
        ? uiText("Paste HMAC Secret or Service Account JSON — saved when you leave the field")
        : uiText("Paste Secret Access Key — saved when you leave the field");
    this.objectStorageUrlModeSelect.update(
      isAzure
        ? [
            {
              value: "presigned",
              label: uiText("Presigned (7-day SAS URLs, private container)"),
            },
            {
              value: "public",
              label: uiText("Public (permanent URLs, container needs public read)"),
            },
          ]
        : provider === "firebase"
          ? [
              {
                value: "presigned",
                label: uiText("Presigned (7-day signed URLs, private bucket)"),
              },
              {
                value: "public",
                label: uiText("Public (permanent Firebase download URLs)"),
              },
            ]
          : provider === "gcs"
            ? [
                {
                  value: "presigned",
                  label: uiText("Presigned (7-day V4 signed URLs, private bucket)"),
                },
                {
                  value: "public",
                  label: uiText("Public (permanent URLs, bucket needs public read)"),
                },
              ]
            : [
                {
                  value: "presigned",
                  label: uiText("Presigned (7-day signed URLs, private bucket)"),
                },
                {
                  value: "public",
                  label: uiText("Public (permanent URLs, bucket needs public read)"),
                },
              ],
      this.objectStorageUrlModeSelect.value,
    );
  }

  private objectStorageSecretConfigured = false;

  setObjectStorageSecretConfigured(configured: boolean): void {
    this.objectStorageSecretConfigured = configured;
    this.objectStorageSecretStatus.replaceChildren(createKeyStatusBadge(configured));
    this.syncBusy();
  }

  getObjectStorageDraft(): SettingObjectStorageForm | null {
    const provider = this.getSelectedObjectStorageProvider();
    const needsRegion =
      provider === "amazon" ||
      provider === "tencent" ||
      provider === "volcengine";
    const region = needsRegion ? this.objectStorageRegionInput.value.trim() : "";
    const rawBucket = this.objectStorageBucketInput.value.trim();
    const bucket =
      provider === "gcs" || provider === "firebase"
        ? rawBucket.replace(/^gs:\/\//i, "").replace(/\/+$/, "")
        : rawBucket;
    const accessKeyId = this.objectStorageAccessKeyIdInput.value.trim();
    if (!needsRegion) {
      if (!bucket || !accessKeyId) return null;
    } else if (!region || !bucket || !accessKeyId) {
      return null;
    }
    return {
      provider,
      region,
      bucket,
      accessKeyId,
      endpoint: this.objectStorageEndpointInput.value.trim(),
      keyPrefix: this.objectStorageKeyPrefixInput.value.trim(),
      urlMode:
        this.objectStorageUrlModeSelect.value === "public"
          ? "public"
          : "presigned",
      enabled: this.objectStorageEnabledToggle.checked,
    };
  }

  getObjectStorageSecretDraft(): string {
    return this.objectStorageSecretInput.value;
  }

  clearObjectStorageSecretDraft(): void {
    this.objectStorageSecretInput.value = "";
  }

  getImageGenApiKeyDraft(): string {
    return this.imageGenApiKeyInput.value;
  }

  clearImageGenApiKeyDraft(): void {
    this.imageGenApiKeyInput.value = "";
  }

  private renderProviderList(): void {
    this.bindProviderDragReorder();
    reconcileKeyedChildren(this.providerListEl, this.providers, {
      key: (provider) => provider.id,
      signature: (provider) => {
        const brandKey = matchModelBrand(provider) ?? "server";
        return `${provider.name}|${provider.modelId}|${brandKey}|${provider.id === this.selectedProviderId ? 1 : 0}|${provider.id === this.activeProviderId ? 1 : 0}`;
      },
      create: (provider) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "setting-provider-row setting-llm-provider-row";
        row.dataset.llmProviderId = provider.id;
        row.setAttribute("role", "option");
        const brandSlot = document.createElement("span");
        brandSlot.className = "setting-llm-provider-brand";
        brandSlot.setAttribute("aria-hidden", "true");
        const title = document.createElement("span");
        title.className = "setting-provider-row-title";
        const meta = document.createElement("span");
        meta.className = "setting-provider-row-meta";
        const copy = document.createElement("span");
        copy.className = "setting-llm-provider-copy";
        copy.append(title, meta);
        const badge = document.createElement("span");
        badge.className = "setting-provider-active-badge";
        badge.textContent = uiText("Default");
        badge.title = uiText("Default for new tasks");
        const grip = document.createElement("span");
        grip.className = "setting-provider-row-grip";
        grip.setAttribute("aria-hidden", "true");
        grip.append(createLucideIcon(GripVertical, { size: 13 }));
        row.append(brandSlot, copy, badge, grip);
        row.addEventListener("click", () => {
          this.commitSelectedDetailToModel();
          this.selectProviderProfile(provider.id);
          this.renderProviderList();
          this.fillSelectedDetail();
          this.onSelectProvider?.(provider.id);
        });
        this.patchProviderRow(row, provider);
        return row;
      },
      update: (row, provider) => {
        this.patchProviderRow(row, provider);
      },
      empty: {
        key: "empty-providers",
        create: () => {
          const empty = document.createElement("div");
          empty.className = "setting-provider-list-empty";
          empty.textContent = uiText("No provider profiles configured.");
          return empty;
        },
      },
    });
  }

  private patchProviderRow(
    row: HTMLElement,
    provider: SettingProviderForm,
  ): void {
    row.title = `${provider.name} · ${provider.modelId}`;
    const selected = provider.id === this.selectedProviderId;
    row.classList.toggle("is-selected", selected);
    row.setAttribute("aria-selected", String(selected));
    const brand = matchModelBrand(provider);
    const brandKey = brand ?? "server";
    const brandSlot = row.querySelector<HTMLElement>(".setting-llm-provider-brand");
    if (brandSlot && brandSlot.dataset.brandKey !== brandKey) {
      brandSlot.dataset.brandKey = brandKey;
      brandSlot.replaceChildren(
        brand ? createBrandIcon(brand, 14) : createOriginalIcon(Server, { size: 15 }),
      );
    }
    const title = row.querySelector<HTMLElement>(".setting-provider-row-title");
    if (title && title.textContent !== provider.name) title.textContent = provider.name;
    const meta = row.querySelector<HTMLElement>(".setting-provider-row-meta");
    if (meta && meta.textContent !== provider.modelId) meta.textContent = provider.modelId;
    const badge = row.querySelector<HTMLElement>(".setting-provider-active-badge");
    if (badge) badge.hidden = provider.id !== this.activeProviderId;
  }

  private refreshImageInputOptions(
    desired?: "url" | "base64" | "file",
  ): void {
    const selected = this.providers.find(
      (p) => p.id === this.selectedProviderId,
    );
    const baseUrl = this.baseUrlInput.value.trim() || (selected?.baseUrl ?? "");
    const model = this.modelIdInput?.value?.trim() || selected?.modelId;
    const protocol = resolveLlmApiProtocol({
      baseUrl,
      ...(model ? { model } : {}),
      rawEndpoint: this.rawEndpointToggle.checked,
      ...normalizeLlmProviderOptions({ apiProtocol: this.apiProtocolSelect.value }),
    });
    const moonshot = isMoonshotProviderBaseUrl(baseUrl);
    const choices: Array<{ value: "url" | "base64" | "file"; label: string }> =
      protocol === "gemini"
        ? [{ value: "base64", label: "Base64" }]
        : moonshot
          ? [
              { value: "base64", label: "Base64" },
              { value: "file", label: uiText("Moonshot file upload (ms://)") },
            ]
          : [
              { value: "url", label: uiText("Image URL (via Cloud Storage)") },
              { value: "base64", label: "Base64" },
            ];
    const current =
      desired ??
      (this.imageInputSelect.value as "url" | "base64" | "file" | "");
    const valid =
      choices.some((c) => c.value === current)
        ? (current as "url" | "base64" | "file")
        : (choices[0]!.value as "url" | "base64" | "file");
    this.imageInputSelect.update(choices, valid);
  }

  private fillSelectedDetail(): void {
    const selected = this.providers.find(
      (p) => p.id === this.selectedProviderId,
    );
    this.providerEditor.hidden = !selected;
    this.providerTitle.textContent = selected?.name.trim() || uiText("Unnamed profile");
    this.setDefaultProviderButton.hidden = !selected || selected.id === this.activeProviderId;
    if (!selected) {
      this.nameInput.value = "";
      this.baseUrlInput.value = "";
      this.modelIdInput.value = "";
      this.updateModelIdBrandIcon(null);
      this.multimodalToggle.checked = false;
      syncSwitchAria(this.multimodalToggle);
      this.toolRoleImagesToggle.checked = false;
      this.toolRoleImagesToggle.disabled = true;
      syncSwitchAria(this.toolRoleImagesToggle);
      this.refreshImageInputOptions("url");
      this.imageInputSelect.disabled = true;
      this.rawEndpointToggle.checked = false;
      this.apiProtocolSelect.value = "auto";
      this.responsesToolsInput.value = "";
      this.responsesStatefulToggle.checked = false;
      this.syncResponsesToolToggles();
      this.refreshApiProtocol();
      syncSwitchAria(this.rawEndpointToggle);
      this.setApiKeyConfigured(false);
      this.detectProviderModelsButton.disabled = true;
      this.setDefaultProviderButton.disabled = true;
      return;
    }
    this.nameInput.value = selected.name;
    this.baseUrlInput.value = selected.baseUrl;
    this.modelIdInput.value = selected.modelId;
    this.updateModelIdBrandIcon(selected);
    this.multimodalToggle.checked = selected.supportsMultimodal === true;
    syncSwitchAria(this.multimodalToggle);
    this.toolRoleImagesToggle.checked = resolveToolRoleImageSupport(selected).enabled;
    this.toolRoleImagesToggle.disabled = selected.supportsMultimodal !== true;
    syncSwitchAria(this.toolRoleImagesToggle);
    this.rawEndpointToggle.checked = selected.rawEndpoint === true;
    this.apiProtocolSelect.value = selected.apiProtocol ?? "auto";
    this.refreshImageInputOptions(
      selected.imageInput === "base64" || selected.imageInput === "file"
        ? selected.imageInput
        : "url",
    );
    this.imageInputSelect.disabled = false;
    this.responsesToolsInput.value = selected.responsesTools?.length ? JSON.stringify(selected.responsesTools, null, 2) : "";
    this.responsesToolsInput.setCustomValidity("");
    this.responsesStatefulToggle.checked = resolveResponsesStateful(selected);
    this.syncResponsesToolToggles();
    syncSwitchAria(this.responsesStatefulToggle);
    this.refreshApiProtocol();
    syncSwitchAria(this.rawEndpointToggle);
    this.setApiKeyConfigured(
      this.apiKeyConfiguredByProviderId[selected.id] === true,
    );
  }

  private updateModelIdBrandIcon(source: ModelBrandSource | null): void {
    this.modelIdBrandIcon.replaceChildren();
    if (!source) return;
    const brand = matchModelBrand(source);
    if (brand) this.modelIdBrandIcon.append(createBrandIcon(brand, 14));
  }

  commitSelectedDetailToModel(): void {
    const selected = this.providers.find(
      (p) => p.id === this.selectedProviderId,
    );
    if (!selected) return;
    selected.name = this.nameInput.value.trim() || selected.name;
    selected.baseUrl = this.baseUrlInput.value.trim() || selected.baseUrl;
    selected.modelId = this.modelIdInput.value.trim() || selected.modelId;
    selected.supportsMultimodal = this.multimodalToggle.checked;
    const { toolRoleImages: _explicitToolRoleImages, ...providerInfo } = selected;
    const toolRoleImagesDefault = resolveToolRoleImageSupport(providerInfo).enabled;
    if (this.toolRoleImagesToggle.checked !== toolRoleImagesDefault) {
      selected.toolRoleImages = this.toolRoleImagesToggle.checked;
    } else {
      delete selected.toolRoleImages;
    }
    selected.imageInput =
      this.imageInputSelect.value === "base64" ||
      this.imageInputSelect.value === "file"
        ? this.imageInputSelect.value
        : "url";
    selected.rawEndpoint = this.rawEndpointToggle.checked;
    Object.assign(selected, normalizeLlmProviderOptions({
      apiProtocol: this.apiProtocolSelect.value,
      ...(typeof selected.responsesStateful === "boolean" ? { responsesStateful: this.responsesStatefulToggle.checked } : {}),
    }));
    if (this.validateResponsesTools()) {
      selected.responsesTools = normalizeLlmProviderOptions({ responsesTools: JSON.parse(this.responsesToolsInput.value.trim() || "[]") }).responsesTools ?? [];
    }
  }

  private refreshApiProtocol(): void {
    const model = this.modelIdInput?.value?.trim();
    const config = {
      baseUrl: this.baseUrlInput.value.trim(),
      ...(model ? { model } : {}),
      rawEndpoint: this.rawEndpointToggle.checked,
      ...normalizeLlmProviderOptions({ apiProtocol: this.apiProtocolSelect.value }),
    };
    const protocol = resolveLlmApiProtocol(config);
    const label =
      protocol === "responses"
        ? "Responses"
        : protocol === "gemini"
          ? "Gemini"
          : protocol === "anthropic"
            ? "Anthropic"
            : "Chat Completions";
    this.apiProtocolSelect.el.title = `${config.apiProtocol === "auto" ? uiText("Auto: ") : uiText("Selected: ")}${label} · ${modelEndpoint(config)}`;
    const isResponses = protocol === "responses";
    const isGemini = protocol === "gemini";
    const isAnthropic = protocol === "anthropic";
    this.responsesOptionsBlock.hidden = !isResponses && !isGemini && !isAnthropic;
    this.responsesStatefulRow.hidden = !isResponses;
    this.responsesImageGenerationRow.hidden = !isResponses;
    this.responsesUrlContextRow.hidden = !isGemini && !isAnthropic;
    this.responsesToolsInput.placeholder = isGemini
      ? '[{"type":"google_search"}]'
      : isAnthropic
        ? '[{"type":"web_search_20250305","name":"web_search"}]'
        : '[{"type":"web_search"}]';
    const selected = this.providers.find((provider) => provider.id === this.selectedProviderId);
    if (selected?.responsesStateful === undefined) {
      this.responsesStatefulToggle.checked = resolveResponsesStateful(config);
      syncSwitchAria(this.responsesStatefulToggle);
    }
    this.refreshImageInputOptions();
  }

  validateResponsesTools(): boolean {
    try {
      const value: unknown = JSON.parse(this.responsesToolsInput.value.trim() || "[]");
      if (!Array.isArray(value) || value.some((item) => !item || typeof item !== "object" || Array.isArray(item) || typeof item.type !== "string" || !item.type.trim())) {
        throw new Error("Enter a JSON array of tools, each with a type.");
      }
      this.responsesToolsInput.setCustomValidity("");
      return true;
    } catch (error) {
      this.responsesToolsInput.setCustomValidity(error instanceof SyntaxError ? "Hosted tools must be valid JSON." : String((error as Error).message));
      return false;
    }
  }

  private matchesHostedToolFamily(
    family: "web_search" | "url_context" | "code_interpreter" | "image_generation",
    tool: { type?: unknown },
  ): boolean {
    const raw = typeof tool.type === "string" ? tool.type.trim() : "";
    if (!raw) return false;
    if (family === "web_search") {
      return (
        raw === "web_search" ||
        raw === "web_search_preview" ||
        raw === "google_search" ||
        /^web_search_\d{8}$/.test(raw)
      );
    }
    if (family === "url_context") {
      return (
        raw === "url_context" ||
        raw === "web_fetch" ||
        /^web_fetch_\d{8}$/.test(raw)
      );
    }
    if (family === "code_interpreter") {
      return (
        raw === "code_interpreter" ||
        raw === "code_execution" ||
        /^code_execution_\d{8}$/.test(raw)
      );
    }
    return raw === "image_generation";
  }

  private syncResponsesToolToggles(): void {
    const tools = normalizeLlmProviderOptions({ responsesTools: JSON.parse(this.responsesToolsInput.value.trim() || "[]") }).responsesTools ?? [];
    for (const [input, family] of [
      [this.responsesWebSearchToggle, "web_search"],
      [this.responsesUrlContextToggle, "url_context"],
      [this.responsesCodeExecutionToggle, "code_interpreter"],
      [this.responsesImageGenerationToggle, "image_generation"],
    ] as const) {
      input.checked = tools.some((tool) => this.matchesHostedToolFamily(family, tool));
      syncSwitchAria(input);
    }
  }

  private setResponsesToolEnabled(type: "web_search" | "url_context" | "code_interpreter" | "image_generation", input: HTMLInputElement): void {
    if (!this.validateResponsesTools()) {
      input.checked = !input.checked;
      syncSwitchAria(input);
      this.responsesToolsInput.reportValidity();
      return;
    }
    const model = this.modelIdInput?.value?.trim();
    const protocol = resolveLlmApiProtocol({
      baseUrl: this.baseUrlInput.value.trim(),
      ...(model ? { model } : {}),
      rawEndpoint: this.rawEndpointToggle.checked,
      ...normalizeLlmProviderOptions({ apiProtocol: this.apiProtocolSelect.value }),
    });
    const defaultEntry = (): Record<string, unknown> => {
      if (protocol === "gemini") {
        if (type === "web_search") return { type: "google_search" };
        if (type === "url_context") return { type: "url_context" };
        if (type === "code_interpreter") return { type: "code_execution" };
      }
      if (protocol === "anthropic") {
        if (type === "web_search") return { type: "web_search_20250305", name: "web_search" };
        if (type === "url_context") return { type: "web_fetch_20250910", name: "web_fetch" };
        if (type === "code_interpreter") return { type: "code_execution_20250825", name: "code_execution" };
      }
      return type === "code_interpreter" ? { type, container: { type: "auto" } } : { type };
    };
    const tools = normalizeLlmProviderOptions({ responsesTools: JSON.parse(this.responsesToolsInput.value.trim() || "[]") }).responsesTools ?? [];
    const matches = (tool: { type?: unknown }): boolean => this.matchesHostedToolFamily(type, tool);
    const next = input.checked
      ? tools.some(matches) ? tools : [...tools, defaultEntry()]
      : tools.filter((tool) => !matches(tool));
    this.responsesToolsInput.value = JSON.stringify(next, null, 2);
    this.syncResponsesToolToggles();
    this.responsesToolsInput.dispatchEvent(new Event("input", { bubbles: true }));
  }

  setApiKeyConfigured(configured: boolean, providerId = this.selectedProviderId): void {
    if (providerId) this.apiKeyConfiguredByProviderId[providerId] = configured;
    if (providerId !== this.selectedProviderId) return;
    this.apiKeyStatus.replaceChildren(createKeyStatusBadge(configured));
    this.clearApiKeyButton.hidden = !configured;
    this.syncBusy();
  }

  getSelectedProviderId(): string {
    return this.selectedProviderId;
  }

  getProvidersDraft(): SettingProviderForm[] {
    this.commitSelectedDetailToModel();
    return this.providers.map((p) => ({ ...p }));
  }

  getActiveProviderId(): string {
    return this.activeProviderId;
  }

  private selectProviderProfile(id: string): void {
    if (this.selectedProviderId !== id) this.clearApiKeyDraft();
    this.selectedProviderId = id;
  }

  setProvidersLocal(
    providers: SettingProviderForm[],
    selectedId: string,
    activeId: string,
  ): void {
    this.providers = providers.map((p) => ({ ...p }));
    this.selectProviderProfile(selectedId);
    this.activeProviderId = activeId;
    this.renderProviderList();
    this.fillSelectedDetail();
    this.syncNewTaskReasoningLevels();
  }

  private syncNewTaskReasoningLevels(): void {
    const active =
      this.providers.find((p) => p.id === this.activeProviderId) ??
      this.providers[0];
    const level = this.newTaskReasoningSeg.getLevel();
    this.newTaskReasoningSeg.setLevels(
      effortLevelsForProvider(active?.baseUrl ?? "", active?.modelId),
    );
    this.newTaskReasoningSeg.setLevel(level);
  }

  refreshProviderList(): void {
    this.renderProviderList();
  }

  private bindProviderDragReorder(): void {
    if (this.providerDragBound) return;
    this.providerDragBound = true;
    this.providerListEl.addEventListener(
      "pointerdown",
      this.handleProviderListPointerDown,
    );
    this.providerListEl.addEventListener(
      "click",
      (event) => {
        if (!this.suppressNextRowClick) return;
        this.suppressNextRowClick = false;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
  }

  private readonly handleProviderListPointerDown = (
    event: PointerEvent,
  ): void => {
    if (!event.isPrimary || event.button !== 0) return;
    if (this.providers.length < 2 || this.providerDrag) return;
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>(".setting-provider-row");
    if (!row) return;
    const rows = Array.from(
      this.providerListEl.querySelectorAll<HTMLElement>(
        ".setting-provider-row",
      ),
    );
    const sourceIndex = rows.indexOf(row);
    if (sourceIndex < 0) return;
    const rect = row.getBoundingClientRect();
    const listTop = this.providerProfilesScrollEl.getBoundingClientRect().top;
    const scrollTop = this.providerProfilesScrollEl.scrollTop;
    this.providerDrag = {
      pointerId: event.pointerId,
      sourceRow: row,
      sourceIndex,
      rows,
      geometry: rows.map((el) => {
        const r = el.getBoundingClientRect();
        return {
          top: r.top - listTop + scrollTop,
          height: r.height,
        };
      }),
      stepPx: rows[0]!.getBoundingClientRect().height + PROVIDER_ROW_GAP_PX,
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetY: event.clientY - rect.top,
      started: false,
      insertIndex: sourceIndex,
      ghost: null,
      frame: null,
      lastClientY: event.clientY,
    };
    window.addEventListener("pointermove", this.handleProviderDragMove);
    window.addEventListener("pointerup", this.handleProviderDragEnd);
    window.addEventListener("pointercancel", this.handleProviderDragCancel);
    window.addEventListener("keydown", this.handleProviderDragKeydown, true);
    window.addEventListener("blur", this.handleWindowBlurDuringDrag);
  };

  private readonly handleWindowBlurDuringDrag = (): void => {
    const drag = this.providerDrag;
    if (!drag) return;
    this.finishProviderDrag(drag, false);
  };

  private readonly handleProviderDragMove = (event: PointerEvent): void => {
    const drag = this.providerDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.started) {
      const dist = Math.hypot(
        event.clientX - drag.startX,
        event.clientY - drag.startY,
      );
      if (dist < PROVIDER_DRAG_START_THRESHOLD_PX) return;
      this.beginProviderDragVisual(drag);
    }
    drag.lastClientY = event.clientY;
  };

  private readonly handleProviderDragEnd = (event: PointerEvent): void => {
    const drag = this.providerDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const moved = drag.started && drag.insertIndex !== drag.sourceIndex;
    this.finishProviderDrag(drag, moved);
  };

  private readonly handleProviderDragCancel = (event: PointerEvent): void => {
    const drag = this.providerDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    this.finishProviderDrag(drag, false);
  };

  private readonly handleProviderDragKeydown = (
    event: KeyboardEvent,
  ): void => {
    if (!this.providerDrag || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.finishProviderDrag(this.providerDrag, false);
  };

  private beginProviderDragVisual(drag: ProviderDragState): void {
    drag.started = true;
    const rect = drag.sourceRow.getBoundingClientRect();
    const ghost = drag.sourceRow.cloneNode(true) as HTMLElement;
    ghost.classList.add("is-drag-ghost");
    ghost.removeAttribute("role");
    ghost.style.width = `${rect.width}px`;
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    document.body.append(ghost);
    drag.ghost = ghost;
    drag.sourceRow.classList.add("is-drag-source");
    document.body.classList.add("provider-drag-active");
    drag.frame = requestAnimationFrame(this.tickProviderDrag);
  }

  private readonly tickProviderDrag = (): void => {
    const drag = this.providerDrag;
    if (!drag?.started) return;
    if (!drag.sourceRow.isConnected) {
      this.finishProviderDrag(drag, false);
      return;
    }
    this.applyProviderAutoScroll(drag);
    this.updateProviderDragPosition(drag);
    drag.frame = requestAnimationFrame(this.tickProviderDrag);
  };

  private applyProviderAutoScroll(drag: ProviderDragState): void {
    const el = this.providerProfilesScrollEl;
    if (el.scrollHeight <= el.clientHeight) return;
    const rect = el.getBoundingClientRect();
    let ratio = 0;
    const distTop = drag.lastClientY - rect.top;
    const distBottom = rect.bottom - drag.lastClientY;
    if (distTop >= 0 && distTop < PROVIDER_EDGE_SCROLL_PX) {
      ratio = -(PROVIDER_EDGE_SCROLL_PX - distTop) / PROVIDER_EDGE_SCROLL_PX;
    } else if (
      distBottom >= 0 &&
      distBottom < PROVIDER_EDGE_SCROLL_PX
    ) {
      ratio =
        (PROVIDER_EDGE_SCROLL_PX - distBottom) / PROVIDER_EDGE_SCROLL_PX;
    }
    if (ratio === 0) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    const next = Math.min(
      maxScroll,
      Math.max(0, el.scrollTop + ratio * PROVIDER_EDGE_SCROLL_SPEED_PX),
    );
    el.scrollTop = next;
  }

  private updateProviderDragPosition(drag: ProviderDragState): void {
    if (!drag.ghost) return;
    const dy = drag.lastClientY - drag.startY;
    drag.ghost.style.transform = `translate3d(0, ${dy.toFixed(1)}px, 0) scale(1.02)`;

    const listTop = this.providerProfilesScrollEl.getBoundingClientRect().top;
    const pointerContentY =
      drag.lastClientY - listTop + this.providerProfilesScrollEl.scrollTop;
    let rank = 0;
    for (let d = 0; d < drag.rows.length; d++) {
      if (d === drag.sourceIndex) continue;
      const g = drag.geometry[d]!;
      if (pointerContentY > g.top + g.height / 2) rank++;
    }
    const insertIndex = Math.min(rank, drag.rows.length - 1);
    if (insertIndex !== drag.insertIndex) {
      drag.insertIndex = insertIndex;
      this.applyProviderSlotShifts(drag);
    }
  }

  private applyProviderSlotShifts(drag: ProviderDragState): void {
    const s = drag.sourceIndex;
    for (let d = 0; d < drag.rows.length; d++) {
      if (d === s) continue;
      const r = d < s ? d : d - 1;
      const dir = (r >= drag.insertIndex ? 1 : 0) - (r >= s ? 1 : 0);
      const row = drag.rows[d]!;
      row.style.transform =
        dir === 0 ? "" : `translate3d(0, ${(dir * drag.stepPx).toFixed(1)}px, 0)`;
    }
  }

  private finishProviderDrag(
    drag: ProviderDragState,
    commit: boolean,
  ): void {
    this.providerDrag = null;
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    window.removeEventListener("pointermove", this.handleProviderDragMove);
    window.removeEventListener("pointerup", this.handleProviderDragEnd);
    window.removeEventListener("pointercancel", this.handleProviderDragCancel);
    window.removeEventListener(
      "keydown",
      this.handleProviderDragKeydown,
      true,
    );
    window.removeEventListener("blur", this.handleWindowBlurDuringDrag);
    drag.ghost?.remove();
    drag.sourceRow.classList.remove("is-drag-source");
    for (const row of drag.rows) row.style.transform = "";
    document.body.classList.remove("provider-drag-active");
    if (drag.started) {
      this.suppressNextRowClick = true;
      window.setTimeout(() => {
        this.suppressNextRowClick = false;
      }, 0);
    }
    if (!commit) return;

    const moved = this.providers[drag.sourceIndex];
    if (!moved) {
      this.renderProviderList();
      return;
    }
    const others = this.providers.filter(
      (_, i) => i !== drag.sourceIndex,
    );
    const next: SettingProviderForm[] = [];
    let oi = 0;
    for (let slot = 0; slot < this.providers.length; slot++) {
      next.push(slot === drag.insertIndex ? moved : others[oi++]!);
    }
    this.providers = next;
    this.renderProviderList();
    this.onProviderOrderChange?.();
  }

  getApiKeyDraft(): string {
    return this.apiKeyInput.value;
  }

  clearApiKeyDraft(): void {
    this.apiKeyInput.value = "";
  }

  getPermissionsValues(): {
    fullPermissionsDefault: boolean;
    autoSkillSummarizeDefault: boolean;
    autoApproveSkillUpdates: boolean;
  } {
    return {
      fullPermissionsDefault: this.fullPermissionsToggle.checked,
      autoSkillSummarizeDefault: this.autoSkillSummarizeToggle.checked,
      autoApproveSkillUpdates: this.autoApproveSkillUpdatesToggle.checked,
    };
  }

  getSidebarNavValues(): SidebarNavConfig {
    return this.sidebarNavCard.getValue();
  }

  getAutoDecideValues(): {
    autoDecideApprovals: boolean;
    autoDecideStrictness: "cautious" | "standard" | "aggressive";
  } {
    const strictness = this.autoDecideStrictnessSelect.value;
    return {
      autoDecideApprovals: this.autoDecideToggle.checked === true,
      autoDecideStrictness:
        strictness === "cautious" || strictness === "aggressive"
          ? strictness
          : "standard",
    };
  }

  setAutoDecideAvailability(available: boolean): void {
    this.autoDecideAvailable = available;
    this.autoDecideGuidance.textContent = available
      ? uiText("In Safe Mode the decision model approves or rejects confirmations for you, and only clearly safe actions run without a card.")
      : uiText("Add a decision model under Models to enable this.");
    this.syncBusy();
  }

  getShellSafetyValues(): { enabled: boolean; fatalPolicy: "ask" | "block" } {
    return {
      enabled: this.shellSafetyToggle.checked,
      fatalPolicy:
        this.shellSafetyPolicySelect.value === "block" ? "block" : "ask",
    };
  }

  setShellSafety(options: {
    enabled: boolean;
    fatalPolicy: "ask" | "block";
  }): void {
    this.shellSafetyToggle.checked = options.enabled;
    syncSwitchAria(this.shellSafetyToggle);
    this.shellSafetyPolicySelect.value = options.fatalPolicy;
  }

  getComposerDefaultsValues(): {
    composerInfinite: boolean;
    reasoningEffort: ReasoningEffortLevel;
  } {
    return {
      composerInfinite: this.newTaskInfiniteToggle.checked,
      reasoningEffort: this.newTaskReasoningSeg.getLevel(),
    };
  }

  getAppearanceValues(): {
    themeId: ThemeId;
    uiLanguage: "en" | "zh";
    accentColor: string;
    uiFontScale: number;
    chatFontScale: number;
  } {
    const value = this.themeSelect.value;
    return {
      themeId: (THEMES.some((theme) => theme.id === value) ? value : "dark") as ThemeId,
      uiLanguage: this.uiLanguageSelect.value === "zh" ? "zh" : "en",
      accentColor: this.accentPicker.value,
      uiFontScale: parseFloat(this.uiFontScaleSelect.value) || 1,
      chatFontScale: parseFloat(this.chatFontScaleSelect.value) || 1,
    };
  }

  private refreshLlmUserAgentPreview(): void {
    const header = buildLlmUserAgent(
      resolveLlmUserAgentAppName(this.llmUserAgentNameInput.value),
      this.appVersion,
      formatLlmUserAgentPlatform(
        window.jellybot?.platform ?? "",
        window.jellybot?.arch ?? "",
      ),
    );
    this.llmUserAgentPreview.textContent = uiText(
      "Sent as {header}. Version and platform are added automatically.",
      { header },
    );
  }

  getAgentValues(): {
    contextLimitTokens: number;
    compactTriggerRatio: number;
    iterationProtectRawIterationCount: number;
    iterationProtectTokenRatio: number;
    maxModelIterations: number;
    maxTurnTokens: number;
    llmRequestTimeoutMs: number;
    llmUserAgentName: string;
    toolStatsEnabled: boolean;
    environmentContext: SettingFormState["environmentContext"];
  } {
    return {
      contextLimitTokens: Number(this.contextLimitInput.value),
      compactTriggerRatio: Number(this.compactTriggerRatioInput.value),
      iterationProtectRawIterationCount: Number(
        this.iterationProtectRawIterationCountInput.value,
      ),
      iterationProtectTokenRatio: Number(this.iterationProtectTokenRatioInput.value),
      maxModelIterations: Number(this.maxRoundsInput.value),
      maxTurnTokens: Number(this.maxTurnTokensInput.value),
      llmRequestTimeoutMs: Math.round(
        Number(this.llmRequestTimeoutInput.value) * 1000,
      ),
      llmUserAgentName: resolveLlmUserAgentAppName(this.llmUserAgentNameInput.value),
      toolStatsEnabled: this.toolStatsEnabledToggle.checked,
      environmentContext: {
        workspace: this.envWorkspaceToggle.checked,
        timezone: this.envTimezoneToggle.checked,
        locale: this.envLocaleToggle.checked,
        location: this.envLocationToggle.checked,
        repository: this.envRepositoryToggle.checked,
      },
    };
  }

  getMemoryValues(): {
    userMemoryAutoExtract: boolean;
    userMemoryProfile: string;
  } {
    return {
      userMemoryAutoExtract: this.userMemoryAutoExtractToggle.checked,
      userMemoryProfile: this.userMemoryProfileInput.value,
    };
  }

  setUserMemoryProfile(profile: string): void {
    this.userMemoryProfileInput.value = profile;
  }

  setStorageUsage(usage: StorageUsage | null): void {
    const rows = this.storageUsageRows;
    const totals = rows.map(({ key }) => (usage ? Math.max(0, usage[key].bytes) : 0));
    const loadedTotal = totals.reduce((sum, value) => sum + value, 0);
    const shares = storageShares(totals);
    this.storageTotalValue.textContent = usage ? formatBytes(loadedTotal) : "—";
    let cursor = 0;
    rows.forEach((row, index) => {
      const bytes = totals[index] ?? 0;
      const start = cursor;
      cursor += bytes;
      row.segment.style.display = bytes > 0 ? "" : "none";
      row.segment.style.flexGrow = String(bytes);
      row.segment.style.setProperty(
        "--setting-storage-shift",
        String(-(start / Math.max(1, loadedTotal))),
      );
      row.swatch.style.setProperty(
        "--setting-storage-color",
        storageRampColor((start + bytes / 2) / Math.max(1, loadedTotal)),
      );
      row.files.textContent = usage
        ? uiText("{files} files", { files: storageFileCountFormat.format(usage[row.key].files) })
        : "—";
      row.value.textContent = usage ? formatBytes(bytes) : "—";
      row.share.textContent = usage && loadedTotal > 0 ? `${shares[index] ?? 0}%` : "—";
    });
  }

  setCardStatus(
    card: SettingCardId,
    message: string | null,
    kind: "ok" | "error" | "info" = "info",
  ): void {
    const el = this.statusByCard[card];
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      el.className = "setting-card-status";
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.className = `setting-card-status is-${kind}`;
  }

  setBusy(card: SettingCardId | null): void {
    this.busyCard = card;
    this.syncBusy();
  }

  private syncBusy(): void {
    const providersBusy = this.busyCard === "providers";
    const visionBusy = this.busyCard === "vision";
    const completionBusy = this.busyCard === "completion";
    const imageGenBusy = this.busyCard === "imagegen";
    const objectStorageBusy = this.busyCard === "objectstorage";
    const safetyBusy = this.busyCard === "safety";
    const agentBusy = this.busyCard === "agent";
    const userBusy = this.busyCard === "user";
    const storageBusy = this.busyCard === "storage";
    const backupBusy = this.busyCard === "backup";
    const keyConfigured =
      this.apiKeyConfiguredByProviderId[this.selectedProviderId] === true;

    this.addProviderButton.disabled = providersBusy;
    this.saveProvidersButton.disabled = providersBusy || !this.selectedProviderId;
    this.detectProviderModelsButton.disabled = !this.selectedProviderId;
    this.deleteProviderButton.disabled =
      providersBusy || this.providers.length <= 1;
    this.setDefaultProviderButton.disabled =
      providersBusy ||
      !this.selectedProviderId ||
      this.selectedProviderId === this.activeProviderId;
    this.clearApiKeyButton.disabled = providersBusy || !keyConfigured;
    this.visionProviderSelect.disabled = visionBusy;
    this.completionProviderSelect.disabled = completionBusy;
    const imageGenKeyConfigured =
      this.imageGenApiKeyConfiguredByProviderId[
        this.selectedImageGenProviderId
      ] === true;
    this.addImageGenProviderButton.disabled = imageGenBusy;
    this.saveImageGenButton.disabled = imageGenBusy || this.imageGenProviders.length === 0;
    this.deleteImageGenProviderButton.disabled =
      imageGenBusy || this.imageGenProviders.length === 0;
    this.setActiveImageGenProviderButton.disabled =
      imageGenBusy ||
      !this.selectedImageGenProviderId ||
      this.selectedImageGenProviderId === this.activeImageGenProviderId;
    this.clearImageGenApiKeyButton.disabled =
      imageGenBusy || !imageGenKeyConfigured;
    this.clearObjectStorageButton.disabled = objectStorageBusy;
    this.clearObjectStorageSecretButton.disabled =
      objectStorageBusy || !this.objectStorageSecretConfigured;
    this.objectStorageTestButton.disabled = objectStorageBusy;
    this.shellSafetyToggle.disabled = safetyBusy;
    this.shellSafetyPolicySelect.disabled = safetyBusy;
    const autoDecideBusy = this.busyCard === "safety";
    this.autoDecideToggle.disabled = autoDecideBusy || !this.autoDecideAvailable;
    this.autoDecideStrictnessSelect.disabled =
      autoDecideBusy ||
      !this.autoDecideAvailable ||
      !this.autoDecideToggle.checked;
    this.toolStatsEnabledToggle.disabled = agentBusy;
    this.syncModeControls();
    this.envWorkspaceToggle.disabled = agentBusy;
    this.envTimezoneToggle.disabled = agentBusy;
    this.envLocaleToggle.disabled = agentBusy;
    this.envLocationToggle.disabled = agentBusy;
    this.envRepositoryToggle.disabled = agentBusy;
    this.userMemoryAutoExtractToggle.disabled = userBusy;
    this.userMemoryProfileInput.disabled = userBusy;
    this.resetUserPromptButton.disabled = userBusy;
    this.clearMemoryButton.disabled = userBusy;
    this.cleanupButton.disabled = storageBusy;
    this.exportBackupButton.disabled = backupBusy;
    this.chooseBackupButton.disabled = backupBusy;
    this.applyBackupButton.disabled = backupBusy;

    const actionBusy: [HTMLButtonElement, boolean][] = [
      [this.addProviderButton, providersBusy],
      [this.saveProvidersButton, providersBusy && !!this.selectedProviderId],
      [this.deleteProviderButton, providersBusy && this.providers.length > 1],
      [
        this.setDefaultProviderButton,
        providersBusy && !!this.selectedProviderId &&
          this.selectedProviderId !== this.activeProviderId,
      ],
      [this.clearApiKeyButton, providersBusy && keyConfigured],
      [this.addImageGenProviderButton, imageGenBusy],
      [this.saveImageGenButton, imageGenBusy && this.imageGenProviders.length > 0],
      [
        this.deleteImageGenProviderButton,
        imageGenBusy && this.imageGenProviders.length > 0,
      ],
      [
        this.setActiveImageGenProviderButton,
        imageGenBusy && !!this.selectedImageGenProviderId &&
          this.selectedImageGenProviderId !== this.activeImageGenProviderId,
      ],
      [this.clearImageGenApiKeyButton, imageGenBusy && imageGenKeyConfigured],
      [this.clearObjectStorageButton, objectStorageBusy],
      [
        this.clearObjectStorageSecretButton,
        objectStorageBusy && this.objectStorageSecretConfigured,
      ],
      [this.resetUserPromptButton, userBusy],
      [this.clearMemoryButton, userBusy],
      [this.cleanupButton, storageBusy],
      [this.applyBackupButton, backupBusy && !this.applyBackupButton.hidden],
    ];
    for (const [button, busy] of actionBusy) {
      button.setAttribute("aria-busy", String(busy));
    }
  }
}
