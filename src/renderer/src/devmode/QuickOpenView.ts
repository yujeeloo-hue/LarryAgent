import {
  Braces,
  FileText,
  Search,
  SquareFunction,
  Terminal,
  TextSearch,
  X,
  createLucideIcon,
} from "../ui/originalIcons.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "../ui/reconcileKeyedChildren.js";
import { QUICK_OPEN_CATEGORIES, type QuickOpenCategory } from "./quickOpenMerge.js";
import { t } from "../../../i18n/t.js";

export type QuickOpenRowIcon = "file" | "type" | "symbol" | "text" | "command";

export type QuickOpenRow = {
  kind: "file" | "symbol" | "text" | "command";
  icon: QuickOpenRowIcon;
  name: string;
  detail: string;
  project: string;
  title: string;
  group: string | null;
  shortcut?: string;
};

export type QuickOpenViewHandlers = {
  onQueryChange: (text: string) => void;
  onClear: () => void;
  onCategoryChange?: (category: QuickOpenCategory) => void;
  onEngineScopeChange?: (checked: boolean) => void;
  onMove: (delta: number) => void;
  onAccept: () => void;
  onDismiss: (restoreFocus: boolean) => void;
  onRowActivate: (index: number) => void;
  onRowHover: (index: number) => void;
};

const ICONS = {
  file: FileText,
  type: Braces,
  symbol: SquareFunction,
  text: TextSearch,
  command: Terminal,
} as const;

let quickOpenViewId = 0;

export class QuickOpenView {
  private readonly root: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly listEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly metaNoteEl: HTMLElement;
  private readonly categoryButtons = new Map<QuickOpenCategory, HTMLButtonElement>();
  private readonly engineCheckbox: HTMLInputElement;
  private readonly engineScope: HTMLLabelElement;
  private lastPointer = { x: Number.NaN, y: Number.NaN };
  private readonly outsideClick = (event: PointerEvent): void => {
    if (!this.root.hidden && !this.root.contains(event.target as Node)) this.handlers.onDismiss(false);
  };

