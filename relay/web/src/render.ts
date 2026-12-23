import type { DemoCardState, DemoSettled, DemoSubmitReceipt } from "../../../src/session/demoCardState.js";
import { formatRelativeTime } from "../../../src/shared/formatRelativeTime.js";
import { icon } from "./icons.js";
import { workspaceIcon } from "./workspaceIcons.js";
import { cardHeaderIcon } from "./cardHeaderIcons.js";
import { cocoEntryIcon } from "./cocoIcons.js";
import { buildChatStream, ChatLiveStream, type ChatStreamGroup } from "./chat.js";
import { syncMenuScrim, mountPopoverMenu } from "./mobileNav.js";
import { releaseVersionFromFile, type MaintenanceChannel } from "./maintenanceChannel.js";
import { installRowSwipe } from "./rowSwipe.js";
import type { WorkspaceSessionPageStatus } from "../../../src/shared/workspaceSessionPages.js";
import type {
  AuditEntry,
  DeviceMaintenanceState,
  DeviceExecResult,
  DeviceSummary,
  PromptLogEntry,
  Session,
  SessionSummary,
  SessionStatus,
} from "./types.js";

import { el } from "./dom.js";
import { clearKeyedChildren, reconcileKeyedChildren } from "./reconcileKeyedChildren.js";
export { el } from "./dom.js";

export function renderSidebarFooter(opts: {
  devicesIcon: HTMLElement;
  manageIcon: HTMLElement;
  signOutIconSize?: number;
  onDevices: () => void;
  onManage: () => void;
  onSignOut: () => void;
}): HTMLElement {
  return el("div", { class: "side-footer" },
    el("button", { class: "footer-btn", type: "button", title: "Devices", onclick: opts.onDevices },
      opts.devicesIcon, "Devices"),
    el("button", { class: "footer-btn", type: "button", title: "Manage", onclick: opts.onManage },
      opts.manageIcon, "Manage"),
    el("button", { class: "footer-btn footer-signout", type: "button", title: "Sign out", onclick: opts.onSignOut },
      icon("logout", opts.signOutIconSize ?? 15), "Sign out"),
  );
}

export function relTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  return `${Math.floor(diff / 86_400_000)}d ago`;
}

export type PillStatus = SessionStatus | "streaming" | "tool_running";

export function statusPill(status: PillStatus): { cls: string; label: string } {
  switch (status) {
    case "running":
    case "streaming":
    case "tool_running":
      return { cls: "running", label: "Running" };
    case "paused": return { cls: "waiting", label: "Paused" };
    case "error": return { cls: "error", label: "Error" };
    case "completed": return { cls: "idle", label: "Done" };
    case "cancelled": return { cls: "idle", label: "Cancelled" };
    default: return { cls: "idle", label: "Idle" };
  }
}

export function renderSessionList(
  sessions: SessionSummary[],
  activeId: string | null,
  onOpen: (s: SessionSummary) => void,
  onDelete?: (s: SessionSummary) => void,
  unreadIds?: ReadonlySet<string>,
  more?: { workspaceId: string; name: string; status: WorkspaceSessionPageStatus; onClick: () => void },
): HTMLElement {
  const list = el("div", { class: "session-list" });
  for (const s of sessions) {
    const active = s.id === activeId;
    const unread = !active && unreadIds?.has(s.id);
    const running = s.status === "running";
    const title = s.title || "Untitled";
    const time = formatRelativeTime(s.updatedAt);
    const status = statusPill(s.status).label;
    const row = el("div", {
      class: `session-row${active ? " active" : ""}`,
      role: "button",
      tabindex: "0",
      "data-session-id": s.id,
      "aria-current": active ? "true" : undefined,
      "aria-label": [title, unread && "Unread", status, !running && time].filter(Boolean).join(", "),
      onclick: () => onOpen(s),
      onkeydown: (e: Event) => {
        const ke = e as KeyboardEvent;
        if (ke.target === row && (ke.key === "Enter" || ke.key === " ")) {
          ke.preventDefault();
          onOpen(s);
        }
      },
    },
      unread ? el("span", { class: "session-unread", "aria-hidden": "true" }) : null,
      el("span", { class: "session-title", title }, title),
      el("span", { class: "session-meta", "aria-hidden": "true" },
        running ? el("span", { class: "session-running", title: status }) : time),
    );
    if (onDelete) {
      const deleteSession = (e: Event) => {
        e.stopPropagation();
        onDelete(s);
      };
      const label = `Delete session ${title}`;
      row.append(el("button", {
        class: "session-delete", type: "button", title: "Delete session",
        "aria-label": label, onclick: deleteSession,
      }, icon("trash2", 14)));
      list.append(el("div", { class: "session-swipe-row" }, row, el("button", {
        class: "session-swipe-delete", type: "button", "aria-label": label, onclick: deleteSession,
      }, icon("trash2", 13), el("span", { class: "session-swipe-delete-label" }, "Delete"))));
    } else {
      list.append(row);
    }
  }
  if (onDelete) installRowSwipe(list, {
    row: ".session-swipe-row",
    content: ".session-row",
    action: ".session-swipe-delete",
    fullSwipe: true,
  });
  if (more) {
    const loading = more.status === "loading";
    const retry = more.status === "retry";
    // The state lives on the button so phones can keep the idle footer as an invisible auto-load
    // sentinel and only paint the loading / retry faces (see mobile.css + sessionMoreAutoLoad.ts).
    list.append(el("button", {
      class: "session-show-more",
      type: "button",
      "data-workspace-id": more.workspaceId,
      "data-state": more.status,
      "aria-disabled": String(loading),
      "aria-label": loading ? `Loading sessions in ${more.name}`
        : retry ? `Retry loading sessions in ${more.name}` : `Show more sessions in ${more.name}`,
      onclick: () => { if (!loading) more.onClick(); },
    },
      el("span", { class: "session-show-more-face" },
        loading
          ? el("span", { class: "session-show-more-spinner", "aria-hidden": "true" })
          : el("span", { class: "session-show-more-icon", "aria-hidden": "true" }, icon(retry ? "refresh" : "chevronDown", 16)),
        el("span", { class: "session-show-more-label" }, loading ? "Loading…" : retry ? "Retry" : "Show more"),
      ),
    ));
  }
  return list;
}

export interface NewTaskWorkspaceOption {
  id: string;
  name: string;
  path: string;
}

export type CreateWorkspaceResult =
  | { ok: true; workspace: NewTaskWorkspaceOption; existing: boolean }
  | { ok: false; error: string };

export type BrowseDirResult =
  | { ok: true; path: string; parent: string | null; dirs: string[] }
  | { ok: false; error: string };

export interface NewTaskPanel {
  root: HTMLElement;
  textarea: HTMLTextAreaElement;
  triggerSend(): void;
  syncSend(): void;
  setWorkflowActive(active: boolean, color?: string | null): void;
  setBusy(busy: boolean): void;
  showError(msg: string): void;
  clearError(): void;
  isMenuOpen(): boolean;
  closeMenu(): void;
}

