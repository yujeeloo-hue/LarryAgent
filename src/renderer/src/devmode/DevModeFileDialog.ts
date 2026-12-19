import { Box, Check, ChevronDown, FilePlus2, Search } from "lucide";
import { t } from "../../../i18n/t.js";
import { validDevModeFileName, validUnrealClassName, type DevModeFileResult, type UnrealClassParent, type UnrealClassParentsResult } from "../../../shared/devModeFiles.js";
import { createLucideIcon } from "../ui/originalIcons.js";
import { reconcileKeyedChildren } from "../ui/reconcileKeyedChildren.js";
import { isImeComposing } from "../ui/ime.js";
import { claimDevModal } from "./modalLayer.js";

type DialogOptions = {
  title: string;
  accept: string;
  fileName?: string;
  extensions?: readonly string[];
  parents?: () => Promise<UnrealClassParentsResult>;
  signal: AbortSignal;
  submit: (name: string, parent: UnrealClassParent | null) => Promise<DevModeFileResult>;
};

export function openDevModeFileDialog(options: DialogOptions): Promise<Extract<DevModeFileResult, { ok: true }> | null> {
  return new Promise(resolve => {
    const backdrop = document.createElement("div");
    backdrop.className = "devmode-commit-backdrop";
    const form = document.createElement("form");
    form.className = "devmode-commit devmode-file-dialog";
    form.classList.toggle("is-class", !!options.parents);
    form.setAttribute("role", "dialog");
    form.setAttribute("aria-modal", "true");
    form.setAttribute("aria-label", options.title);
    form.innerHTML = `
      <header class="devmode-commit-header"><span class="devmode-commit-title"></span></header>
      <section class="devmode-file-parent" hidden>
        <div class="devmode-file-field"><label for="devmode-file-parent-query"></label><span class="devmode-file-picked"></span></div>
        <div class="devmode-file-picker">
          <div class="devmode-file-query">
            <input id="devmode-file-parent-query" type="text" autocomplete="off" spellcheck="false">
            <div class="devmode-file-scope" role="group"></div>
          </div>
          <div class="devmode-file-parents"></div>
        </div>
      </section>
      <div>
        <label class="devmode-file-field" for="devmode-file-name"></label>
        <div class="devmode-file-name">
          <span class="devmode-file-prefix" aria-hidden="true" hidden></span>
          <input id="devmode-file-name" type="text" autocomplete="off" spellcheck="false" aria-describedby="devmode-file-dialog-status">
          <div class="devmode-file-type" hidden><select></select></div>
        </div>
      </div>
      <div id="devmode-file-dialog-status" class="devmode-commit-status" role="status" hidden></div>
      <footer class="devmode-commit-actions">
        <button type="button" class="devmode-commit-btn"></button>
        <button type="submit" class="devmode-commit-btn is-primary action-primary" disabled></button>
      </footer>`;

    const title = form.querySelector(".devmode-commit-title")!;
    const icon = createLucideIcon(FilePlus2, { size: 14 });
    icon.classList.add("devmode-commit-header-icon");
    title.before(icon);
    title.textContent = options.title;
    const section = form.querySelector<HTMLElement>(".devmode-file-parent")!;
    const search = form.querySelector<HTMLInputElement>("#devmode-file-parent-query")!;
    const filters = form.querySelector<HTMLElement>(".devmode-file-scope")!;
    const list = form.querySelector<HTMLElement>(".devmode-file-parents")!;
    const picked = form.querySelector<HTMLElement>(".devmode-file-picked")!;
    const name = form.querySelector<HTMLInputElement>("#devmode-file-name")!;
    const prefix = form.querySelector<HTMLElement>(".devmode-file-prefix")!;
    const typeField = form.querySelector<HTMLElement>(".devmode-file-type")!;
    const fileType = typeField.querySelector("select")!;
    const status = form.querySelector<HTMLElement>(".devmode-commit-status")!;
    const cancel = form.querySelector<HTMLButtonElement>('button[type="button"]')!;
    const create = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const classMode = !!options.parents;
    form.querySelector('label[for="devmode-file-name"]')!.textContent = classMode ? t("Class Name") : t("File Name");
    name.placeholder = classMode ? t("Class name") : "Notes.txt";
    name.value = options.fileName ?? "";
    cancel.textContent = t("Cancel");
    create.textContent = options.accept;
    let chosenExtension = "";
    let parents: UnrealClassParent[] = [];
    let selected: UnrealClassParent | null = null;
    let scope: "all" | UnrealClassParent["source"] = "all";
    let ready = !classMode;
    let busy = false;
    let closed = false;
    let loadError = "";
    const restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const release = claimDevModal();

    function finish(result: Extract<DevModeFileResult, { ok: true }> | null): void {
      if (closed) return;
      closed = true;
      options.signal.removeEventListener("abort", abort);
      window.removeEventListener("keydown", handleKeys, true);
      release();
      backdrop.remove();
      if (restoreFocus?.isConnected) restoreFocus.focus({ preventScroll: true });
      resolve(result);
    }

    const abort = (): void => finish(null);

    function showStatus(message = "", error = false): void {
      status.textContent = message;
      status.hidden = !message;
      status.classList.toggle("is-error", error);
      name.setAttribute("aria-invalid", String(error));
    }

    function fileStem(value: string): string {
      const suffix = options.extensions?.find(extension => value.length > extension.length && value.toLowerCase().endsWith(extension));
      return suffix ? value.slice(0, -suffix.length) : value;
    }

    function nameWithExtension(value: string): string {
      if (!chosenExtension || !value || value.toLowerCase().endsWith(chosenExtension)) return value;
      return fileStem(value) + chosenExtension;
    }

    function syncName(): string {
      const typed = name.value.trim();
      const value = nameWithExtension(typed);
      const valid = validDevModeFileName(typed) && validDevModeFileName(value) && (!classMode || validUnrealClassName(value));
      const invalidMessage = classMode ? t("Start with a letter and use only letters and numbers.") : t("Enter a valid file name.");
      if (!busy) showStatus(loadError || (value && !valid ? invalidMessage : ""), !!loadError || !!value && !valid);
      create.disabled = busy || !ready || !valid || (classMode && selected === null) || value === options.fileName;
      return create.disabled ? "" : value;
    }

    function select(parent: UnrealClassParent, row: HTMLButtonElement): void {
      selected = parent;
      for (const button of list.querySelectorAll("button")) button.setAttribute("aria-pressed", String(button === row));
      prefix.hidden = false;
      prefix.textContent = parent.name[0]!;
      picked.textContent = "";
      syncName();
    }

    const emptyParentsEl = document.createElement("div");
    emptyParentsEl.className = "devmode-file-empty";

    function renderParents(): void {
      const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const shown = parents.filter(parent => (scope === "all" || parent.source === scope) &&
        words.every(word => `${parent.name} ${parent.module}`.toLowerCase().includes(word)));
      picked.textContent = selected && !shown.includes(selected) ? selected.name : "";
      emptyParentsEl.textContent = !ready
        ? (loadError ? "" : t("Loading parent classes…"))
        : parents.length
          ? t("No matching parent classes")
          : t("No inheritable classes found in this module or its dependencies.");
      reconcileKeyedChildren(list, shown, {
        key: (parent) => `${parent.source}:${parent.module}:${parent.name}`,
        signature: (parent) => String(parent === selected),
        create: (parent) => {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "devmode-quickopen-item devmode-file-parent-row";
          row.dataset.kind = "symbol";
          row.setAttribute("aria-pressed", String(parent === selected));
          const glyph = createLucideIcon(Box, { size: 14 });
          glyph.classList.add("devmode-quickopen-icon");
          const label = document.createElement("span");
          label.className = "devmode-quickopen-name";
          label.textContent = parent.name;
          const module = document.createElement("span");
          module.className = "devmode-file-module";
          module.textContent = parent.module;
          const check = createLucideIcon(Check, { size: 14 });
          check.classList.add("devmode-file-check");
          row.append(glyph, label, module, check);
          row.addEventListener("click", () => select(parent, row));
          return row;
        },
        update: (el, parent) => {
          el.setAttribute("aria-pressed", String(parent === selected));
        },
        empty: () => emptyParentsEl,
      });
      list.scrollTop = 0;
    }

    function handleKeys(event: KeyboardEvent): void {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!busy) finish(null);
      } else if (event.key === "Tab") {
        const buttons = Array.from(form.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)"))
          .filter(node => !node.closest("[hidden]"));
        const current = buttons.indexOf(document.activeElement as HTMLElement);
        if (current < 0 || (event.shiftKey && current === 0) || (!event.shiftKey && current === buttons.length - 1)) {
          event.preventDefault();
          buttons[event.shiftKey ? buttons.length - 1 : 0]?.focus();
        }
      }
    }

    if (options.extensions?.length && !classMode && options.fileName === undefined) {
      const extensions = options.extensions;
      typeField.hidden = false;
      fileType.setAttribute("aria-label", t("File Type"));
      typeField.append(createLucideIcon(ChevronDown, { size: 12 }));
      for (const extension of ["", ...extensions]) {
        const option = document.createElement("option");
        option.value = extension;
        option.textContent = extension || t("Custom");
        fileType.append(option);
      }
      fileType.addEventListener("change", () => {
        const value = name.value.trim();
        name.value = fileType.value ? fileStem(value) : nameWithExtension(value);
        chosenExtension = fileType.value;
        name.placeholder = chosenExtension ? t("File Name") : "Notes.txt";
        syncName();
      });
    }

    if (options.parents) {
      section.hidden = false;
      form.querySelector('label[for="devmode-file-parent-query"]')!.textContent = t("Parent Class");
      search.placeholder = t("Search parent classes…");
      const searchIcon = createLucideIcon(Search, { size: 14 });
      search.before(searchIcon);
      filters.setAttribute("aria-label", t("Class source"));
      const segmentDefs = [["all", t("All")], ["engine", t("Engine")], ["project", t("Project")]] as const;
      for (const [value, label] of segmentDefs) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.setAttribute("aria-pressed", String(value === scope));
        button.addEventListener("click", () => {
          scope = value;
          for (const segment of filters.children) segment.setAttribute("aria-pressed", String(segment === button));
          renderParents();
        });
        filters.append(button);
      }
      search.addEventListener("input", renderParents);
      search.addEventListener("keydown", event => {
        if (isImeComposing(event) || (event.key !== "ArrowDown" && event.key !== "Enter")) return;
        event.preventDefault();
        const row = list.querySelector("button");
        if (event.key === "Enter" && row) {
          (list.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ?? row).click();
          name.focus();
        } else row?.focus();
      });
      list.addEventListener("keydown", event => {
        if (!(event.target instanceof HTMLButtonElement)) return;
        const row = event.target;
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const next = event.key === "ArrowUp" ? row.previousElementSibling ?? search : row.nextElementSibling;
        (next as HTMLElement | null)?.focus();
      });
      renderParents();
      void options.parents().then(result => {
        if (closed) return;
        if (result.ok) {
          parents = result.parents;
          selected = parents.find(parent => parent.name === "UObject") ?? null;
          prefix.hidden = !selected;
          prefix.textContent = selected?.name[0] ?? "";
          ready = true;
        } else loadError = t(result.message);
        renderParents();
        syncName();
      }).catch(() => {
        if (closed) return;
        loadError = t("Could not load Unreal parent classes.");
        renderParents();
        syncName();
      });
    }

    name.addEventListener("input", syncName);
    name.addEventListener("keydown", event => {
      if (event.key === "Enter" && isImeComposing(event)) event.preventDefault();
    });
    cancel.addEventListener("click", () => finish(null));
    backdrop.addEventListener("pointerdown", event => {
      if (event.target === backdrop && !busy) finish(null);
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const value = syncName();
      if (!value) return;
      busy = true;
      for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")) control.disabled = true;
      showStatus(options.fileName ? t("Renaming…") : t("Creating…"));
      let result: DevModeFileResult;
      try { result = await options.submit(value, selected); }
      catch (error) { result = { ok: false, message: error instanceof Error ? error.message : String(error) }; }
      if (closed) return;
      if (result.ok) {
        finish(result);
        return;
      }
      busy = false;
      for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")) control.disabled = false;
      syncName();
      showStatus(t(result.message), true);
      name.focus();
    });

    options.signal.addEventListener("abort", abort, { once: true });
    if (options.signal.aborted) {
      abort();
      return;
    }
    window.addEventListener("keydown", handleKeys, true);
    backdrop.append(form);
    document.body.append(backdrop);
    syncName();
    (classMode ? search : name).focus();
    if (options.fileName) name.setSelectionRange(0, Math.max(0, options.fileName.lastIndexOf(".")) || options.fileName.length);
  });
}
