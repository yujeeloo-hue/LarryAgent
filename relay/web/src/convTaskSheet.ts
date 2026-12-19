import { el } from "./render.js";
import { icon } from "./icons.js";
import { createPlanCard, type PlanSnapshot } from "./planCards.js";

/** What the mobile header's task sheet shows: the plan the agent is running, or — when there is
 *  no plan yet — the full prompt that started the turn. */
export type ConvTaskSheetModel = {
  /** One line describing what the agent is doing right now. */
  statusText: string;
  plan: PlanSnapshot | null;
  promptText: string | null;
  promptFiles: string[] | null;
};

export type ConvTaskSheet = {
  root: HTMLElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
  render(model: ConvTaskSheetModel | null): void;
  setTimer(text: string): void;
};

/** Centred dialog behind the conversation title. The header itself only carries the title, so the
 *  full prompt / plan / run state live here and are opened by tapping that title. */
export function createConvTaskSheet(options: { onOpen?: () => void } = {}): ConvTaskSheet {
  const statusText = el("span", { class: "conv-task-status-text" });
  const timer = el("span", { class: "conv-task-timer" });
  const body = el("div", { class: "conv-task-body" });
  const card = el("div", {
    class: "conv-task-card",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "Current task",
  },
    el("div", { class: "conv-task-status" },
      el("span", { class: "conv-task-dot", "aria-hidden": "true" }),
      statusText,
      timer,
    ),
    body,
  );
  const scrim = el("div", { class: "conv-task-scrim" });
  const root = el("div", { class: "conv-task", "data-open": "0", "aria-hidden": "true" }, scrim, card);

  let open = false;
  let bodyKey = "";

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") setOpen(false);
  };

  function setOpen(next: boolean): void {
    if (open === next) return;
    open = next;
    root.dataset.open = next ? "1" : "0";
    root.setAttribute("aria-hidden", next ? "false" : "true");
    if (next) {
      document.addEventListener("keydown", onKeydown);
      options.onOpen?.();
    } else {
      document.removeEventListener("keydown", onKeydown);
      body.scrollTop = 0;
    }
  }

  scrim.addEventListener("click", () => setOpen(false));

  return {
    root,
    open: () => setOpen(true),
    close: () => setOpen(false),
    isOpen: () => open,
    setTimer: (text) => {
      timer.textContent = text;
      timer.hidden = text.length === 0;
    },
    render(model) {
      if (!model) {
        statusText.textContent = "";
        statusText.removeAttribute("title");
        timer.textContent = "";
        timer.hidden = true;
        if (bodyKey !== "") {
          bodyKey = "";
          body.replaceChildren();
        }
        return;
      }
      statusText.textContent = model.statusText;
      statusText.setAttribute("title", model.statusText);
      const files = model.promptFiles ?? [];
      const key = model.plan
        ? `plan:${model.plan.createToolCallId}:${model.plan.steps.map((s) => s.status).join(",")}`
        : `prompt:${model.promptText ?? ""}:${files.join("\n")}`;
      if (key === bodyKey) return;
      bodyKey = key;
      if (model.plan) {
        const planCard = createPlanCard(model.plan);
        planCard.classList.add("conv-task-plan");
        body.replaceChildren(planCard);
        return;
      }
      if (!model.promptText && files.length === 0) {
        body.replaceChildren();
        return;
      }
      const prompt = buildPromptNode(model.promptText, files);
      body.replaceChildren(prompt);
    },
  };
}

function buildPromptNode(promptText: string | null | undefined, files: readonly string[]): HTMLElement {
  const prompt = el("div", { class: "conv-task-prompt" });
  if (promptText) {
    prompt.append(el("div", { class: "conv-task-prompt-text" }, promptText));
  }
  for (const name of files) {
    prompt.append(el("div", { class: "chat-attachment-chip" }, icon("file", 12), name));
  }
  return prompt;
}

export function promptTextFromParts(
  parts: Array<Record<string, unknown>>,
): string | null {
  const text = parts
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => String(p.text))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

export function attachmentNamesFromParts(
  parts: Array<Record<string, unknown>>,
): string[] | null {
  const names: string[] = [];
  for (const part of parts) {
    if (part?.type !== "attachment") continue;
    const name =
      typeof part.name === "string" && part.name.trim()
        ? part.name.trim()
        : typeof part.uri === "string"
          ? (part.uri.split("?")[0]!.split("/").pop() ?? "")
          : "";
    if (name) names.push(name);
  }
  return names.length > 0 ? names : null;
}