export function buildNewTaskPanel(opts: {
  workspaces: readonly NewTaskWorkspaceOption[];
  selectedWorkspaceId: string | null;
  draft: string;
  disabledNote?: string | null;
  heroIconUrl?: string;
  toolbar?: {
    root: HTMLElement;
    attachments: HTMLElement;
    workflowBanner?: HTMLElement;
    setSendDisabled: (disabled: boolean) => void;
    setRunning: (running: boolean) => void;
    isMenuOpen?: () => boolean;
  } | null;
  composerLoading?: boolean;
  hasAttachments?: () => boolean;
  isWorkflowSelected?: () => boolean;
  onPickWorkspace(workspaceId: string): void;
  onSend(text: string, workspaceId: string | null): void;
  onCreateWorkspace?: (name: string, path: string) => Promise<CreateWorkspaceResult>;
  onBrowseDir?: (path: null | string) => Promise<BrowseDirResult>;
  onMenuClosed?: () => void;
}): NewTaskPanel {
  const disabled = Boolean(opts.disabledNote);
  let busy = false;
  let selectedId =
    opts.workspaces.find((w) => w.id === opts.selectedWorkspaceId)?.id ??
    opts.workspaces[0]?.id ??
    null;

  const heroIcon = opts.heroIconUrl ? el("img", {
    class: "welcome-hero-icon",
    loading: "lazy",
    src: opts.heroIconUrl,
    alt: "",
    draggable: "false",
  }) : null;
  const root = el("section", { class: "new-task-view" },
    el("div", { class: "welcome-hero" },
      heroIcon,
      el("h1", { class: "welcome-title" }, "What are we building?"),
    ),
  );

  const wsName = el("span", { class: "new-task-workspace-name" }, "Loading…");
  const wsChevron = el("span", { class: "new-task-workspace-chevron", "aria-hidden": "true" }, workspaceIcon("ChevronDown", 14));
  const wsButton = el("button", {
    class: "new-task-workspace-btn",
    type: "button",
    "aria-haspopup": "listbox",
    "aria-expanded": "false",
  },
    el("span", { class: "new-task-workspace-icon" }, icon("folder", 14)),
    el("span", { class: "new-task-workspace-label" }, "Project"),
    wsName,
    wsChevron,
  );
  const wsMenu = el("div", { class: "new-task-workspace-menu", role: "menu", "aria-label": "Projects", hidden: true });
  const wsBar = el("div", { class: "new-task-workspace-bar" }, wsButton, wsMenu);
  root.append(wsBar);

  let menuCloseTimer: number | null = null;
  const setMenuOpen = (open: boolean) => {
    wsButton.setAttribute("aria-expanded", open ? "true" : "false");
    wsButton.classList.toggle("is-open", open);
    if (open) {
      if (menuCloseTimer !== null) {
        window.clearTimeout(menuCloseTimer);
        menuCloseTimer = null;
      }
      mountPopoverMenu(wsMenu, wsBar);
      wsMenu.hidden = false;
      void (wsMenu as HTMLElement).offsetWidth;
      wsMenu.classList.add("is-open");
      syncMenuScrim(true, () => setMenuOpen(false), wsMenu);
    } else {
      wsMenu.classList.remove("is-open");
      syncMenuScrim(false, undefined, wsMenu);
      if (menuCloseTimer === null) {
        menuCloseTimer = window.setTimeout(() => {
          menuCloseTimer = null;
          wsMenu.hidden = true;
          showMenuView("list");
          opts.onMenuClosed?.();
        }, 180);
      }
    }
  };
  const isMenuOpen = () =>
    wsMenu.classList.contains("is-open") || opts.toolbar?.isMenuOpen?.() === true;

  const menuList = el("div", { class: "ws-menu-list" });
  const showMenuView = (view: "list" | "form" | "browse") => {
    menuList.hidden = view !== "list";
    menuForm.hidden = view !== "form";
    menuBrowse.hidden = view !== "browse";
    if (view === "list") hideFormError();
  };

  const canCreate = typeof opts.onCreateWorkspace === "function";
  const nameInput = el("input", {
    class: "ws-input",
    type: "text",
    placeholder: "My Project",
    maxlength: "60",
    autocomplete: "off",
    "aria-label": "Project name",
  }) as HTMLInputElement;
  const pathInput = el("input", {
    class: "ws-input mono",
    type: "text",
    placeholder: "/Users/you/Developer/my-project",
    spellcheck: "false",
    autocomplete: "off",
    "aria-label": "Project path on the device",
  }) as HTMLInputElement;
  const formErrorText = el("span");
  const formError = el("div", { class: "ws-form-error", hidden: true },
    workspaceIcon("TriangleAlert", 13, "var(--danger)"), formErrorText);
  const hideFormError = () => { formError.hidden = true; };
  const showFormError = (msg: string) => { formErrorText.textContent = msg; formError.hidden = false; };
  const createBtn = el("button", { class: "btn primary action-primary", type: "submit" }, "Create Project") as HTMLButtonElement;
  let createBusy = false;
  const syncCreateBusy = () => {
    createBtn.disabled = createBusy;
    createBtn.setAttribute("aria-busy", String(createBusy));
    createBtn.replaceChildren(
      ...(createBusy
        ? [el("span", { class: "spinner ws-btn-spinner", "aria-hidden": "true" })]
        : []),
      document.createTextNode(createBusy ? "Creating…" : "Create Project"),
    );
  };
  const canBrowse = typeof opts.onBrowseDir === "function";
  const browseBtn = el("button", {
    class: "ws-browse-btn",
    type: "button",
    title: "Browse folders on the device",
    "aria-label": "Browse folders on the device",
    onclick: () => void openBrowse(resolveBrowseStart()),
  }, icon("folderOpen", 14));
  const menuForm = el("form", { class: "ws-form", hidden: true, autocomplete: "off" },
    el("div", { class: "ws-form-head" },
      el("button", {
        class: "ws-back-btn", type: "button", title: "Back", "aria-label": "Back",
        onclick: () => showMenuView("list"),
      }, workspaceIcon("ChevronLeft", 15)),
      el("span", { class: "ws-form-title" }, "New Project")),
    el("label", { class: "ws-field" },
      el("span", { class: "ws-field-label" }, "Name"),
      nameInput),
    el("label", { class: "ws-field" },
      el("span", { class: "ws-field-label" }, "Path"),
      el("span", { class: "ws-input-wrap" }, pathInput, canBrowse ? browseBtn : null)),
    el("p", { class: "ws-hint" },
      "Pick the folder on the device — browse, or type an absolute path. A missing folder is created."),
    formError,
    el("div", { class: "ws-form-actions" },
      el("button", {
        class: "btn ghost", type: "button",
        onclick: () => setMenuOpen(false),
      }, "Cancel"),
      createBtn),
  );
  menuForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (createBusy || !opts.onCreateWorkspace) return;
    const name = nameInput.value.trim();
    const path = pathInput.value.trim();
    if (!name) return showFormError("Name is required.");
    if (!path) return showFormError("Path is required.");
    if (!path.startsWith("/")) return showFormError("Path must be absolute on the device (e.g. /Users/…).");
    hideFormError();
    createBusy = true;
    syncCreateBusy();
    void opts.onCreateWorkspace(name, path).then((res) => {
      createBusy = false;
      syncCreateBusy();
      if (!res.ok) {
        showFormError(res.error);
        return;
      }
      setMenuOpen(false);
    });
  });

  const browsePathText = el("span", { class: "ws-path-text" });
  const browseUpBtn = el("button", {
    class: "ws-up-btn", type: "button", title: "Parent folder", "aria-label": "Parent folder",
    onclick: () => {
      if (browseState?.parent) void openBrowse(browseState.parent);
    },
  }, workspaceIcon("ArrowUp", 13)) as HTMLButtonElement;
  const dirList = el("div", { class: "ws-dir-list", role: "listbox", "aria-label": "Folders" });
  const chooseLabel = el("span", { class: "ws-choose-label" });
  const menuBrowse = el("div", { class: "ws-browse", hidden: true },
    el("div", { class: "ws-form-head" },
      el("button", {
        class: "ws-back-btn", type: "button", title: "Back", "aria-label": "Back to the form",
        onclick: () => showMenuView("form"),
      }, workspaceIcon("ChevronLeft", 15)),
      el("span", { class: "ws-form-title" }, "Choose Folder")),
    el("div", { class: "ws-pathbar" }, icon("house", 13), browsePathText, browseUpBtn),
    dirList,
    el("div", { class: "ws-choose-row" },
      chooseLabel,
      el("button", {
        class: "btn ghost", type: "button",
        onclick: () => setMenuOpen(false),
      }, "Cancel"),
      el("button", {
        class: "btn primary action-primary", type: "button",
        onclick: () => {
          if (!browseState) return;
          pathInput.value = browseState.path;
          showMenuView("form");
          pathInput.focus();
        },
      }, "Choose This Folder")),
  );
  let browseState: { path: string; parent: string | null; dirs: string[] } | null = null;
  const resolveBrowseStart = (): string | null => {
    const typed = pathInput.value.trim();
    return typed.startsWith("/") ? typed : null;
  };
  const renderBrowseLoading = (path: string | null) => {
    browsePathText.textContent = path ?? "";
    browseUpBtn.disabled = true;
    chooseLabel.textContent = "";
    dirList.replaceChildren(el("div", { class: "ws-dir-note" },
      el("span", { class: "spinner ws-btn-spinner", "aria-hidden": "true" }), "Reading…"));
  };
  const openBrowse = async (path: string | null) => {
    if (!opts.onBrowseDir) return;
    showMenuView("browse");
    renderBrowseLoading(path);
    let res = await opts.onBrowseDir(path);
    if (!res.ok && path !== null) {
      renderBrowseLoading(null);
      res = await opts.onBrowseDir(null);
    }
    if (!res.ok) {
      clearKeyedChildren(dirList);
      dirList.replaceChildren(el("div", { class: "ws-dir-note" }, res.error));
      return;
    }
    browseState = res;
    browsePathText.textContent = res.path;
    browseUpBtn.disabled = res.parent === null;
    chooseLabel.textContent = res.path;
    chooseLabel.title = res.path;
    const basePath = res.path;
    reconcileKeyedChildren(dirList, res.dirs, {
      key: (dir) => `${basePath}/${dir}`,
      signature: (dir) => dir,
      create: (dir) => {
        const full = basePath === "/" ? `/${dir}` : `${basePath}/${dir}`;
        return el("button", {
          class: "ws-dir-item",
          type: "button",
          role: "option",
          onclick: () => void openBrowse(full),
        }, icon("folder", 15), el("span", { class: "ws-dir-name" }, dir));
      },
      update: () => {},
      empty: () => el("div", { class: "ws-dir-note" }, "No subfolders — use Choose This Folder."),
    });
  };

  const renderMenu = () => {
    type MenuEntry = { key: string; sig: string; build: () => HTMLElement };
    const entries: MenuEntry[] = [];
    if (opts.workspaces.length === 0 && !canCreate) {
      entries.push({
        key: "__empty__",
        sig: "1",
        build: () => el("p", { class: "new-task-workspace-menu-empty" }, "No projects yet."),
      });
    } else {
      for (const workspace of opts.workspaces) {
        const active = workspace.id === selectedId;
        entries.push({
          key: `ws:${workspace.id}`,
          sig: `${workspace.name}\0${workspace.path}\0${active}`,
          build: () =>
            el("button", {
              class: `new-task-workspace-item${active ? " is-active" : ""}`,
              type: "button",
              role: "option",
              "aria-selected": active ? "true" : "false",
              onclick: (e) => {
                e.stopPropagation();
                setMenuOpen(false);
                if (workspace.id !== selectedId) {
                  selectedId = workspace.id;
                  wsName.textContent = workspace.name;
                  renderMenu();
                  opts.onPickWorkspace(workspace.id);
                }
              },
            },
              el("span", { class: "new-task-workspace-item-name" }, workspace.name),
              el("span", { class: "new-task-workspace-item-path", title: workspace.path }, workspace.path),
            ),
        });
      }
      if (canCreate) {
        entries.push(
          {
            key: "__sep__",
            sig: "1",
            build: () => el("div", { class: "ws-menu-sep", "aria-hidden": "true" }),
          },
          {
            key: "__new__",
            sig: "1",
            build: () =>
              el("button", {
                class: "ws-new-project action-primary",
                type: "button",
                onclick: (e) => {
                  e.stopPropagation();
                  hideFormError();
                  showMenuView("form");
                  nameInput.focus();
                },
              }, icon("folderPlus", 15), el("span", {}, "New Project…")),
          },
        );
      }
    }
    reconcileKeyedChildren(menuList, entries, {
      key: (entry) => entry.key,
      signature: (entry) => entry.sig,
      create: (entry) => entry.build(),
      update: (node, entry) => {
        const next = entry.build();
        node.className = next.className;
        for (const attr of Array.from(node.attributes)) {
          if (!next.hasAttribute(attr.name)) node.removeAttribute(attr.name);
        }
        for (const attr of Array.from(next.attributes)) {
          node.setAttribute(attr.name, attr.value);
        }
        node.replaceChildren(...Array.from(next.childNodes));
      },
    });
  };
  wsMenu.append(menuList, menuForm, menuBrowse);

  const syncWorkspaceLabel = () => {
    const selected = opts.workspaces.find((w) => w.id === selectedId) ?? null;
    wsName.textContent = selected?.name ?? "No projects";
  };
  syncWorkspaceLabel();
  renderMenu();

  wsButton.addEventListener("click", (e) => {
    e.stopPropagation();
    setMenuOpen(!isMenuOpen());
  });
  const onDocClick = (ev: MouseEvent) => {
    if (!root.isConnected) {
      document.removeEventListener("click", onDocClick, true);
      return;
    }
    const target = ev.target as Node | null;
    if (target && (wsMenu.contains(target) || wsButton.contains(target))) return;
    if (isMenuOpen() && !createBusy) setMenuOpen(false);
  };
  document.addEventListener("click", onDocClick, true);

  const textarea = el("textarea", {
    rows: "1",
    placeholder: "Ask to build, fix, or explore… (Enter to send)",
    "aria-label": "New task prompt",
    disabled,
  }) as HTMLTextAreaElement;
  const legacySendBtn = el("button", { class: "send-btn", type: "button", disabled: true }, icon("send", 13), "Send") as HTMLButtonElement;
  const composeError = el("div", { class: "compose-error", hidden: true });

  const autoGrow = () => {
    textarea.style.height = "auto";
    const line = Number.parseFloat(window.getComputedStyle?.(textarea).lineHeight ?? "") || 20.25;
    textarea.style.height = `${Math.min(5 * line, Math.max(1 * line, textarea.scrollHeight))}px`;
  };
  let sendBlocked = true;
  let workflowActive = opts.isWorkflowSelected?.() === true;
  const syncSend = () => {
    const hasWorkflow = workflowActive || opts.isWorkflowSelected?.() === true;
    const hasContent = Boolean(hasWorkflow || textarea.value.trim() || opts.hasAttachments?.());
    const blocked = disabled || busy || !hasContent || !selectedId;
    sendBlocked = blocked;
    if (opts.toolbar) opts.toolbar.setSendDisabled(blocked);
    else legacySendBtn.disabled = blocked;
  };
  textarea.addEventListener("input", () => {
    autoGrow();
    syncSend();
  });
  if (opts.draft) {
    textarea.value = opts.draft;
    autoGrow();
  }
  syncSend();

  const send = () => {
    if (sendBlocked) return;
    opts.onSend(textarea.value.trim(), selectedId);
  };
  legacySendBtn.addEventListener("click", () => send());
  textarea.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !(e as KeyboardEvent).isComposing) {
      e.preventDefault();
      send();
    }
  });

  const composerCard = opts.toolbar
    ? el("div", { class: "composer-card" },
        opts.toolbar.attachments,
        textarea,
        opts.toolbar.root,
        composeError)
    : null;
  const setWorkflowActive = (active: boolean, color?: string | null) => {
    workflowActive = active;
    textarea.hidden = active;
    textarea.disabled = active || busy || disabled;
    if (composerCard) {
      const banner = opts.toolbar?.workflowBanner;
      if (banner) {
        if (active && banner.parentElement !== composerCard) {
          composerCard.prepend(banner);
        } else if (!active && banner.parentElement === composerCard) {
          banner.remove();
        }
      }
      composerCard.classList.toggle("is-workflow-mode", active);
      if (active && color) composerCard.style.setProperty("--wf-color", color);
      else composerCard.style.removeProperty("--wf-color");
    }
    syncSend();
  };
  if (workflowActive) setWorkflowActive(true);
  const composerBox = opts.composerLoading
    ? el("div", { class: "composer new-task-composer" }, buildComposerLoading())
    : composerCard
      ? el("div", { class: "composer new-task-composer" }, composerCard)
      : el("div", { class: "composer new-task-composer" },
          el("div", { class: "composer-row" }, textarea, legacySendBtn),
          composeError);
  root.append(composerBox);

  if (disabled && opts.disabledNote) {
    composeError.textContent = opts.disabledNote;
    composeError.classList.add("is-note");
    composeError.hidden = false;
  }

  return {
    root,
    textarea,
    triggerSend: () => send(),
    syncSend,
    setWorkflowActive,
    isMenuOpen,
    closeMenu: () => { if (wsMenu.classList.contains("is-open")) setMenuOpen(false); },
    setBusy(next: boolean) {
      busy = next;
      textarea.disabled = workflowActive || next || disabled;
      syncSend();
    },
    showError(msg: string) {
      composeError.classList.remove("is-note");
      composeError.textContent = msg;
      composeError.hidden = false;
    },
    clearError() {
      if (disabled && opts.disabledNote) return;
      composeError.hidden = true;
      composeError.textContent = "";
    },
  };
}

