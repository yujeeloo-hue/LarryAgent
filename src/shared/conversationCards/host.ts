/**
 * Host contract for the shared conversation-card views.
 *
 * The shared layer (`src/shared/conversationCards/*`) owns the DOM structure of
 * the reasoning block and the diff view. Everything that differs between the
 * desktop renderer and the relay web client — icon artwork, tool-name display
 * metadata, localization and code highlighting — is injected here so both
 * surfaces run the exact same implementation.
 */
export type ConversationCardHost = {
  /** Renders one of the shared leading glyphs (see CardIconName). */
  icon(name: CardIconName, size: number): Element;
  /** Resolves a reasoning tool hint into a label, a detail text and a glyph. */
  toolHint(hint: string): {
    label: string;
    text: string;
    icon(size: number): Element;
  };
  t(message: string, vars?: Record<string, string | number>): string;
  /** Formats a duration in ms, e.g. "1m 05s". */
  formatDuration(ms: number): string;
  /** Formats a token count, e.g. "12.5K". */
  formatTokenCount(tokens: number): string;
  /** Returns highlighted inner HTML for one line of code. */
  highlight(code: string, language: string | undefined): string;
  /** Picks the highlight language for a file/diff payload. */
  resolveLanguage(input: {
    language?: string;
    pathOrName?: string;
    content: string;
  }): string | undefined;
};

export type CardIconName =
  | "loaderCircle"
  | "lightbulb"
  | "chevronRight"
  | (string & {});
