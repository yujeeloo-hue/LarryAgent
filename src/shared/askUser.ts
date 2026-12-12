export type UserAskOption = {
  label: string;
  description?: string;
  recommended?: boolean;
};

export type UserAskAnswer = {
  selected: string;
  selections?: string[];
  custom: boolean;
  comment?: string;
};

export type UserAskResult = {
  selected_options: string[];
  custom_answer: string | null;
  comment: string | null;
};

export function normalizeAskOptions(raw: unknown): UserAskOption[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const options: UserAskOption[] = [];
  for (const item of raw) {
    const source = typeof item === "string" ? { label: item } : item;
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    const label = typeof source.label === "string" ? source.label.trim() : "";
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const description = typeof source.description === "string" ? source.description.trim() : "";
    options.push({ label, ...(description ? { description } : {}), ...(source.recommended === true ? { recommended: true } : {}) });
  }
  return options;
}

export function askAnswerResult(answer: UserAskAnswer, openEnded = false): UserAskResult {
  const free = openEnded || answer.custom;
  const selected = answer.selections?.map(s => s.trim()).filter(Boolean);
  return {
    selected_options: free ? [] : selected?.length ? selected : [answer.selected.trim()],
    custom_answer: free ? answer.selected.trim() : null,
    comment: free ? null : answer.comment?.trim() || null,
  };
}

export type UserAskResponseInput = {
  selected?: string | null;
  selections?: string[] | null;
  custom?: boolean;
  comment?: string;
};

export function parseUserAskAnswer(
  req: UserAskResponseInput,
): UserAskAnswer | null {
  const comment = typeof req.comment === "string" ? req.comment.trim() : "";
  if (Array.isArray(req.selections)) {
    const selections = req.selections
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);
    if (selections.length === 0) return null;
    return {
      selected: selections.join(", "),
      selections,
      custom: false,
      ...(comment ? { comment } : {}),
    };
  }
  const selected = typeof req.selected === "string" ? req.selected.trim() : "";
  if (!selected) return null;
  return {
    selected,
    custom: Boolean(req.custom),
    ...(!req.custom && comment ? { comment } : {}),
  };
}

export function formatAskAnswerText(answer: UserAskAnswer, openEnded = false): string {
  return JSON.stringify(askAnswerResult(answer, openEnded));
}

export function parseAskAnswerResult(text: string): UserAskResult | null {
  try {
    const value = JSON.parse(text) as UserAskResult;
    if (!value || !Array.isArray(value.selected_options) ||
      !value.selected_options.every(s => typeof s === "string") ||
      !(value.custom_answer === null || typeof value.custom_answer === "string") ||
      !(value.comment === null || typeof value.comment === "string")) return null;
    return value;
  } catch { return null; }
}
export type HandoffPasswordDestination = {
  app: string;
  origin?: string;
  login?: { accounts: string[]; account?: string };
};

export type HandoffPasswordSubmission =
  | { kind: "manual"; password: string; rememberAccount?: string }
  | { kind: "saved"; account: string };

export type HandoffPasswordStatus = "filled" | "filled_not_saved" | "unavailable" | "expired" | "busy";

export function isComputerHandoffCard(name: string, waiting: boolean, result: string): boolean {
  if (name === "computer_handoff") return true;
  if (name !== "computer_mouse" && name !== "computer_keyboard" && name !== "computer_ui") return false;
  return waiting ||
    result.startsWith("Not performed: the user was using the mouse, so computer use paused") ||
    result.startsWith("The user took over the mouse and chose Stop task.");
}

export type AskUserStepSummary = {
  index: number;
  question: string;
  answer: string;
  comment?: string;
  cancelled?: boolean;
};

export type AskUserParsedPrompt = {
  question: string;
  options: string[];
  optionDetails?: UserAskOption[];
  allowCustom: boolean;
  allowMultiple: boolean;
};

export type AskUserStepUpcoming = AskUserParsedPrompt & {
  index: number;
  id?: string;
};

export type AskUserStepProgress = {
  batchId?: string;
  index: number;
  total: number;
  answered: AskUserStepSummary[];
  upcoming?: AskUserStepUpcoming[];
};

export function parseAskPromptFromArgs(args: unknown): AskUserParsedPrompt | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const raw = args as {
    question?: unknown;
    options?: unknown;
    multiple?: unknown;
    allow_multiple?: unknown;
    allow_custom?: unknown;
  };
  const question = typeof raw.question === "string" ? raw.question.trim() : "";
  if (!question) return null;
  const optionDetails = normalizeAskOptions(raw.options);
  const options = optionDetails.map(option => option.label);
  const openEnded = options.length === 0;
  const allowCustom = openEnded || (typeof raw.allow_custom === "boolean" ? raw.allow_custom : true);
  const allowMultiple = !openEnded && (
    typeof raw.multiple === "boolean" ? raw.multiple : raw.allow_multiple === true
  );
  return {
    question,
    options,
    ...(optionDetails.some(option => option.description || option.recommended) ? { optionDetails } : {}),
    allowCustom,
    allowMultiple,
  };
}

export function extractAskQuestionFromArgs(args: unknown): string {
  if (!args || typeof args !== "object" || Array.isArray(args)) return "";
  const value = (args as { question?: unknown }).question;
  return typeof value === "string" ? value.trim() : "";
}

export function extractAskResultText(content: readonly unknown[] | undefined): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const part = item as { type?: unknown; text?: unknown };
    if (part.type === "text" && typeof part.text === "string" && part.text) {
      parts.push(part.text);
    }
  }
  return parts.join("\n");
}

export function summarizeAskAnswerText(
  text: string,
  returnCode?: number,
): { answer: string; comment?: string; cancelled?: boolean } {
  const trimmed = text.trim();
  if (returnCode !== undefined && returnCode !== 0) {
    return { answer: trimmed || "Cancelled", cancelled: true };
  }
  const parsed = parseAskAnswerResult(trimmed);
  if (parsed) {
    const answer = parsed.custom_answer ?? parsed.selected_options.join(", ");
    return {
      answer: answer.trim(),
      ...(parsed.comment?.trim() ? { comment: parsed.comment.trim() } : {}),
    };
  }
  return { answer: trimmed };
}