export function releaseNewTaskComposer(
  panel: NewTaskPanel,
  toolbar?: { setDisabled(disabled: boolean): void } | null,
): void {
  panel.setBusy(false);
  toolbar?.setDisabled(false);
}

export function buildComposerLoading(label = "Loading composer…"): HTMLElement {
  return el("div", { class: "composer-loading", role: "status", "aria-live": "polite" },
    el("span", { class: "spinner composer-loading-spinner", "aria-hidden": "true" }),
    el("span", { class: "composer-loading-label" }, label));
}

export interface ConversationCallbacks {
  onAnswerAsk(requestId: string, answer: { selected: string; selections?: string[]; custom: boolean }): void;
  onCancel(): void;
  demoSettledByCallId?: Map<string, DemoSettled> | null;
  demoOpenCallId?: string | null;
  demoStates?: Map<string, DemoCardState>;
  onSubmitDemoParams?: (
    toolCallId: string,
    values: Record<string, string | number | boolean | null>,
    note?: string,
  ) => void | Promise<void | DemoSubmitReceipt>;
}

export function renderConversation(
  session: Session,
  cb: ConversationCallbacks,
): { stream: HTMLElement; groups: ChatStreamGroup[] } {
  const { flow: stream, groups } = buildChatStream(session, {
    pendingAsk: session.pendingUserAsk ?? null,
    onAnswerAsk: (requestId, answer) => cb.onAnswerAsk(requestId, answer),
    ...(cb.demoStates ? { demoStates: cb.demoStates } : {}),
    ...(cb.demoSettledByCallId
      ? { demoSettledByCallId: cb.demoSettledByCallId }
      : {}),
    ...(cb.demoOpenCallId !== undefined
      ? { demoOpenCallId: cb.demoOpenCallId }
      : {}),
    ...(cb.onSubmitDemoParams
      ? {
          onSubmitDemoParams: (
            toolCallId: string,
            values: Record<string, string | number | boolean | null>,
            note?: string,
          ) => cb.onSubmitDemoParams?.(toolCallId, values, note),
        }
      : {}),
  });
  stream.scrollTop = stream.scrollHeight;
  return { stream, groups };
}

export { ChatLiveStream };

