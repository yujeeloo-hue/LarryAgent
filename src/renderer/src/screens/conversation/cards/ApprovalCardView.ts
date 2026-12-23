import { Ban, Check, ChevronDown, CircleHelp, LoaderCircle, RotateCcw, ShieldAlert, Timer } from "lucide";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { t } from "../../../../../i18n/t.js";
import type { ToolApprovalExplanation } from "../../../../../agent/ipcTypes.js";
import type { ToolConfirmationSource } from "../../../../../tools/types.js";

export type ApprovalCardRisk = {
  fatal: boolean;
  reason: string;
  trashRewrite: boolean;
};

export type ApprovalCardInput = {
  requestId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  expiresAt: number;
  risk?: ApprovalCardRisk;
  source?: ToolConfirmationSource;
  onAllow: () => void;
  onDeny: () => void;
  onExplain?: () => Promise<ToolApprovalExplanation | null>;
};

function summarizeArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (entries.length === 0) return t("No arguments");
  return entries
    .slice(0, 4)
    .map(([key, value]) => {
      const raw =
        typeof value === "string" ? value : JSON.stringify(value) ?? "null";
      const clipped = raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
      return `${key}: ${clipped}`;
    })
    .join("\n");
}

function secondsLeft(expiresAt: number): number {
  return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
}

let countdownTicker: ReturnType<typeof setInterval> | null = null;

function ensureCountdownTicker(): void {
  if (countdownTicker !== null) return;
  countdownTicker = setInterval(() => {
    const nodes = document.querySelectorAll<HTMLElement>(
      ".content-card-approval-countdown",
    );
    if (nodes.length === 0) {
      if (countdownTicker !== null) clearInterval(countdownTicker);
      countdownTicker = null;
      return;
    }
    for (const node of nodes) {
      const expiresAt = Number(node.dataset.expiresAt ?? 0);
      const label = node.querySelector<HTMLElement>(
        ".content-card-approval-countdown-label",
      );
      if (label) label.textContent = t("Auto-deny in {value}s", { value: secondsLeft(expiresAt) });
    }
  }, 500);
}

function addCommandExplanation(
  body: HTMLElement,
  label: HTMLElement,
  input: Pick<ApprovalCardInput, "requestId" | "expiresAt">,
  onExplain: NonNullable<ApprovalCardInput["onExplain"]>,
): void {
  const header = document.createElement("div");
  header.className = "content-card-approval-command-header";
  label.replaceWith(header);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "content-card-approval-explain";
  header.append(label, button);

  const panel = document.createElement("div");
  panel.id = `approval-explanation-${input.requestId}`;
  panel.className = "content-card-approval-explanation";
  const heading = document.createElement("div");
  heading.className = "content-card-approval-body-label";
  heading.textContent = t("AI explanation");
  const description = document.createElement("p");
  description.dir = "auto";
  panel.append(heading, description);
  button.setAttribute("aria-controls", panel.id);

  const announcement = document.createElement("div");
  announcement.className = "visually-hidden";
  announcement.setAttribute("role", "status");
  body.append(panel, announcement);

  type State = "idle" | "loading" | "expanded" | "collapsed" | "error";
  const labels: Record<State, string> = {
    idle: t("Explain command"),
    loading: t("Explaining…"),
    expanded: t("Hide explanation"),
    collapsed: t("Show explanation"),
    error: t("Retry explanation"),
  };
  let state: State = "idle";
  let result: ToolApprovalExplanation | null = null;
  function show(next: State): void {
    state = next;
    panel.hidden = next !== "expanded" && next !== "error";
    panel.dataset.state = next;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    button.setAttribute("aria-disabled", String(next === "loading"));
    button.replaceChildren(
      createLucideIcon(next === "loading" ? LoaderCircle : next === "error" ? RotateCcw : CircleHelp, { size: 13 }),
      document.createTextNode(labels[next]),
    );
    heading.hidden = next === "error";
    if (next === "expanded" && result) {
      description.lang = result.language;
      description.textContent = result.text;
    } else if (next === "error") {
      description.removeAttribute("lang");
      description.textContent = t("Couldn’t generate an explanation. Try again while this request is pending.");
    }
    announcement.lang = next === "expanded" ? result?.language ?? "" : "";
    announcement.textContent = next === "loading" ? labels.loading : panel.hidden ? "" : description.textContent;
  }

  button.onclick = async () => {
    if (state === "loading" || Date.now() >= input.expiresAt) return;
    if (result) {
      show(state === "expanded" ? "collapsed" : "expanded");
      return;
    }
    show("loading");
    try {
      result = await onExplain();
    } catch {
      result = null;
    }
    if (body.isConnected && Date.now() < input.expiresAt) show(result ? "expanded" : "error");
  };
  show("idle");
}

