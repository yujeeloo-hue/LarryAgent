import { ChevronRight, Lightbulb, LoaderCircle } from "lucide";
import type { ConversationCardHost } from "../../../../../shared/conversationCards/host.js";
import { t } from "../../../../../i18n/t.js";
import { formatTokenCount } from "../../../ui/contextUsage.js";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { formatTurnDuration } from "../turnDuration.js";
import {
  highlightCodeHtml,
  resolveHighlightLanguage,
} from "./codeHighlight.js";
import { resolveToolHint } from "./toolDisplay.js";

const LEADING_GLYPHS = {
  loaderCircle: LoaderCircle,
  lightbulb: Lightbulb,
  chevronRight: ChevronRight,
};

/** Desktop binding for the shared conversation-card views. */
export const desktopConversationCardHost: ConversationCardHost = {
  icon(name, size) {
    const glyph = LEADING_GLYPHS[name as keyof typeof LEADING_GLYPHS];
    return glyph
      ? createLucideIcon(glyph, { size })
      : document.createElement("span");
  },
  toolHint(hint) {
    const resolved = resolveToolHint(hint);
    return {
      label: resolved.label,
      text: resolved.text,
      icon: (size: number) =>
        createLucideIcon(resolved.icon, { size, strokeWidth: 2 }),
    };
  },
  t,
  formatDuration: formatTurnDuration,
  formatTokenCount,
  highlight: (code, language) => highlightCodeHtml(code, language),
  resolveLanguage: (input) => resolveHighlightLanguage(input),
};