export function renderManageCards(opts: {
  currentKeyId: string | null;
  account: { username: string };
  onChangeAccount: (currentPassword: string, username: string | undefined, password: string | undefined) => void;
  keys: import("./types.js").KeySummary[];
  freshKey: { name: string; key: string } | null;
  info: import("./types.js").ServerInfo | null;
  audit: AuditEntry[];
  onClearAudit: () => void;
  prompts: PromptLogEntry[];
  devices: DeviceSummary[];
  onCreateKey: () => void;
  onCopyKey: (k: import("./types.js").KeySummary) => Promise<boolean>;
  onRenameKey: (k: import("./types.js").KeySummary) => void;
  onRotateKey: (k: import("./types.js").KeySummary) => void;
  onDeleteKey: (k: import("./types.js").KeySummary) => void;
  onDismissFreshKey: () => void;
  onBlock: (d: DeviceSummary, blocked: boolean) => void;
  onRemove: (d: DeviceSummary) => void;
  security?: {
    bans: Array<{ ip: string; reason: string; bannedAt: number; expiresAt: number }>;
    failures: Array<{ ip: string; failures: number; strikes: number; blockedUntil: number }>;
  };
  onBanIp?: (ip: string) => void;
  onUnbanIp?: (ip: string) => void;
}): HTMLElement {
  const body = el("div", { class: "manage-body" });

  const makeKeyCopyBtn = (k: import("./types.js").KeySummary, iconOnly: boolean): HTMLButtonElement => {
    const btn = el("button", {
      class: iconOnly ? "m-row-btn" : "ghost-btn",
      type: "button",
      title: "Copy key",
      "aria-label": `Copy key ${k.name}`,
    }, icon("copy", iconOnly ? 15 : 12), iconOnly ? null : "Copy") as HTMLButtonElement;
    const setBtn = (iconName: string, label: string) => {
      const tpl = document.createElement("template");
      tpl.innerHTML = icon(iconName, iconOnly ? 15 : 12);
      btn.replaceChildren(tpl.content, ...(iconOnly ? [] : [document.createTextNode(label)]));
    };
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      btn.disabled = true;
      let settled = false;
      const restore = () => window.setTimeout(() => {
        setBtn("copy", "Copy");
        btn.disabled = false;
      }, 1500);
      void opts.onCopyKey(k).then((ok) => {
        if (settled) return;
        settled = true;
        setBtn(ok ? "check" : "x", ok ? "Copied" : "Failed");
        restore();
      }).catch(() => {
        if (settled) return;
        settled = true;
        setBtn("x", "Failed");
        restore();
      });
    });
    return btn;
  };
  const keyTbody = el("tbody");
  const keyMobileRows = el("div", { class: "m-rows", "aria-label": "API keys" });
  for (const k of opts.keys) {
    const isCurrent = opts.currentKeyId !== null && k.id === opts.currentKeyId;
    keyTbody.append(el("tr", { class: "static" },
      el("td", {},
        el("span", { class: "cell-title" }, k.name),
        isCurrent ? el("span", { class: "key-badge" }, "this key") : null,
      ),
      el("td", {}, el("span", { class: "key-mono" }, `jbr_…${k.keyTail}`)),
      el("td", {}, `${k.deviceCount}`),
      el("td", { class: "cell-sub" }, new Date(k.createdAt).toLocaleDateString()),
      el("td", {},
        el("span", { class: "cell-actions" },
          makeKeyCopyBtn(k, false),
          el("button", { class: "ghost-btn", onclick: () => opts.onRenameKey(k) }, "Rename"),
          el("button", { class: "ghost-btn", onclick: () => opts.onRotateKey(k) }, "Rotate"),
          el("button", { class: "ghost-btn danger action-danger action-danger-list", onclick: () => opts.onDeleteKey(k) }, "Delete"),
        ),
      ),
    ));
    keyMobileRows.append(el("div", { class: "m-row" },
      el("div", { class: "m-row-main" },
        el("div", { class: "m-row-title" }, k.name, isCurrent ? el("span", { class: "key-badge" }, "this key") : null),
        el("div", { class: "m-row-sub key-mono" }, `jbr_…${k.keyTail} · ${k.deviceCount} device${k.deviceCount === 1 ? "" : "s"} · ${new Date(k.createdAt).toLocaleDateString()}`),
      ),
      el("div", { class: "m-row-actions" },
        makeKeyCopyBtn(k, true),
        el("button", { class: "m-row-btn", type: "button", title: "Rename", "aria-label": `Rename ${k.name}`, onclick: () => opts.onRenameKey(k) }, icon("pencil", 15)),
        el("button", { class: "m-row-btn", type: "button", title: "Rotate", "aria-label": `Rotate ${k.name}`, onclick: () => opts.onRotateKey(k) }, icon("refresh", 15)),
        el("button", { class: "m-row-btn danger", type: "button", title: "Delete", "aria-label": `Delete ${k.name}`, onclick: () => opts.onDeleteKey(k) }, icon("trash2", 15)),
      ),
    ));
  }
  if (!opts.keys.length) {
    keyTbody.append(el("tr", { class: "static" }, el("td", { colspan: "5", class: "empty-cell" }, "No keys.")));
    keyMobileRows.append(el("div", { class: "m-row m-row-empty" }, "No keys."));
  }
  const keysCard = el("div", { class: "card", "data-manage-section": "keys" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("keys")),
      el("div", {},
        el("div", { class: "t" }, "API Keys"),
        el("div", { class: "d" }, `${opts.keys.length} keys · devices are grouped by the key they registered with`),
      ),
      el("div", { class: "card-actions" },
        el("button", { class: "ghost-btn action-primary", onclick: () => opts.onCreateKey() }, icon("plus", 12) as unknown as string, "New Key"),
      ),
    ),
  );
  if (opts.freshKey) {
    keysCard.append(el("div", { class: "key-once" },
      el("div", { class: "t" }, `New key “${opts.freshKey.name}” — copy it now, it is shown only once.`),
      el("div", { class: "key-row" },
        el("div", { class: "key-val revealed" }, opts.freshKey.key),
        el("button", {
          class: "ghost-btn",
          onclick: () => void navigator.clipboard?.writeText(opts.freshKey!.key).then(() => {  }),
        }, icon("copy", 12) as unknown as string, "Copy"),
        el("button", { class: "ghost-btn", onclick: () => opts.onDismissFreshKey() }, "Done"),
      ),
    ));
  }
  keysCard.append(el("div", { class: "card-body flush" },
    el("div", { class: "card-scroll" },
      el("table", { class: "zebra dev-table" },
        el("thead", {}, el("tr", {},
          el("th", {}, "Name"),
          el("th", { style: "width:130px" }, "Key"),
          el("th", { style: "width:80px" }, "Devices"),
          el("th", { style: "width:110px" }, "Created"),
          el("th", {}, ""),
        )),
        keyTbody,
      ),
      keyMobileRows,
    ),
  ));
  body.append(keysCard);

  const userRow = el("input", { class: "account-input", value: opts.account.username, placeholder: "username" }) as HTMLInputElement;
  const passRow = el("input", { class: "account-input", type: "password", placeholder: "New password (min 4 chars, blank = keep)" }) as HTMLInputElement;
  const curRow = el("input", { class: "account-input", type: "password", placeholder: "Current password" }) as HTMLInputElement;
  const accountErr = el("div", { class: "account-err" });
  const saveBtn = el("button", { class: "ghost-btn action-primary" }, "Save") as HTMLButtonElement;
  saveBtn.addEventListener("click", () => {
    accountErr.textContent = "";
    if (!curRow.value) {
      accountErr.textContent = "Enter your current password to confirm.";
      return;
    }
    opts.onChangeAccount(
      curRow.value,
      userRow.value.trim() || undefined,
      passRow.value || undefined,
    );
  });
  body.append(el("div", { class: "card", "data-manage-section": "account" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("account")),
      el("div", {},
        el("div", { class: "t" }, "Console Account"),
        el("div", { class: "d" }, "Username and password for this web console"),
      ),
      el("div", { class: "card-actions" }, saveBtn),
    ),
    el("div", { class: "card-body" },
      el("div", { class: "account-rows" }, userRow, passRow, curRow, accountErr),
    ),
  ));

  const kv = el("dl", { class: "kv" });
  if (opts.info) {
    const up = opts.info.uptimeSec;
    const upStr = up > 86400 ? `${Math.floor(up / 86400)}d ${Math.floor((up % 86400) / 3600)}h` : `${Math.floor(up / 3600)}h ${Math.floor((up % 3600) / 60)}m`;
    kv.append(
      el("div", {}, el("dt", {}, "Version"), el("dd", {}, opts.info.version)),
      el("div", {}, el("dt", {}, "Uptime"), el("dd", {}, upStr)),
      el("div", {}, el("dt", {}, "Devices"), el("dd", {}, `${opts.info.devicesOnline} online / ${opts.info.devicesRegistered} registered`)),
      el("div", {}, el("dt", {}, "Viewers"), el("dd", {}, String(opts.info.viewers))),
      el("div", {}, el("dt", {}, "Memory"), el("dd", {}, `${opts.info.rssMB} MB`)),
    );
  } else {
    kv.append(el("div", {}, el("dt", {}, "Status"), el("dd", {}, "loading…")));
  }
  body.append(el("div", { class: "card", "data-manage-section": "relay" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("relay")),
      el("div", {},
        el("div", { class: "t" }, "Relay Server"),
        el("div", { class: "d" }, location.host),
      ),
    ),
    el("div", { class: "card-body" }, kv),
  ));

  const devTbody = el("tbody");
  const devMobileRows = el("div", { class: "m-rows", "aria-label": "Devices" });
  for (const d of opts.devices) {
    devTbody.append(el("tr", { class: "static" },
      el("td", {}, el("span", { class: `dev-dot${d.online ? " online" : ""}` })),
      el("td", {}, el("div", { class: "cell-title" }, d.name), el("div", { class: "cell-sub" }, `${d.platform} · ${d.version}`)),
      el("td", { class: "cell-sub" }, d.keyName ?? "—"),
      el("td", {}, relTime(d.lastSeen)),
      el("td", {}, el("span", { class: `state-flag${d.blocked ? " blocked" : ""}` }, d.blocked ? "blocked" : "ok")),
      el("td", {},
        el("span", { class: "cell-actions" },
          el("button", { class: d.blocked ? "ghost-btn action-primary" : "ghost-btn", onclick: () => opts.onBlock(d, !d.blocked) }, d.blocked ? "Unblock" : "Block"),
          el("button", { class: "ghost-btn danger action-danger action-danger-list", onclick: () => opts.onRemove(d) }, "Remove"),
        ),
      ),
    ));
    devMobileRows.append(el("div", { class: "m-row" },
      el("span", { class: `dev-dot${d.online ? " online" : ""}` }),
      el("div", { class: "m-row-main" },
        el("div", { class: "m-row-title" }, d.name),
        el("div", { class: "m-row-sub" }, `${d.platform} · ${d.version} · ${d.keyName ?? "—"} · ${relTime(d.lastSeen)}${d.blocked ? " · blocked" : ""}`),
      ),
      el("div", { class: "m-row-actions" },
        el("button", {
          class: "m-row-btn", type: "button",
          title: d.blocked ? "Unblock" : "Block",
          "aria-label": `${d.blocked ? "Unblock" : "Block"} ${d.name}`,
          onclick: () => opts.onBlock(d, !d.blocked),
        }, icon(d.blocked ? "shield" : "shieldOff", 15)),
        el("button", {
          class: "m-row-btn danger", type: "button",
          title: "Remove", "aria-label": `Remove ${d.name}`,
          onclick: () => opts.onRemove(d),
        }, icon("trash2", 15)),
      ),
    ));
  }
  if (!opts.devices.length) {
    devTbody.append(el("tr", { class: "static" }, el("td", { colspan: "6", class: "empty-cell" }, "No devices registered yet.")));
    devMobileRows.append(el("div", { class: "m-row" }, el("div", { class: "m-row-sub" }, "No devices registered yet.")));
  }
  body.append(el("div", { class: "card", "data-manage-section": "devices" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("devices")),
      el("div", {},
        el("div", { class: "t" }, "Devices"),
        el("div", { class: "d" }, `${opts.devices.length} registered`),
      ),
    ),
    el("div", { class: "card-body flush" },
      el("div", { class: "card-scroll" },
        el("table", { class: "zebra dev-table" },
          el("thead", {}, el("tr", {},
            el("th", { style: "width:44px" }, ""),
            el("th", {}, "Device"),
            el("th", { style: "width:110px" }, "Key"),
            el("th", { style: "width:100px" }, "Last seen"),
            el("th", { style: "width:80px" }, "State"),
            el("th", {}, ""),
          )),
          devTbody,
        ),
        devMobileRows,
      ),
    ),
  ));

  if (opts.security) {
    const fmtWhen = (ts: number): string => {
      const d = new Date(ts);
      const hhmm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
      return `${d.toLocaleDateString()} ${hhmm}`;
    };
    const banTbody = el("tbody");
    const banMobileRows = el("div", { class: "m-rows", "aria-label": "Banned IPs" });
    for (const rec of opts.security.bans) {
      const expires = rec.expiresAt > 0 ? fmtWhen(rec.expiresAt) : "permanent";
      banTbody.append(el("tr", { class: "static" },
        el("td", {}, el("span", { class: "key-mono" }, rec.ip)),
        el("td", { class: "cell-sub" }, rec.reason),
        el("td", { class: "cell-sub" }, relTime(rec.bannedAt)),
        el("td", { class: "cell-sub" }, expires),
        el("td", {},
          el("span", { class: "cell-actions" },
            el("button", { class: "ghost-btn action-primary", onclick: () => opts.onUnbanIp?.(rec.ip) }, "Unban"),
          ),
        ),
      ));
      banMobileRows.append(el("div", { class: "m-row" },
        el("div", { class: "m-row-main" },
          el("div", { class: "m-row-title key-mono" }, rec.ip),
          el("div", { class: "m-row-sub" }, `${rec.reason} · until ${expires}`),
        ),
        el("div", { class: "m-row-actions" },
          el("button", {
            class: "m-row-btn", type: "button",
            title: "Unban", "aria-label": `Unban ${rec.ip}`,
            onclick: () => opts.onUnbanIp?.(rec.ip),
          }, icon("x", 15)),
        ),
      ));
    }
    if (!opts.security.bans.length) {
      banTbody.append(el("tr", { class: "static" }, el("td", { colspan: "5", class: "empty-cell" }, "No banned IPs.")));
      banMobileRows.append(el("div", { class: "m-row m-row-empty" }, "No banned IPs."));
    }

    const throttleRows = el("tbody");
    const throttleMobileRows = el("div", { class: "m-rows", "aria-label": "Throttled IPs" });
    for (const snap of opts.security.failures) {
      const state = snap.blockedUntil > 0 ? `locked ${fmtWhen(snap.blockedUntil)}` : `${snap.failures} failures`;
      throttleRows.append(el("tr", { class: "static" },
        el("td", {}, el("span", { class: "key-mono" }, snap.ip)),
        el("td", {}, `${snap.failures}`),
        el("td", {}, `${snap.strikes}`),
        el("td", { class: "cell-sub" }, state),
        el("td", {},
          el("span", { class: "cell-actions" },
            el("button", { class: "ghost-btn action-danger", onclick: () => opts.onBanIp?.(snap.ip) }, "Ban"),
          ),
        ),
      ));
      throttleMobileRows.append(el("div", { class: "m-row" },
        el("div", { class: "m-row-main" },
          el("div", { class: "m-row-title key-mono" }, snap.ip),
          el("div", { class: "m-row-sub" }, `${state} · ${snap.strikes} strike${snap.strikes === 1 ? "" : "s"}`),
        ),
        el("div", { class: "m-row-actions" },
          el("button", {
            class: "m-row-btn danger", type: "button",
            title: "Ban", "aria-label": `Ban ${snap.ip}`,
            onclick: () => opts.onBanIp?.(snap.ip),
          }, icon("shieldOff", 15)),
        ),
      ));
    }

    body.append(el("div", { class: "card", "data-manage-section": "security" },
      el("div", { class: "card-head" },
        el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("security")),
        el("div", {},
          el("div", { class: "t" }, "Security"),
          el("div", { class: "d" }, `${opts.security.bans.length} banned IP${opts.security.bans.length === 1 ? "" : "s"} · auto-ban after 3 lockouts`),
        ),
        el("span", { class: "spacer" }),
        el("button", { class: "ghost-btn action-primary", onclick: () => opts.onBanIp?.("") }, icon("plus", 12), "Ban IP…"),
      ),
      el("div", { class: "card-body flush" },
        el("div", { class: "card-scroll" },
          el("table", { class: "zebra dev-table" },
            el("thead", {}, el("tr", {},
              el("th", { style: "width:130px" }, "IP"),
              el("th", {}, "Reason"),
              el("th", { style: "width:100px" }, "Banned"),
              el("th", { style: "width:120px" }, "Expires"),
              el("th", {}, ""),
            )),
            banTbody,
          ),
          banMobileRows,
          opts.security.failures.length
            ? el("table", { class: "zebra dev-table", style: "margin-top:10px" },
                el("thead", {}, el("tr", {},
                  el("th", { style: "width:130px" }, "Throttled IP"),
                  el("th", { style: "width:80px" }, "Fails"),
                  el("th", { style: "width:80px" }, "Strikes"),
                  el("th", {}, "State"),
                  el("th", {}, ""),
                )),
                throttleRows,
              )
            : null,
          opts.security.failures.length ? throttleMobileRows : null,
        ),
      ),
    ));
  }

  const promptTbody = el("tbody");
  const promptMobileRows = el("div", { class: "m-rows", "aria-label": "Remote prompts" });
  for (const p of opts.prompts) {
    const t = new Date(p.ts);
    const hhmmss = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}`;
    promptTbody.append(el("tr", { class: "static" },
      el("td", { class: "cell-sub" }, hhmmss),
      el("td", {},
        el("div", { class: "cell-title" }, p.deviceName),
        el("div", { class: "cell-sub" }, p.keyName || "—"),
      ),
      el("td", { class: "cell-sub" }, p.actor),
      el("td", { class: "cell-sub" }, p.action),
      el("td", { class: "cell-prompt" }, p.text),
    ));
    promptMobileRows.append(el("div", { class: "m-row" },
      el("div", { class: "m-row-main" },
        el("div", { class: "m-row-title" }, `${p.deviceName} · ${p.action}`),
        el("div", { class: "m-row-sub" }, `${p.actor}${p.keyName ? ` · ${p.keyName}` : ""} · ${hhmmss}`),
        el("div", { class: "m-row-text" }, p.text),
      ),
    ));
  }
  if (!opts.prompts.length) {
    promptTbody.append(el("tr", { class: "static" }, el("td", { colspan: "5", class: "empty-cell" }, "No remote prompts yet.")));
    promptMobileRows.append(el("div", { class: "m-row m-row-empty" }, "No remote prompts yet."));
  }
  body.append(el("div", { class: "card", "data-manage-section": "prompts" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("prompts")),
      el("div", {},
        el("div", { class: "t" }, "Remote Prompts"),
        el("div", { class: "d" }, "Full text sent from the web console, newest first"),
      ),
    ),
    el("div", { class: "card-body flush" },
      el("div", { class: "card-scroll" },
        el("table", { class: "zebra" },
          el("thead", {}, el("tr", {},
            el("th", { style: "width:80px" }, "Time"),
            el("th", { style: "width:130px" }, "Target"),
            el("th", { style: "width:90px" }, "Source"),
            el("th", { style: "width:150px" }, "Action"),
            el("th", {}, "Prompt"),
          )),
          promptTbody,
        ),
        promptMobileRows,
      ),
    ),
  ));

  const auditTbody = el("tbody");
  const auditMobileRows = el("div", { class: "m-rows", "aria-label": "Audit log" });
  for (const entry of opts.audit) {
    const t = new Date(entry.ts);
    const hhmmss = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}`;
    const isAuthFail = entry.action === "loginFailed" || entry.action === "loginLocked" || entry.action === "authFailed";
    auditTbody.append(el("tr", { class: "static" },
      el("td", {}, hhmmss),
      el("td", {}, entry.actor),
      el("td", { class: isAuthFail ? "cell-danger" : undefined }, entry.action),
      el("td", { class: "cell-sub" }, entry.detail ?? ""),
    ));
    auditMobileRows.append(el("div", { class: "m-row" },
      el("div", { class: "m-row-main" },
        el("div", { class: `m-row-title m-row-title-compact${isAuthFail ? " cell-danger" : ""}` }, `${entry.actor} · ${entry.action}`),
        el("div", { class: "m-row-sub" }, `${hhmmss}${entry.detail ? ` · ${entry.detail}` : ""}`),
      ),
    ));
  }
  if (!opts.audit.length) {
    auditTbody.append(el("tr", { class: "static" }, el("td", { colspan: "4", class: "empty-cell" }, "No activity yet.")));
    auditMobileRows.append(el("div", { class: "m-row m-row-empty" }, "No activity yet."));
  }
  body.append(el("div", { class: "card", "data-manage-section": "audit" },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("audit")),
      el("div", {},
        el("div", { class: "t" }, "Audit Log"),
        el("div", { class: "d" }, "Every remote command, newest first"),
      ),
      el("div", { class: "card-actions" },
        el("button", {
          class: "ghost-btn action-danger", type: "button",
          title: "Clear the audit log", "aria-label": "Clear audit log",
          onclick: () => opts.onClearAudit(),
        }, icon("trash2", 12) as unknown as string, "Clear"),
      ),
    ),
    el("div", { class: "card-body flush" },
      el("div", { class: "card-scroll is-capped" },
        el("table", { class: "zebra" },
          el("thead", {}, el("tr", {},
            el("th", { style: "width:80px" }, "Time"),
            el("th", { style: "width:90px" }, "Actor"),
            el("th", { style: "width:140px" }, "Action"),
            el("th", {}, "Detail"),
          )),
          auditTbody,
        ),
        auditMobileRows,
      ),
    ),
  ));
  return body;
}

