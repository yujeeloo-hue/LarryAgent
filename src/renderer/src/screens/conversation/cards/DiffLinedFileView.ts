import type { DiffLine } from "../../../../../shared/conversationCards/diffTypes.js";
import type { DiffLinedFileViewOptions } from "../../../../../shared/conversationCards/diffView.js";
import { createDiffLinedFileView as createSharedDiffLinedFileView } from "../../../../../shared/conversationCards/diffView.js";
import { desktopConversationCardHost } from "./conversationCardHost.js";

export * from "../../../../../shared/conversationCards/diffView.js";

export function createDiffLinedFileView(
  lines: DiffLine[],
  options?: DiffLinedFileViewOptions,
): HTMLElement {
  return createSharedDiffLinedFileView(lines, options, desktopConversationCardHost);
}
