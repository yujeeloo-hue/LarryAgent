import type { ConversationCardHost } from "../../../src/shared/conversationCards/host.js";
import { formatTokenCount } from "../../../src/shared/conversationCards/format.js";
import { t } from "../../../src/i18n/t.js";
import { icon } from "./icons.js";
import {
  highlightCodeHtml,
  resolveHighlightLanguage,
} from "./codeHighlight.js";
import { resolveToolHint } from "./toolDisplay.js";

function iconElement(name: string, size: number): Element {
  const tpl = document.createElement("template");
  tpl.innerHTML = icon(name, size);
  return tpl.content.firstElementChild ?? document.createElement("span");
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

/** Relay binding for the shared conversation-card views. */
export const relayConversationCardHost: ConversationCardHost = {
  icon: (name, size) => iconElement(name, size),
  toolHint(hint) {
    const resolved = resolveToolHint(hint);
    return {
      label: resolved.label,
      text: resolved.text,
      icon: (size: number) => iconElement(resolved.icon, size),
    };
  },
  t,
  formatDuration,
  formatTokenCount,
  highlight: (code, language) => highlightCodeHtml(code, language),
  resolveLanguage: (input) => resolveHighlightLanguage(input),
};