import { DEFAULT_MANIFEST_URL, tryNormalizeManifestUrl } from "./maintenanceDraft.js";
export interface DeviceMaintenancePanel {
  status: {
    supervised?: boolean;
    installDir?: string;
    current?: string | null;
    previous?: string | null;
    releases?: string[];
    updateServerUrl?: string;
    defaultUpdateServerUrl?: string;
  } | null;
  form: {
    source: string;
    sha256: string;
    force: boolean;
    manifestUrl: string;
    version?: string;
    channel?: MaintenanceChannel;
  };
  checking: boolean;
  savingManifest?: boolean;
  deviceManifestUrl?: string;
  releaseCheck?: {
    checkedAt: number | null;
    error: string | null;
    version: string | null;
    keptSelection: boolean;
  };
  pending: string | null;
  logOpen: boolean;
  onLogToggle: (open: boolean) => void;
  openSections?: Partial<Record<"package" | "command" | "installation", boolean>>;
  onSectionToggle?: (section: "package" | "command" | "installation", open: boolean) => void;
  onFormChange: (patch: Partial<DeviceMaintenancePanel["form"]>) => void;
  onRestart: (d: DeviceSummary) => void;
  onReboot?: (d: DeviceSummary) => void;
  restartTitle?: string;
  restartHint?: string;
  sourcePlaceholder?: string;
  onUpdate: (d: DeviceSummary) => void;
  onCheckUpdate: (d: DeviceSummary) => void;
  onSaveManifestToDevice?: (d: DeviceSummary) => void;
  onRefreshStatus: (d: DeviceSummary) => void;
  exec?: {
    command: string;
    running: boolean;
    last: (DeviceExecResult & { command: string; ts: number }) | null;
    onCommandChange: (command: string) => void;
    onRun: (d: DeviceSummary) => void;
  };
}

export function isAgentdDevice(device: DeviceSummary | null): device is DeviceSummary {
  return device !== null && device.platform.startsWith("linux");
}

export function hasDeviceCap(device: DeviceSummary | null, cap: string): boolean {
  if (!device) return false;
  const caps = device.caps;
  if (Array.isArray(caps) && caps.length > 0) return caps.includes(cap);
  return isAgentdDevice(device);
}

export function supportsMaintenance(device: DeviceSummary | null): boolean {
  return hasDeviceCap(device, "maintenance");
}

export function supportsReboot(device: DeviceSummary | null): boolean {
  return hasDeviceCap(device, "reboot");
}

export function supportsExec(device: DeviceSummary | null): boolean {
  return hasDeviceCap(device, "exec");
}

const MAINT_PHASE_LABEL: Record<DeviceMaintenanceState["phase"], string> = {
  idle: "Idle",
  queued: "Queued",
  running: "Updating",
  done: "Done",
  failed: "Failed",
};

const MAINT_STALE_MS = 90_000;

function maintenanceProgressStale(live: DeviceMaintenanceState | null): boolean {
  if (!live || (live.phase !== "queued" && live.phase !== "running")) return false;
  if (typeof live.ts !== "number" || !Number.isFinite(live.ts)) return true;
  return Date.now() - live.ts > MAINT_STALE_MS;
}

const MAINT_STEP_BUCKETS = ["Download", "Verify", "Extract", "Install", "Restart"] as const;
const MAINT_STEP_ONGOING = ["Downloading", "Verifying", "Extracting", "Installing", "Restarting"] as const;
const MAINT_STEP_BUCKET: Record<string, number> = {
  download: 0,
  verify: 1,
  extract: 2,
  smoke: 2,
  install: 3,
  switch: 3,
  units: 3,
  restart: 4,
};

function fmtMaintMb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function buildMaintStepTrack(live: DeviceMaintenanceState, bucketIdx: number): HTMLElement {
  const done = live.phase === "done";
  const failed = live.phase === "failed";
  const track = el("div", {
    class: "maint-steps",
    role: "list",
    "aria-label": `Update steps — ${MAINT_STEP_BUCKETS.map((label, i) =>
      `${label} ${done || i < bucketIdx ? "done" : i === bucketIdx ? (failed ? "failed" : "in progress") : "pending"}`,
    ).join(", ")}`,
  });
  MAINT_STEP_BUCKETS.forEach((label, i) => {
    const state = done || i < bucketIdx ? "is-done" : i === bucketIdx ? (failed ? "is-failed" : "is-current") : "";
    const dot = el("span", { class: "maint-step-dot" });
    if (state === "is-done") {
      dot.append(el("span", { class: "maint-step-glyph", "aria-hidden": "true" }, icon("check", 9)));
    } else if (state === "is-current") {
      dot.append(el("span", { class: "spinner", "aria-hidden": "true" }));
    } else if (state === "is-failed") {
      dot.append(el("span", { class: "maint-step-glyph", "aria-hidden": "true" }, icon("x", 9)));
    }
    track.append(
      el("div", { class: `maint-step${state ? " " + state : ""}`, role: "listitem" },
        dot,
        el("span", { class: "maint-step-label" }, label),
      ),
    );
  });
  return track;
}

function buildMaintProgressRow(live: DeviceMaintenanceState): HTMLElement | null {
  if (live.phase !== "running" || live.step !== "download") return null;
  const p = live.progress;
  if (!p || typeof p.receivedBytes !== "number") return null;
  const fill = el("div", {
    class: `maint-progress-fill${typeof p.pct === "number" ? "" : " is-indet"}`,
    ...(typeof p.pct === "number" ? { style: `width:${p.pct}%` } : {}),
  });
  const label = `${fmtMaintMb(p.receivedBytes)}${typeof p.totalBytes === "number" ? ` / ${fmtMaintMb(p.totalBytes)}` : ""}`;
  const rate = typeof p.bytesPerSec === "number" ? `${fmtMaintMb(p.bytesPerSec)}/s` : "";
  return el("div", { class: "maint-progress" },
    el("div", {
      class: "maint-progress-bar", role: "progressbar", "aria-label": "Download progress",
      "aria-valuemin": "0", "aria-valuemax": "100",
      ...(typeof p.pct === "number" ? { "aria-valuenow": String(p.pct) } : {}),
    }, fill),
    el("div", { class: "maint-progress-meta" },
      el("span", { class: "maint-progress-label mono" }, label),
      el("span", { class: "maint-progress-rate mono" }, rate),
    ),
  );
}


function stripMaintenanceVolatile(device: DeviceSummary): DeviceSummary {
  const maintenance = device.maintenance;
  if (!maintenance) return { ...device, lastSeen: 0, ipHistory: undefined };
  const { progress: _progress, ts: _ts, logTail: _logTail, ...stable } = maintenance;
  return {
    ...device,
    lastSeen: 0,
    ipHistory: undefined,
    maintenance: stable as DeviceMaintenanceState,
  };
}

export function isMaintenanceTickOnly(
  prev: DeviceSummary[],
  next: DeviceSummary[],
): boolean {
  if (prev.length !== next.length) return false;
  return next.every((device, i) => {
    const before = prev[i]!;
    return (
      device.deviceId === before.deviceId &&
      JSON.stringify(stripMaintenanceVolatile(device)) ===
        JSON.stringify(stripMaintenanceVolatile(before))
    );
  });
}