export function createApprovalCard(input: ApprovalCardInput): HTMLElement {
  const card = document.createElement("div");
  card.className = "content-card content-card-approval";
  card.dataset.requestId = input.requestId;
  const isForceAsk = input.source === "force_ask";
  card.dataset.tone = isForceAsk
    ? "high"
    : input.risk
      ? input.risk.fatal
        ? "fatal"
        : "high"
      : "plain";

  const header = document.createElement("div");
  header.className = "content-card-approval-header";

  const icon = document.createElement("div");
  icon.className = "content-card-approval-icon";
  icon.append(createLucideIcon(ShieldAlert, { size: 16 }));

  const headtext = document.createElement("div");
  headtext.className = "content-card-approval-headtext";
  const title = document.createElement("div");
  title.className = "content-card-approval-title";
  title.textContent = isForceAsk
    ? t("Protected control-plane file")
    : t("Permission required");
  const tool = document.createElement("div");
  tool.className = "content-card-approval-tool";
  tool.textContent = input.toolName;
  headtext.append(title, tool);

  header.append(icon, headtext);
  if (isForceAsk) {
    const chip = document.createElement("span");
    chip.className = "content-card-approval-chip";
    chip.textContent = t("Manual approval required");
    header.append(chip);
  } else if (input.risk) {
    const chip = document.createElement("span");
    chip.className = "content-card-approval-chip";
    chip.textContent = input.risk.fatal ? t("Fatal") : t("High risk");
    header.append(chip);
  }

  let reasonEl: HTMLElement | null = null;
  if (input.risk || isForceAsk) {
    const reason = document.createElement("div");
    reason.className = "content-card-approval-reason";
    const riskLine = document.createElement("p");
    riskLine.className = "content-card-approval-reason-risk";
    riskLine.textContent =
      input.risk?.reason ??
      t("Ignores Always Allow cache and Auto-approval.");
    reason.append(riskLine);
    if (isForceAsk && input.risk?.reason) {
      const extraLine = document.createElement("p");
      extraLine.className = "content-card-approval-reason-rewrite";
      extraLine.textContent = t("Ignores Always Allow cache and Auto-approval.");
      reason.append(extraLine);
    }
    if (input.risk?.trashRewrite) {
      const rewriteLine = document.createElement("p");
      rewriteLine.className = "content-card-approval-reason-rewrite";
      rewriteLine.textContent =
        t("Allowing runs the recoverable variant instead — targets move to the Trash.");
      reason.append(rewriteLine);
    }
    reasonEl = reason;
  }

  const command =
    typeof input.arguments.command === "string"
      ? input.arguments.command
      : null;
  const body = document.createElement("div");
  body.className = "content-card-approval-body";
  const bodyLabel = document.createElement("div");
  bodyLabel.className = "content-card-approval-body-label";
  bodyLabel.textContent = command === null ? t("Arguments") : t("Command");
  const bodyPre = document.createElement("pre");
  if (command !== null) {
    const prompt = document.createElement("span");
    prompt.className = "content-card-approval-prompt";
    prompt.textContent = "$  ";
    bodyPre.append(prompt, document.createTextNode(command));
  } else {
    bodyPre.textContent = summarizeArgs(input.arguments);
  }
  body.append(bodyLabel, bodyPre);
  if (command !== null && input.onExplain) {
    addCommandExplanation(body, bodyLabel, input, input.onExplain);
  }

  const details = document.createElement("details");
  details.className = "content-card-approval-details";
  const detailsSummary = document.createElement("summary");
  detailsSummary.append(
    createLucideIcon(ChevronDown, { size: 14 }),
    document.createTextNode(t("Full arguments")),
  );
  const pre = document.createElement("pre");
  pre.className = "content-card-tool-json";
  pre.textContent = JSON.stringify(input.arguments, null, 2);
  details.append(detailsSummary, pre);

  const foot = document.createElement("div");
  foot.className = "content-card-approval-foot";

  const countdown = document.createElement("span");
  countdown.className = "content-card-approval-countdown";
  countdown.dataset.expiresAt = String(input.expiresAt);
  countdown.append(createLucideIcon(Timer, { size: 12 }));
  const countdownLabel = document.createElement("span");
  countdownLabel.className = "content-card-approval-countdown-label";
  countdownLabel.textContent = t("Auto-deny in {value}s", { value: secondsLeft(input.expiresAt) });
  countdown.append(countdownLabel);
  ensureCountdownTicker();

  const actions = document.createElement("div");
  actions.className = "content-card-approval-actions";

  const deny = document.createElement("button");
  deny.type = "button";
  deny.className = "content-card-approval-deny";
  const denyFill = document.createElement("span");
  denyFill.className = "content-card-approval-deny-fill";
  denyFill.style.setProperty(
    "animation-duration",
    `${Math.max(0, input.expiresAt - Date.now())}ms`,
  );
  const denyLabel = document.createElement("span");
  denyLabel.className = "content-card-approval-deny-label";
  denyLabel.append(
    createLucideIcon(Ban, { size: 13 }),
    document.createTextNode(t("Deny")),
  );
  deny.append(denyFill, denyLabel);
  deny.addEventListener("click", () => input.onDeny());

  const allow = document.createElement("button");
  allow.type = "button";
  allow.className = "content-card-approval-allow action-primary";
  allow.append(
    createLucideIcon(Check, { size: 13 }),
    document.createTextNode(t("Allow")),
  );
  allow.addEventListener("click", () => input.onAllow());

  actions.append(deny, allow);
  foot.append(countdown, actions);
  card.append(...(reasonEl ? [header, reasonEl] : [header]), body, details, foot);
  return card;
}