  constructor(private readonly handlers: QuickOpenViewHandlers, mode: "search" | "commands" = "search") {
    const commands = mode === "commands";
    this.root = document.createElement("div");
    this.root.className = "devmode-quickopen";
    this.root.classList.toggle("is-command-palette", commands);
    this.root.setAttribute("role", "dialog");
    this.root.setAttribute("aria-label", t(commands ? "Command Palette" : "Search Everywhere"));
    this.root.hidden = true;

    const header = document.createElement("div");
    header.className = "devmode-quickopen-header";
    const tabs = document.createElement("div");
    tabs.className = "devmode-quickopen-tabs";
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", t("Search category"));
    for (const category of QUICK_OPEN_CATEGORIES) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = category;
      button.dataset.category = category;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(category === "All"));
      button.addEventListener("click", () => handlers.onCategoryChange?.(category));
      button.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const buttons = [...this.categoryButtons.values()];
        const step = event.key === "ArrowRight" ? 1 : -1;
        const next = buttons[(buttons.indexOf(button) + step + buttons.length) % buttons.length]!;
        next.click();
        next.focus();
      });
      this.categoryButtons.set(category, button);
      tabs.append(button);
    }
    this.engineScope = document.createElement("label");
    this.engineScope.className = "devmode-quickopen-scope";
    this.engineScope.hidden = true;
    this.engineCheckbox = document.createElement("input");
    this.engineCheckbox.type = "checkbox";
    this.engineCheckbox.checked = true;
    this.engineCheckbox.addEventListener("change", () =>
      handlers.onEngineScopeChange?.(this.engineCheckbox.checked),
    );
    this.engineScope.append(this.engineCheckbox, document.createTextNode(t("Include Engine")));
    header.append(tabs, this.engineScope);

    const inputRow = document.createElement("div");
    inputRow.className = "devmode-quickopen-row";
    this.input = document.createElement("input");
    this.input.type = "text";
    this.input.className = "devmode-quickopen-input";
    this.input.placeholder = t(commands ? "Search commands" : "Search everywhere");
    this.input.setAttribute("aria-label", this.input.placeholder);
    this.input.setAttribute("role", "combobox");
    this.input.setAttribute("aria-autocomplete", "list");
    this.input.spellcheck = false;
    this.input.autocomplete = "off";
    this.input.addEventListener("input", () => handlers.onQueryChange(this.input.value));
    this.input.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        handlers.onMove(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        handlers.onMove(-1);
      } else if (event.key === "Enter") {
        event.preventDefault();
        handlers.onAccept();
      }
    });
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "devmode-quickopen-clear";
    clear.setAttribute("aria-label", t("Clear search"));
    clear.append(createLucideIcon(X, { size: 14 }));
    clear.addEventListener("click", () => handlers.onClear());
    inputRow.append(createLucideIcon(Search, { size: 14 }), this.input, clear);

    this.listEl = document.createElement("div");
    this.listEl.className = "devmode-quickopen-list";
    this.listEl.setAttribute("role", "listbox");
    this.listEl.id = `devmode-quickopen-results-${++quickOpenViewId}`;
    this.listEl.setAttribute("aria-label", t("Search results"));
    this.input.setAttribute("aria-controls", this.listEl.id);

    const meta = document.createElement("div");
    meta.className = "devmode-quickopen-meta";
    this.countEl = document.createElement("span");
    this.countEl.className = "devmode-quickopen-count";
    this.countEl.setAttribute("role", "status");
    this.metaNoteEl = document.createElement("span");
    this.metaNoteEl.className = "devmode-quickopen-note";
    const hints = document.createElement("div");
    hints.className = "devmode-quickopen-keys";
    for (const [keys, text] of [[["Up", "Dn"], "Navigate"], [["Enter"], commands ? "Run" : "Open"], [["Esc"], "Close"]] as const) {
      const hint = document.createElement("span");
      for (const key of keys) {
        const kbd = document.createElement("kbd");
        kbd.textContent = key;
        hint.append(kbd);
      }
      hint.append(document.createTextNode(commands ? t(text) : text));
      hints.append(hint);
    }
    meta.append(hints, this.countEl, this.metaNoteEl);

    if (!commands) this.root.append(header);
    this.root.append(inputRow, this.listEl, meta);
    this.root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        handlers.onDismiss(true);
      }
    });
    window.addEventListener("pointerdown", this.outsideClick);
  }

  mount(host: HTMLElement): void {
    host.append(this.root);
  }

  destroy(): void {
    window.removeEventListener("pointerdown", this.outsideClick);
    this.root.remove();
  }

  setVisible(visible: boolean): void {
    this.root.hidden = !visible;
    this.input.setAttribute("aria-expanded", String(visible));
  }

  setQuery(text: string): void {
    this.input.value = text;
  }

  focusInput(caret?: number): void {
    this.input.focus();
    if (caret !== undefined && typeof this.input.setSelectionRange === "function") {
      this.input.setSelectionRange(caret, caret);
    }
  }

  setCategory(category: QuickOpenCategory): void {
    this.categoryButtons.forEach((button, kind) =>
      button.setAttribute("aria-selected", String(kind === category)),
    );
  }

  setEngineScopeVisible(visible: boolean): void {
    this.engineScope.hidden = !visible;
  }

  setEngineChecked(checked: boolean): void {
    this.engineCheckbox.checked = checked;
  }

  renderRows(input: {
    rows: readonly QuickOpenRow[];
    selected: number;
    highlight: string;
    preserveScroll: boolean;
    revealSelected: boolean;
  }): void {
    const scrollTop = input.preserveScroll ? this.listEl.scrollTop : 0;
    this.input.removeAttribute("aria-activedescendant");

    type QuickOpenListEntry =
      | { kind: "group"; key: string; label: string }
      | { kind: "row"; key: string; row: QuickOpenRow; index: number };

    const entries: QuickOpenListEntry[] = [];
    let lastGroup: string | null = null;
    input.rows.forEach((row, index) => {
      if (row.group !== null && row.group !== lastGroup) {
        entries.push({ kind: "group", key: `group:${row.group}`, label: row.group });
        lastGroup = row.group;
      }
      entries.push({
        kind: "row",
        key: `row:${row.kind}:${row.title}:${row.name}:${row.detail}`,
        row,
        index,
      });
    });

    reconcileKeyedChildren(this.listEl, entries, {
      key: (entry) => entry.key,
      signature: (entry) =>
        entry.kind === "group"
          ? entry.label
          : JSON.stringify([
              entry.index,
              entry.row.icon,
              entry.row.name,
              entry.row.detail,
              entry.row.project,
              entry.row.shortcut ?? "",
              input.highlight,
            ]),
      create: (entry) => {
        if (entry.kind === "group") {
          const label = document.createElement("div");
          label.className = "devmode-quickopen-label";
          label.textContent = entry.label;
          return label;
        }
        return this.renderRow(entry.row, entry.index, input.highlight);
      },
      update: (el, entry) => {
        if (entry.kind === "group") {
          el.textContent = entry.label;
          return;
        }
        const next = this.renderRow(entry.row, entry.index, input.highlight);
        el.id = next.id;
        (el as HTMLElement).dataset.idx = String(entry.index);
        (el as HTMLElement).dataset.kind = entry.row.kind;
        (el as HTMLElement).title = entry.row.title;
        el.replaceChildren(...Array.from(next.childNodes));
      },
    });
    this.setSelected(input.selected);
    this.listEl.scrollTop = scrollTop;
    if (input.revealSelected) this.revealSelected(input.selected);
  }

  setSelected(selected: number): void {
    for (const el of this.listEl.querySelectorAll<HTMLElement>(".devmode-quickopen-item")) {
      const active = el.dataset.idx === String(selected);
      el.classList.toggle("is-sel", active);
      el.setAttribute("aria-selected", String(active));
      if (active) this.input.setAttribute("aria-activedescendant", el.id);
    }
  }

  revealSelected(selected: number): void {
    this.listEl
      .querySelector<HTMLElement>(`.devmode-quickopen-item[data-idx="${selected}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }

  showHint(text: string): void {
    clearKeyedChildren(this.listEl);
    const row = document.createElement("div");
    row.className = "devmode-quickopen-hint";
    row.textContent = text;
    this.input.removeAttribute("aria-activedescendant");
    this.listEl.replaceChildren(row);
  }

  setMeta(count: string, note: string): void {
    this.countEl.textContent = count;
    this.metaNoteEl.textContent = note;
  }

  private renderRow(row: QuickOpenRow, index: number, highlight: string): HTMLElement {
    const el = document.createElement("div");
    el.className = "devmode-quickopen-item";
    el.setAttribute("role", "option");
    el.setAttribute("data-kind", row.kind);
    el.setAttribute("data-idx", String(index));
    el.id = `${this.listEl.id}-${index}`;
    el.title = row.title;
    const icon = document.createElement("span");
    icon.className = "devmode-quickopen-icon";
    icon.append(createLucideIcon(ICONS[row.icon], { size: 14, strokeWidth: 1.75 }));
    const name = document.createElement("span");
    name.className = "devmode-quickopen-name";
    appendHighlighted(name, row.name, highlight);
    const detail = document.createElement("span");
    detail.className = "devmode-quickopen-detail";
    appendHighlighted(detail, row.detail, highlight);
    const project = document.createElement("span");
    project.className = "devmode-quickopen-project";
    project.textContent = row.project;
    const content = document.createElement("span");
    content.className = "devmode-quickopen-content";
    content.append(name, detail);
    el.append(icon, content);
    if (row.shortcut) {
      const shortcut = document.createElement("kbd");
      shortcut.className = "devmode-quickopen-shortcut";
      shortcut.textContent = row.shortcut;
      el.append(shortcut);
    } else if (row.kind !== "command") {
      el.append(project);
    }
    el.addEventListener("click", () => this.handlers.onRowActivate(index));
    el.addEventListener("pointermove", (event) => {
      const moved = event.clientX !== this.lastPointer.x || event.clientY !== this.lastPointer.y;
      this.lastPointer = { x: event.clientX, y: event.clientY };
      if (moved) this.handlers.onRowHover(index);
    });
    return el;
  }
}

function appendHighlighted(element: HTMLElement, text: string, query: string): void {
  const lowerQuery = query.toLowerCase();
  const lower = text.toLowerCase();
  const contiguous = lowerQuery ? lower.indexOf(lowerQuery) : -1;
  const positions = new Set<number>();
  if (contiguous >= 0) {
    for (let i = contiguous; i < contiguous + lowerQuery.length; i++) positions.add(i);
  } else if (lowerQuery) {
    let cursor = 0;
    for (const char of lowerQuery) {
      const index = lower.indexOf(char, cursor);
      if (index < 0) {
        positions.clear();
        break;
      }
      positions.add(index);
      cursor = index + 1;
    }
  }
  let start = 0;
  while (start < text.length) {
    const matched = positions.has(start);
    let end = start + 1;
    while (end < text.length && positions.has(end) === matched) end++;
    if (matched) {
      const mark = document.createElement("mark");
      mark.textContent = text.slice(start, end);
      element.append(mark);
    } else {
      element.append(document.createTextNode(text.slice(start, end)));
    }
    start = end;
  }
}