function maintenanceBusy(live: DeviceMaintenanceState | null): boolean {
  const stale = maintenanceProgressStale(live);
  return (live?.phase === "queued" || live?.phase === "running") && !stale;
}

function maintenanceChipText(live: DeviceMaintenanceState | null): string {
  const stale = maintenanceProgressStale(live);
  const busy = maintenanceBusy(live);
  const livePhase = live?.phase ?? "idle";
  const chipBase = busy
    ? live?.source === "reboot"
      ? "Rebooting"
      : live?.step === "download" && typeof live.progress?.pct === "number"
        ? `Updating · ${live.progress.pct}%`
        : MAINT_PHASE_LABEL[livePhase]
    : MAINT_PHASE_LABEL[livePhase];
  return `${chipBase}${stale ? " · stalled" : ""}${live?.version && live.phase === "done" ? ` · ${live.version}` : ""}`;
}

function maintenanceChipShape(live: DeviceMaintenanceState | null): string {
  if (!live) return "none";
  const stale = maintenanceProgressStale(live);
  const busy = (live.phase === "queued" || live.phase === "running") && !stale;
  return [
    live.phase,
    busy ? "busy" : "-",
    stale ? "stale" : "-",
    live.source === "reboot" ? "reboot" : "-",
    live.step === "download" && typeof live.progress?.pct === "number" ? "pct" : "-",
    live.version && live.phase === "done" ? "ver" : "-",
  ].join("|");
}

export function buildMaintenanceChip(live: DeviceMaintenanceState | null): HTMLElement {
  const busy = maintenanceBusy(live);
  return el("span", {
    class: `maint-chip${live?.phase === "failed" ? " is-failed" : ""}${busy ? " is-busy" : ""}${live?.phase === "done" ? " is-done" : ""}`,
    "data-maint-shape": maintenanceChipShape(live),
  },
    ...(busy ? [el("span", { class: "spinner maint-spinner", "aria-hidden": "true" })] : []),
    maintenanceChipText(live),
  );
}

function maintenanceZoneShape(live: DeviceMaintenanceState | null, panel: DeviceMaintenancePanel): string {
  if (!live || live.phase === "idle") {
    return `idle|${panel.form.source.trim() ? "src" : "empty"}`;
  }
  const bucketIdx = live.step !== undefined ? MAINT_STEP_BUCKET[live.step] : undefined;
  const showBar = live.phase === "running" && live.step === "download" &&
    !!live.progress && typeof live.progress.receivedBytes === "number";
  return [
    live.phase,
    live.source === "reboot" ? "reboot" : "update",
    bucketIdx ?? "-",
    live.error ? "err" : "-",
    maintenanceProgressStale(live) ? "stale" : "-",
    live.source ? "src" : "-",
    showBar ? (typeof live.progress?.pct === "number" ? "det" : "indet") : "-",
    live.logTail ? (bucketIdx !== undefined ? "logf" : "logr") : "-",
    live.ts ? "ts" : "-",
  ].join("|");
}

function patchMaintenanceZoneVolatile(zone: HTMLElement, live: DeviceMaintenanceState): void {
  const p = live.progress;
  if (live.phase === "running" && live.step === "download" && p && typeof p.receivedBytes === "number") {
    if (typeof p.pct === "number") {
      const fill = zone.querySelector<HTMLElement>(".maint-progress-fill");
      if (fill) fill.style.width = `${p.pct}%`;
      zone.querySelector<HTMLElement>(".maint-progress-bar")?.setAttribute("aria-valuenow", String(p.pct));
    }
    const label = zone.querySelector<HTMLElement>(".maint-progress-label");
    if (label) {
      label.textContent = `${fmtMaintMb(p.receivedBytes)}${typeof p.totalBytes === "number" ? ` / ${fmtMaintMb(p.totalBytes)}` : ""}`;
    }
    const rate = zone.querySelector<HTMLElement>(".maint-progress-rate");
    if (rate) rate.textContent = typeof p.bytesPerSec === "number" ? `${fmtMaintMb(p.bytesPerSec)}/s` : "";
  }
  const pctEl = zone.querySelector<HTMLElement>(".maint-percent");
  if (pctEl && typeof p?.pct === "number") pctEl.textContent = `${p.pct}%`;
  const timeEl = zone.querySelector<HTMLElement>(".maint-time");
  if (timeEl && live.ts) timeEl.textContent = relTime(live.ts);
  const log = zone.querySelector<HTMLElement>(".maint-log");
  if (log && live.logTail) log.textContent = live.logTail;
}

export function buildMaintenanceLiveZone(
  live: DeviceMaintenanceState | null,
  panel: DeviceMaintenancePanel,
): HTMLElement {
  const zone = el("div", { class: "maint-live-zone" });
  zone.dataset.maintShape = maintenanceZoneShape(live, panel);
  if (!live || live.phase === "idle") {
    if (!panel.form.source.trim()) {
      zone.append(el("div", { class: "maint-notice" }, icon("warn", 14),
        el("span", {}, "Fetch the latest release, or open the package settings to enter a source manually.")));
    }
    return zone;
  }
  const busy = maintenanceBusy(live);
  const bucketIdx = live.step !== undefined ? MAINT_STEP_BUCKET[live.step] : undefined;
  const phaseText = busy
    ? live.source === "reboot"
      ? "Rebooting"
      : bucketIdx !== undefined
        ? MAINT_STEP_ONGOING[bucketIdx]
        : MAINT_PHASE_LABEL[live.phase]
    : MAINT_PHASE_LABEL[live.phase];
  const operation = live.source === "reboot" ? "Reboot" : "Update";
  const liveRow = el("div", { class: "maint-live" },
    el("span", { class: "maint-phase cell-sub" },
      live.phase === "done" ? `${operation} complete` : live.phase === "failed" ? `${operation} failed` : phaseText),
  );
  if (live.step === "download" && typeof live.progress?.pct === "number" && live.phase === "running") {
    liveRow.append(el("span", { class: "maint-percent" }, `${live.progress.pct}%`));
  } else if (live.ts) {
    liveRow.append(el("span", { class: "maint-time" }, relTime(live.ts)));
  }
  zone.append(liveRow);
  if (live.error) {
    zone.append(el("div", { class: "maint-error", role: "alert" }, icon("warn", 12), el("span", {}, live.error)));
  }
  if (maintenanceProgressStale(live)) {
    zone.append(el("div", { class: "maint-notice is-warning", role: "alert" }, icon("warn", 14),
      el("span", {}, "No progress for 90 seconds — actions unlocked. Check the log or restart the service if needed.")));
  }
  if (live.source) {
    zone.append(el("div", { class: "maint-src mono", title: live.source },
      live.source.split("/").pop() ?? live.source));
  }
  const progressRow = buildMaintProgressRow(live);
  if (progressRow) zone.append(progressRow);
  if (bucketIdx !== undefined && (live.phase === "running" || live.phase === "done" || live.phase === "failed")) {
    zone.append(buildMaintStepTrack(live, bucketIdx));
  }
  if (live.logTail) {
    if (bucketIdx !== undefined) {
      const details = el("details", {
        class: "maint-logwrap",
        ...(panel.logOpen ? { open: true } : {}),
      });
      details.addEventListener("toggle", () => {
        if (details.isConnected) panel.onLogToggle(details.open);
      });
      details.append(
        el("summary", {},
          el("span", { class: "chev", "aria-hidden": "true" }, icon("chevronRight", 11)),
          "Output log",
        ),
        el("pre", { class: "maint-log mono" }, live.logTail),
      );
      zone.append(details);
    } else {
      zone.append(el("pre", { class: "maint-log mono" }, live.logTail));
    }
  }
  return zone;
}

export function patchMaintenanceLive(
  view: HTMLElement,
  live: DeviceMaintenanceState | null,
  panel: DeviceMaintenancePanel,
): boolean {
  const card = view.querySelector<HTMLElement>(".maint-card");
  const chip = card?.querySelector<HTMLElement>(".maint-chip");
  const zone = card?.querySelector<HTMLElement>(".maint-live-zone");
  if (!card || !chip || !zone) return false;
  if (chip.dataset.maintShape === maintenanceChipShape(live)) {
    const textNode = [...chip.childNodes].reverse().find((n) => n.nodeType === 3);
    const text = maintenanceChipText(live);
    if (textNode) textNode.textContent = text;
    else chip.append(document.createTextNode(text));
  } else {
    chip.replaceWith(buildMaintenanceChip(live));
  }
  if (zone.dataset.maintShape === maintenanceZoneShape(live, panel)) {
    if (live) patchMaintenanceZoneVolatile(zone, live);
  } else {
    zone.replaceWith(buildMaintenanceLiveZone(live, panel));
  }
  return true;
}

