import { ChevronDown } from "lucide";
import { createLucideIcon } from "../../ui/originalIcons.js";
import {
  ToolCardStacks as SharedToolCardStacks,
  type ToolStackHost,
} from "../../../../shared/conversationCards/toolCardStacks.js";
import { createReasoningBlock } from "./cards/ReasoningBlockView.js";
import { t } from "../../../../i18n/t.js";
import { getToolDisplayMeta } from "./cards/toolDisplay.js";
import {
  getVirtualToolCardOpen,
  getVirtualToolCardStackEntry,
  setVirtualToolCardOpen,
} from "./cards/virtualToolCard.js";

export * from "../../../../shared/conversationCards/toolCardStacks.js";

const desktopStackHost: ToolStackHost = {
  stackIcon: () => createLucideIcon(getToolDisplayMeta("patch").icon, { size: 15 }),
  chevronIcon: () => createLucideIcon(ChevronDown, { size: 14 }),
  toolLabel: (name) => t(getToolDisplayMeta(name).displayName),
  fileChangesLabel: (count) => `${count} file changes`,
  stackEntryOf: (slot) => getVirtualToolCardStackEntry(slot),
  cardOpenOf: (slot) => getVirtualToolCardOpen(slot),
  setCardOpen: (slot, open) => setVirtualToolCardOpen(slot, open),
  createReasoningBlock: ({ text, mode, stats, toolHints, toolRecords }) =>
    createReasoningBlock({ text, mode, stats, toolHints, toolRecords }),
};

export class ToolCardStacks extends SharedToolCardStacks {
  constructor(isParked: (node: Node) => boolean) {
    super(isParked, desktopStackHost);
  }
}
