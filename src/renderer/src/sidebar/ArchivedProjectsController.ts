import {
  ArchivedProjectsView,
  type ArchivedProjectItem,
} from "./ArchivedProjectsView.js";

function archivedItemsKey(items: readonly ArchivedProjectItem[]): string {
  let out = `${items.length}`;
  for (const item of items) {
    out += `\x1f${item.id}\x1e${item.name}\x1e${item.path}\x1e${item.archivedAt ?? ""}\x1e${item.hasActiveSessions ? 1 : 0}\x1e${item.sessions.length}`;
    for (const s of item.sessions) {
      out += `\x1d${s.id}\x1c${s.title}\x1c${s.updatedAt}\x1c${s.archivedAt ?? ""}`;
    }
  }
  return out;
}

export class ArchivedProjectsController {
  private items: ArchivedProjectItem[] = [];
  private visible = false;
  private dirty = false;
  private lastKey = archivedItemsKey([]);
  private backHandler: (() => void) | undefined;
  private unarchiveHandler: ((workspaceId: string) => void) | undefined;
  private deleteHandler: ((workspaceId: string) => void) | undefined;
  private sessionUnarchiveHandler: ((sessionId: string) => void) | undefined;
  private sessionDeleteHandler: ((sessionId: string) => void) | undefined;

  constructor(private readonly view: ArchivedProjectsView) {
    this.view.onBackClick(() => this.backHandler?.());
    this.view.onUnarchiveClick((id) => this.unarchiveHandler?.(id));
    this.view.onDeleteClick((id) => this.deleteHandler?.(id));
    this.view.onSessionUnarchiveClick((id) => this.sessionUnarchiveHandler?.(id));
    this.view.onSessionDeleteClick((id) => this.sessionDeleteHandler?.(id));
    this.render();
  }

  mount(): HTMLElement {
    return this.view.root;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible && this.dirty) {
      this.dirty = false;
      this.render();
    }
  }

  setItems(items: readonly ArchivedProjectItem[]): void {
    const key = archivedItemsKey(items);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.items = [...items];
    if (!this.visible) {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    this.render();
  }

  private render(): void {
    this.view.render(this.items);
  }

  onBack(handler: () => void): void {
    this.backHandler = handler;
  }

  onUnarchive(handler: (workspaceId: string) => void): void {
    this.unarchiveHandler = handler;
  }

  onDelete(handler: (workspaceId: string) => void): void {
    this.deleteHandler = handler;
  }

  onSessionUnarchive(handler: (sessionId: string) => void): void {
    this.sessionUnarchiveHandler = handler;
  }

  onSessionDelete(handler: (sessionId: string) => void): void {
    this.sessionDeleteHandler = handler;
  }
}

export function createArchivedProjectsSection(): ArchivedProjectsController {
  return new ArchivedProjectsController(new ArchivedProjectsView());
}