function buildMaintenanceCard(selected: DeviceSummary, panel: DeviceMaintenancePanel): HTMLElement {
  const live = selected.maintenance ?? null;
  const busy = maintenanceBusy(live);
  const kv = (label: string, value: Node | string): HTMLElement =>
    el("div", {}, el("dt", {}, label), el("dd", {}, value));

  const chip = buildMaintenanceChip(live);

  const online = selected.online;
  const pending = panel.pending;
  const actionsLocked = !online || busy || pending !== null;
  const formLocked = actionsLocked || panel.checking;
  let sourceVersion = panel.form.version;
  const fold = (
    section: "package" | "command" | "installation", label: string, context: Node | string, content: HTMLElement,
  ): HTMLDetailsElement => {
    const details = el("details", {
      class: `maint-fold maint-${section}`, "data-maint-section": section,
      ...(panel.openSections?.[section] ? { open: true } : {}),
    },
      el("summary", {},
        el("span", { class: "maint-fold-chevron", "aria-hidden": "true" }, icon("chevronRight", 12)),
        el("span", { class: "maint-fold-label" }, label),
        el("span", { class: "maint-fold-context" }, context),
      ), content,
    );
    details.addEventListener("toggle", () => {
      if (details.isConnected) panel.onSectionToggle?.(section, details.open);
    });
    return details;
  };
  const restartBtn = el("button", {
    class: "ghost-btn maint-restart-btn maint-device-btn", type: "button",
    disabled: actionsLocked,
    "aria-busy": String(pending === "restart"),
    title: panel.restartTitle ?? "Restart the JellyBot agent service (systemd revives it)",
    onclick: () => panel.onRestart(selected),
  }, icon("refresh", 13), "Restart");
  const rebootBtn = panel.onReboot
    ? el("button", {
        class: "ghost-btn danger maint-reboot-btn maint-device-btn", type: "button",
        disabled: actionsLocked,
        "aria-busy": String(pending === "reboot"),
        title: "Reboot the device host (root helper installed with the updater)",
        onclick: () => panel.onReboot!(selected),
      }, icon("power", 13), "Reboot")
    : null;
  const refreshBtn = el("button", {
    class: "ghost-btn maint-refresh-btn", type: "button",
    disabled: !online,
    title: "Refresh install details from the device",
    onclick: () => panel.onRefreshStatus(selected),
  }, icon("history", 13), "Refresh details");

  const sourceInput = el("input", {
    class: "ws-input mono",
    type: "text",
    value: panel.form.source,
    placeholder: panel.sourcePlaceholder ?? "https://…/jellybot-agentd-<version>-linux-arm64.tar.gz",
    spellcheck: "false",
    autocomplete: "off",
    "aria-label": "Release tarball URL or device path",
    "data-maint-field": "source", disabled: formLocked,
  }) as HTMLInputElement;
  sourceInput.addEventListener("input", () => {
    sourceVersion = undefined;
    panel.onFormChange({ source: sourceInput.value, version: undefined });
    syncRelease();
  });
  const shaInput = el("input", {
    class: "ws-input mono",
    type: "text",
    value: panel.form.sha256,
    placeholder: "sha256 (64 hex — required for URLs)",
    spellcheck: "false",
    autocomplete: "off",
    "aria-label": "Release sha256",
    "data-maint-field": "sha256", disabled: formLocked,
  }) as HTMLInputElement;
  shaInput.addEventListener("input", () => {
    panel.onFormChange({ sha256: shaInput.value });
    syncRelease();
  });
  const manifestInput = el("input", {
    class: "ws-input mono",
    type: "text",
    value: panel.form.manifestUrl,
    placeholder: panel.status?.defaultUpdateServerUrl ?? DEFAULT_MANIFEST_URL,
    spellcheck: "false",
    autocomplete: "off",
    "aria-label": "Downloads manifest URL",
    title: "Leave blank to reset to the default update server",
    "data-maint-field": "manifestUrl", disabled: formLocked,
  }) as HTMLInputElement;
  manifestInput.addEventListener("input", () => panel.onFormChange({ manifestUrl: manifestInput.value }));
  manifestInput.addEventListener("blur", () => {
    const normalized = tryNormalizeManifestUrl(manifestInput.value);
    if (normalized && normalized !== manifestInput.value) {
      manifestInput.value = normalized;
      panel.onFormChange({ manifestUrl: normalized });
    }
  });
  manifestInput.addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter") return;
    ev.preventDefault();
    if (panel.onSaveManifestToDevice) panel.onSaveManifestToDevice(selected);
    else panel.onCheckUpdate(selected);
  });
  const saveManifestBtn = panel.onSaveManifestToDevice
    ? el("button", {
        class: "ghost-btn maint-save-manifest-btn",
        type: "button",
        disabled: formLocked || panel.savingManifest,
        "aria-busy": String(Boolean(panel.savingManifest)),
        title: "Normalize and save this update server URL to the device (leave blank to reset to default)",
        onclick: () => panel.onSaveManifestToDevice!(selected),
      }, panel.savingManifest ? "Saving…" : "Save to device")
    : null;
  const manifestRow = saveManifestBtn
    ? el("div", { class: "maint-manifest-row" }, manifestInput, saveManifestBtn)
    : manifestInput;
  const deviceManifestNote = panel.deviceManifestUrl
    ? el("div", { class: "maint-device-manifest cell-sub mono", title: panel.deviceManifestUrl },
        `Device: ${panel.deviceManifestUrl}`)
    : null;

  const forceBox = el("input", {
    class: "maint-check",
    type: "checkbox",
    ...(panel.form.force ? { checked: "" } : {}),
    "aria-label": "Force reinstall of the same version",
    "data-maint-field": "force", disabled: formLocked,
  }) as HTMLInputElement;
  forceBox.addEventListener("change", () => {
    panel.onFormChange({ force: forceBox.checked });
    syncRelease();
  });

  const checkBtn = el("button", {
    class: "ghost-btn maint-check-btn", type: "button",
    disabled: formLocked,
    title: `Read the ${panel.form.channel ?? "device"} entry of the manifest from the device and fill URL + sha256`,
    onclick: () => panel.onCheckUpdate(selected),
  },
    ...(panel.checking ? [el("span", { class: "spinner maint-spinner", "aria-hidden": "true" })] : []),
    "Fetch latest");
  const updateBtn = el("button", {
    class: "btn primary maint-update-btn action-primary", type: "button",
    disabled: actionsLocked,
    "aria-busy": String(pending === "update" || busy),
    title: "Install the selected release on the device",
    onclick: () => panel.onUpdate(selected),
  }, icon("download", 13), "Update");

  const versionSummary = el("div", { class: "maint-version-summary" });
  const packageSummary = el("span", { class: "mono" });
  const reinstallHint = el("div", { class: "maint-reinstall-hint cell-sub" });
  function syncRelease(): void {
    const draftSource = sourceInput.value.trim();
    const source = busy && live?.source && live.source !== "reboot" ? live.source : draftSource;
    const filenameOf = (value: string): string => value.split(/[?#]/)[0]!.split("/").pop() ?? value;
    const filename = filenameOf(source);
    const version = (source === draftSource ? sourceVersion : undefined)
      || releaseVersionFromFile(filename);
    const sameVersion = !!version && version.replace(/^v/, "") === selected.version.replace(/^v/, "");
    const validSource = !!source && (!/^https?:\/\//i.test(source) || /^[a-f\d]{64}$/i.test(shaInput.value.trim()));
    const versions = el("div", { class: "maint-version-line" });
    if (version && !sameVersion) {
      versions.append(el("span", { class: "maint-current-version" }, selected.version),
        el("span", { class: "maint-version-arrow", "aria-hidden": "true" }, "→"), el("span", {}, version));
    } else {
      versions.append(el("span", {}, selected.version));
    }
    versionSummary.replaceChildren(el("div", { class: "maint-update-caption" }, "Software update"), versions,
      el("div", { class: "maint-version-meta cell-sub" },
        source ? `${selected.platform} · ${busy && live?.source !== "reboot" ? "Updating release" : "Selected release"}${version ? "" : `: ${filename}`}` : `Current version · ${selected.platform}`));
    packageSummary.textContent = filenameOf(draftSource) || "No release selected";
    packageSummary.title = draftSource;
    reinstallHint.textContent = "This version is already installed. Enable Force reinstall in the package settings to install it again.";
    reinstallHint.hidden = !sameVersion || forceBox.checked || busy;
    updateBtn.disabled = formLocked || !validSource || (sameVersion && !forceBox.checked);
    const label = busy && live?.source !== "reboot"
      ? live?.step === "download" ? "Downloading…" : live?.phase === "queued" ? "Queued…" : "Updating…"
      : sameVersion ? "Reinstall" : "Update";
    updateBtn.replaceChildren(el("span", { class: "maint-button-icon", "aria-hidden": "true" }, icon("download", 13)), document.createTextNode(label));
  }
  syncRelease();

  const updateSection = el("div", { class: "maint-update-section" },
    el("div", { class: "maint-update-top" }, versionSummary,
      el("div", { class: "maint-update-actions" }, checkBtn, updateBtn)),
    reinstallHint,
  );
  const check = panel.releaseCheck;
  if (panel.checking || check?.error || check?.version) {
    const note = panel.checking ? "Checking latest release…"
      : check?.error ? `Could not check latest: ${check.error}`
      : `Latest release: ${check!.version}${check?.checkedAt ? ` · checked ${new Date(check.checkedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}${check?.keptSelection ? " · Your selected package was kept." : ""}`;
    updateSection.append(el("div", {
      class: "maint-check-note cell-sub", role: "status", "aria-live": "polite",
    }, note));
  }
  if (!online) {
    updateSection.append(el("div", { class: "maint-notice" }, icon("warn", 14),
      "Device offline — maintenance needs the device connected."));
  }
  updateSection.append(buildMaintenanceLiveZone(live, panel));
  const body = el("div", { class: "card-body maint-body" }, updateSection,
    fold("package", "Package & update source", packageSummary, el("div", { class: "maint-fold-body maint-form" },
      el("label", { class: "maint-field" },
        el("span", { class: "maint-label" }, "Release URL / device path"),
        sourceInput,
      ),
      el("label", { class: "maint-field" },
        el("span", { class: "maint-label" }, "SHA-256"),
        shaInput,
      ),
      el("label", { class: "maint-field" },
        el("span", { class: "maint-label" }, "Downloads manifest"),
        manifestRow,
        ...(deviceManifestNote ? [deviceManifestNote] : []),
      ),
      el("label", { class: "maint-force" }, forceBox, "Force reinstall of the same version"),
      el("div", { class: "cell-sub" }, "URL sources require a SHA-256 checksum. Fetch latest fills it from the release manifest."),
    )),
    el("section", { class: "maint-device-controls maint-actions" },
      el("div", { class: "maint-section-caption" }, "Device controls"),
      el("div", { class: "maint-service-row" },
        el("div", { class: "maint-service-copy" }, el("div", {}, panel.restartHint ?? "Restart agent service"),
          el("div", { class: "cell-sub" }, "Restart JellyBot. The service reconnects automatically.")), restartBtn),
      ...(rebootBtn
        ? [
            el("div", { class: "maint-service-row" },
              el("div", { class: "maint-service-copy" }, el("div", {}, "Reboot device"),
                el("div", { class: "cell-sub" }, "Restart the host. The device will be offline briefly.")), rebootBtn),
          ]
        : []),
    ),
  );

  if (panel.exec) {
    const exec = panel.exec;
    const runBtn = el("button", {
      class: "ghost-btn maint-exec-run action-primary", type: "button",
      disabled: !online || exec.running || exec.command.trim() === "",
      "aria-busy": String(exec.running),
      title: "Run the command on the device (⌘/Ctrl+Enter)",
      onclick: () => exec.onRun(selected),
    },
      ...(exec.running ? [el("span", { class: "spinner maint-spinner", "aria-hidden": "true" })] : []),
      icon("terminal", 13), "Run");
    const cmdInput = el("textarea", {
      class: "ws-input mono maint-exec-input",
      rows: "2",
      placeholder: "shell command — runs as the agent service user (sandboxed, no sudo)",
      spellcheck: "false",
      "aria-label": "Command to run on the device",
      "data-maint-field": "command",
    }) as HTMLTextAreaElement;
    cmdInput.value = exec.command;
    cmdInput.addEventListener("input", () => {
      exec.onCommandChange(cmdInput.value);
      runBtn.disabled = !online || exec.running || cmdInput.value.trim() === "";
    });
    cmdInput.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter" && !runBtn.disabled) {
        ev.preventDefault();
        exec.onRun(selected);
      }
    });
    const execSection = el("div", { class: "maint-fold-body maint-exec" },
      el("span", { class: "maint-label" }, "Command"),
      cmdInput,
      el("div", { class: "maint-form-actions" },
        el("span", { class: "cell-sub maint-exec-hint" }, "30s timeout · 256KB output cap · one at a time"),
        runBtn,
      ),
    );
    const last = exec.last;
    if (last) {
      const head = `$ ${last.command}\nexit ${last.exitCode === null ? "—" : String(last.exitCode)} · ${last.durationMs}ms${last.timedOut ? " · TIMED OUT" : ""}${last.truncated ? " · TRUNCATED" : ""} · ${relTime(last.ts)}`;
      const text = [
        head,
        last.stdout ? `\n${last.stdout.replace(/\n+$/, "")}` : "",
        last.stderr ? `\n— stderr —\n${last.stderr.replace(/\n+$/, "")}` : "",
      ].join("");
      execSection.append(el("pre", { class: "maint-log mono maint-exec-out" }, text));
    }
    body.append(fold("command", "Run command", "Remote shell", execSection));
  }

  const installation = el("div", { class: "maint-fold-body" });
  if (panel.status) {
    const currentName = panel.status.current?.split("/").pop() ?? panel.status.current ?? "—";
    const prevName = panel.status.previous?.split("/").pop() ?? panel.status.previous ?? "—";
    installation.append(el("dl", { class: "kv maint-kv" },
      kv("Supervised", panel.status.supervised ? "systemd" : "no (manual run)"),
      kv("Current", currentName), kv("Previous", prevName),
      kv("Releases", (panel.status.releases ?? []).join(" · ") || "—"),
    ));
  } else {
    installation.append(el("div", { class: "cell-sub maint-install-hint" }, "Refresh to read the installation details from the device."));
  }
  installation.append(refreshBtn);
  body.append(fold("installation", "Installation details",
    panel.status ? `${panel.status.supervised ? "systemd" : "manual run"} · ${selected.version}` : "Not refreshed", installation));

  return el("div", { class: "card maint-card", "data-device-id": selected.deviceId },
    el("div", { class: "card-head" },
      el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("maintenance")),
      el("div", {},
        el("div", { class: "t" }, "Maintenance"),
        el("div", { class: "d" }, "Software update & device controls"),
      ),
      chip,
    ),
    body,
  );
}

export function deviceCocoReady(d: DeviceSummary): boolean {
  return d.online && (d.caps ?? []).includes("coco");
}

export type CocoEntryBlocked = "offline" | "unsupported" | "none" | null;

export interface CocoEntryState {
  visible: boolean;
  direct: string | null;
  devices: DeviceSummary[];
  busy: boolean;
  blocked: CocoEntryBlocked;
}

export function cocoEntryState(
  devices: DeviceSummary[],
  selectedId: string | null,
): CocoEntryState {
  const ready = devices.filter(deviceCocoReady);
  if (!ready.length) {
    return { visible: false, direct: null, devices: [], busy: false, blocked: null };
  }
  const selected = selectedId ? devices.find((d) => d.deviceId === selectedId) ?? null : null;
  const direct = selected && deviceCocoReady(selected) ? selected.deviceId : null;
  const blocked: CocoEntryBlocked = direct
    ? null
    : !selected
      ? "none"
      : (selected.caps ?? []).includes("coco")
        ? "offline"
        : "unsupported";
  return {
    visible: true,
    direct,
    devices: ready,
    busy: ready.some((d) => (d.runningSessions ?? 0) > 0),
    blocked,
  };
}

export function renderDevicesViewBody(opts: {
  devices: DeviceSummary[];
  prompts: PromptLogEntry[];
  selectedId: string | null;
  onSelect: (d: DeviceSummary) => void;
  onBlock: (d: DeviceSummary, blocked: boolean) => void;
  onRemove: (d: DeviceSummary) => void;
  onOpenCoco?: (d: DeviceSummary) => void;
  onOpenPicker?: () => void;
  maintenance?: DeviceMaintenancePanel;
  providerManagementCard?: HTMLElement;
  decisionManagementCard?: HTMLElement;
  imageGenManagementCard?: HTMLElement;
  mcpManagementCard?: HTMLElement;
  s3ManagementCard?: HTMLElement;
  skillManagementCard?: HTMLElement;
}): HTMLElement {
  const selected = opts.devices.find((d) => d.deviceId === opts.selectedId) ?? null;
  const body = el("div", { class: "devices-body" });

  const picked = selected ?? opts.devices[0] ?? null;
  body.append(el("button", {
    class: "dev-picker", type: "button",
    "aria-haspopup": "listbox", "aria-expanded": "false",
    title: "Device", "aria-label": "Pick device",
    onclick: (event) => {
      event.stopPropagation();
      opts.onOpenPicker?.();
    },
  },
    el("span", { class: `dev-dot${picked?.online ? " online" : ""}` }),
    el("span", { class: "m-select-value" }, picked?.name ?? "No devices"),
    el("span", { class: "m-select-chevron" }, icon("chevronDown", 13)),
  ));

  const listScroll = el("div", { class: "card-scroll" });
  for (const d of opts.devices) {
    const busy = d.online && (d.runningSessions ?? 0) > 0;
    listScroll.append(el("button", {
      class: `dev-row${d.deviceId === opts.selectedId ? " selected" : ""}`,
      type: "button",
      "aria-pressed": d.deviceId === opts.selectedId ? "true" : "false",
      onclick: () => opts.onSelect(d),
    },
      el("span", { class: `dev-dot${d.online ? " online" : ""}${busy ? " busy" : ""}` }),
      el("span", { class: "dev-row-main" },
        el("span", { class: "dev-row-name" }, d.name),
        el("span", { class: "dev-row-sub" }, `${d.platform} · ${d.version} · ${d.keyName ?? "—"}`),
      ),
      el("span", { class: "dev-row-state" }, d.blocked ? "blocked" : d.online ? "online" : "offline"),
    ));
  }
  if (!opts.devices.length) {
    listScroll.append(el("div", { class: "empty-cell", style: "padding:18px 16px" }, "No devices registered yet."));
  }
  const onlineCount = opts.devices.filter((d) => d.online).length;
  body.append(el("div", { class: "devices-list" },
    el("div", { class: "side-label devices-list-label" },
      "Devices",
      el("span", { class: "devices-list-count" },
        `${opts.devices.length} registered · ${onlineCount} online`),
    ),
    el("div", { class: "devices-list-scroll" }, listScroll),
  ));

  const detail = el("div", { class: "dev-detail" });
  if (!selected) {
    detail.append(el("div", { class: "card" },
      el("div", { class: "card-body" },
        el("div", { class: "empty-cell", style: "padding:22px 4px;text-align:center" },
          opts.devices.length ? "Select a device to inspect." : "No devices registered yet."),
      ),
    ));
  } else {
    const devicePrompts = opts.prompts.filter((p) => p.deviceId === selected.deviceId);
    const byAction = new Map<string, number>();
    for (const p of devicePrompts) byAction.set(p.action, (byAction.get(p.action) ?? 0) + 1);
    const busy = selected.online && (selected.runningSessions ?? 0) > 0;
    const kv = (label: string, value: Node | string): HTMLElement =>
      el("div", {}, el("dt", {}, label), el("dd", {}, value));

    detail.append(el("div", { class: "card" },
      el("div", { class: "card-head" },
        el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("devices")),
        el("div", {},
          el("div", { class: "t" }, selected.name),
          el("div", { class: "d" }, `${selected.platform} · ${selected.version} · ${selected.keyName ?? "—"}`),
        ),
        el("div", { class: "card-actions" },
          opts.onOpenCoco && deviceCocoReady(selected)
            ? el("button", {
                class: "ghost-btn coco-entry-btn",
                type: "button",
                title: "Open CoCo",
                "aria-label": `Open CoCo on ${selected.name}`,
                onclick: () => opts.onOpenCoco?.(selected),
              }, cocoEntryIcon(14), el("span", { class: "btn-label" }, "CoCo"))
            : null,
          el("button", { class: selected.blocked ? "ghost-btn action-primary" : "ghost-btn", onclick: () => opts.onBlock(selected, !selected.blocked) },
            selected.blocked ? "Unblock" : "Block"),
          el("button", { class: "ghost-btn danger action-danger", onclick: () => opts.onRemove(selected) }, "Remove"),
        ),
      ),
      el("div", { class: "card-body" },
        el("dl", { class: "kv" },
          kv("Device ID", el("span", { class: "mono" }, selected.deviceId)),
          kv("Status",
            `${selected.online ? "online" : "offline"}${busy ? ` · ${selected.runningSessions} session${selected.runningSessions === 1 ? "" : "s"} running` : ""}${selected.blocked ? " · blocked" : ""}`),
          kv("Key", selected.keyName ?? "—"),
          kv("First seen", new Date(selected.firstSeen).toLocaleString()),
          kv("Last seen", `${new Date(selected.lastSeen).toLocaleString()} · ${relTime(selected.lastSeen)}`),
          kv("IP", el("span", { class: "mono" }, selected.ip ?? "—")),
          kv("User-Agent", el("span", { class: "mono" }, selected.ua ?? "—")),
        ),
      ),
    ));

    if (opts.providerManagementCard) {
      detail.append(opts.providerManagementCard);
    }

    if (opts.decisionManagementCard) {
      detail.append(opts.decisionManagementCard);
    }

    if (opts.imageGenManagementCard) {
      detail.append(opts.imageGenManagementCard);
    }

    if (opts.mcpManagementCard) {
      detail.append(opts.mcpManagementCard);
    }

    if (opts.s3ManagementCard) {
      detail.append(opts.s3ManagementCard);
    }

    if (opts.skillManagementCard) {
      detail.append(opts.skillManagementCard);
    }

    if (opts.maintenance) {
      detail.append(buildMaintenanceCard(selected, opts.maintenance));
    }

    const ipHist = selected.ipHistory ?? [];
    const ipScroll = el("div", { class: "card-scroll is-capped" });
    if (!ipHist.length) {
      ipScroll.append(el("div", { class: "empty-cell", style: "padding:14px 16px" },
        "No connections recorded yet — the device has not checked in since the relay upgrade."));
    } else {
      for (const h of ipHist) {
        ipScroll.append(el("div", { class: "ip-hist-row" },
          el("span", { class: "ip" }, h.ip),
          el("span", { class: "when" }, new Date(h.ts).toLocaleString()),
        ));
      }
    }
    detail.append(el("div", { class: "card" },
      el("div", { class: "card-head" },
        el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("ip")),
        el("div", {},
          el("div", { class: "t" }, "IP History"),
          el("div", { class: "d" }, `${ipHist.length} connection${ipHist.length === 1 ? "" : "s"} recorded, newest first`),
        ),
      ),
      el("div", { class: "card-body flush" }, ipScroll),
    ));

    const opsBody = el("div", { class: "card-body" });
    if (!devicePrompts.length) {
      opsBody.append(el("div", { class: "cell-sub" }, "No remote operations recorded for this device."));
    } else {
      const summary = el("div", { class: "ops-summary" },
        el("span", { class: "ops-count" }, `${devicePrompts.length} ops`),
        el("span", { class: "cell-sub" }, ` · `),
        el("span", { class: "cell-sub" },
          [...byAction.entries()].sort((a, b) => b[1] - a[1]).map(([act, n]) => `${act} × ${n}`).join(" · "),
        ),
      );
      opsBody.append(summary);
      for (const p of devicePrompts.slice(0, 5)) {
        opsBody.append(el("div", { class: "ops-line" },
          el("span", { class: "op-main" },
            el("span", { class: "op-act" }, `${p.action} · ${relTime(p.ts)} · `),
            el("span", {}, p.text.length > 120 ? `${p.text.slice(0, 120)}…` : p.text),
          ),
        ));
      }
      if (devicePrompts.length > 5) {
        opsBody.append(el("div", { class: "cell-sub", style: "margin-top:8px" },
          `${devicePrompts.length - 5} older entries are in the Remote Prompts card under Manage.`));
      }
    }
    detail.append(el("div", { class: "card" },
      el("div", { class: "card-head" },
        el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("operations")),
        el("div", {},
          el("div", { class: "t" }, "Remote Operation Stats"),
          el("div", { class: "d" }, `from the latest ${opts.prompts.length} remote prompts`),
        ),
      ),
      opsBody,
    ));
  }
  body.append(detail);
  return body;
}
