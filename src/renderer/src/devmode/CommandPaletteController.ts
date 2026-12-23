import type { editor, IDisposable } from "monaco-editor";
import { t } from "../../../i18n/t.js";
import { showAlert } from "../ui/messageDialogs.js";
import type { MonacoApi } from "./monacoSetup.js";
import { QuickOpenView, type QuickOpenRow } from "./QuickOpenView.js";
import { fuzzyMatch } from "./quickOpenRank.js";

const COMMAND_PALETTE_ACTION = "editor.action.quickCommand";

export function registerEditorCommandPalette(
  monaco: MonacoApi,
  host: HTMLElement,
  open: (editor: editor.ICodeEditor) => void,
): IDisposable {
  // Monaco's F1 shortcut and its context-menu item dispatch the same command.
  return monaco.editor.addEditorAction({
    id: COMMAND_PALETTE_ACTION,
    label: t("Command Palette"),
    run: (editor) => {
      if (host.contains(editor.getDomNode())) open(editor);
      else return editor.getAction(COMMAND_PALETTE_ACTION)?.run();
    },
  });
}

type Command = {
  action: editor.IEditorAction;
  name: string;
  detail: string;
  shortcut?: string;
};

type EditorWithKeybindings = editor.ICodeEditor & {
  _standaloneKeybindingService?: {
    lookupKeybinding(id: string): { getLabel(): string | null } | undefined;
  };
};

export class CommandPaletteController {
  private readonly view = new QuickOpenView({
    onQueryChange: (query) => this.filter(query),
    onClear: () => {
      this.view.setQuery("");
      this.filter("");
      this.view.focusInput();
    },
    onMove: (delta) => this.select(this.selected + delta, true),
    onAccept: () => void this.runSelected(),
    onDismiss: (restoreFocus) => this.close(restoreFocus),
    onRowActivate: (index) => {
      this.selected = index;
      void this.runSelected();
    },
    onRowHover: (index) => this.select(index, false),
  }, "commands");

  private source: editor.ICodeEditor | null = null;
  private sourceListeners: IDisposable[] = [];
  private commands: Command[] = [];
  private results: Command[] = [];
  private recent: string[] = [];
  private selected = 0;

  mount(host: HTMLElement): void {
    this.view.mount(host);
  }

  destroy(): void {
    this.close();
    this.view.destroy();
  }

  open(source: editor.ICodeEditor): void {
    this.close();
    this.source = source;
    this.sourceListeners = [
      source.onDidDispose(() => this.close()),
      source.onDidChangeModel(() => this.close()),
    ];
    // Monaco's public action API excludes keybinding labels.
    const keybindings = (source as EditorWithKeybindings)._standaloneKeybindingService;
    this.commands = source.getSupportedActions()
      .filter((action) => action.id !== COMMAND_PALETTE_ACTION)
      .map((action) => {
        const description = action.metadata?.description;
        const shortcut = keybindings?.lookupKeybinding(action.id)?.getLabel();
        return {
          action,
          name: action.label.replace(/\$\([^)]+\)\s*/g, "").trim() || action.id,
          detail: typeof description === "string" ? description : description?.value ?? "",
          ...(shortcut ? { shortcut } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    this.view.setQuery("");
    this.view.setVisible(true);
    this.filter("");
    this.view.focusInput();
  }

  close(restoreFocus = false): void {
    const source = this.source;
    if (!source) return;
    this.source = null;
    this.sourceListeners.forEach((listener) => listener.dispose());
    this.sourceListeners = [];
    this.commands = [];
    this.results = [];
    this.view.setVisible(false);
    if (restoreFocus) source.focus();
  }

  private filter(value: string): void {
    const query = value.trim().replace(/^>\s*/, "");
    const recent = query ? [] : this.recent.flatMap((id) => {
      const command = this.commands.find(({ action }) => action.id === id);
      return command ? [command] : [];
    });
    const remaining = this.commands.filter((command) =>
      !recent.includes(command) && (
        fuzzyMatch(query, command.name) ||
        fuzzyMatch(query, command.action.alias) ||
        fuzzyMatch(query, command.detail)
      ),
    );
    if (query) {
      const lowerQuery = query.toLowerCase();
      remaining.sort((a, b) =>
        Number(b.name.toLowerCase().includes(lowerQuery)) - Number(a.name.toLowerCase().includes(lowerQuery)),
      );
    }
    this.results = [...recent, ...remaining];
    this.selected = 0;
    this.view.setMeta(t("{count} commands", { count: this.results.length }), "");
    if (this.results.length === 0) {
      this.view.showHint(t("No commands found"));
      return;
    }
    const rows = this.results.map((command, index): QuickOpenRow => ({
      kind: "command",
      icon: "command",
      name: command.name,
      detail: command.detail,
      title: command.name,
      project: "",
      group: index < recent.length ? t("Recently Used") : recent.length > 0 ? t("Commands") : null,
      ...(command.shortcut ? { shortcut: command.shortcut } : {}),
    }));
    this.view.renderRows({ rows, highlight: query, selected: 0, preserveScroll: false, revealSelected: false });
  }

  private select(index: number, reveal: boolean): void {
    const count = this.results.length;
    if (count === 0) return;
    const selected = (index + count) % count;
    if (selected === this.selected) return;
    this.selected = selected;
    this.view.setSelected(selected);
    if (reveal) this.view.revealSelected(selected);
  }

  private async runSelected(): Promise<void> {
    const command = this.results[this.selected];
    if (!command || !this.source) return;
    this.close(true);
    if (!command.action.isSupported()) return;
    const id = command.action.id;
    this.recent = [id, ...this.recent.filter((recentId) => recentId !== id)].slice(0, 50);
    try {
      await command.action.run({});
    } catch (error) {
      void showAlert(error instanceof Error ? error.message : String(error), {
        title: t("Could not run {command}", { command: command.name }),
        type: "error",
      });
    }
  }
}
