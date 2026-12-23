import "./backgroundTasksPanel.css";
import {
  sortBackgroundTasksForDisplay,
  type BackgroundTaskLogReadResult,
  type BackgroundTaskSummary,
} from "../../../src/shared/backgroundTasks.js";
import { el } from "./render.js";
import { icon } from "./icons.js";
import { reconcileKeyedChildren } from "./reconcileKeyedChildren.js";

type BgAction =
  | "listBackgroundTasks"
  | "getBackgroundTaskLog"
  | "stopBackgroundTask"
  | "sendBackgroundTaskInput";

const POLL_INTERVAL_MS = 2_000;

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${String(rem).padStart(2, "0")}s`;
}

function formatElapsed(task: BackgroundTaskSummary): string {
  const end =
    task.status === "running" ? Date.now() : (task.endedAt ?? task.startedAt);
  return formatDuration(Math.max(0, end - task.startedAt));
}

function shortHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
}

function makeStatusNode(task: BackgroundTaskSummary): HTMLElement {
  const wrap = el("span", {
    class: `bg-panel-status is-${task.status}`,
    "aria-hidden": "true",
  });
  if (task.status === "running") {
    wrap.append(el("span", { class: "bg-panel-dot is-pulse" }));
  } else if (task.status === "done") {
    wrap.innerHTML = icon("check", 11);
  } else if (task.status === "failed") {
    wrap.innerHTML = icon("x", 11);
  } else {
    wrap.innerHTML = icon("stop", 9);
  }
  return wrap;
}

export interface BackgroundTasksPanel {
  root: HTMLElement;
  open: (sessionId: string, focusTaskId?: string) => void;
  close: () => void;
  applyTaskUpdate: (
    sessionId: string,
    task: BackgroundTaskSummary,
    removed?: boolean,
  ) => void;
}

export function createBackgroundTasksPanel(deps: {
  deviceRequest: <T>(
    action: BgAction,
    payload: Record<string, unknown>,
  ) => Promise<T>;
  canControl: () => boolean;
}): BackgroundTasksPanel {
  let isOpen = false;
  let sessionId = "";
  let tasks: BackgroundTaskSummary[] = [];
  let selectedId = "";
  let logOffsetBytes = 0;
  let logText = "";
  let pollTimer: number | null = null;
  let refreshSeq = 0;
  let logSeq = 0;
  let stoppingId = "";

  const countEl = el("span", { class: "bg-panel-count" });
  const refreshBtn = el(
    "button",
    {
      class: "files-panel-iconbtn",
      type: "button",
      title: "Refresh",
      "aria-label": "Refresh background tasks",
      onclick: () => void refresh(),
    },
    icon("refresh", 15),
  ) as HTMLButtonElement;
  const closeBtn = el(
    "button",
    {
      class: "files-panel-iconbtn",
      type: "button",
      title: "Close",
      "aria-label": "Close background tasks",
      onclick: () => close(),
    },
    icon("x", 15),
  ) as HTMLButtonElement;

  const listEl = el("div", {
    class: "bg-panel-list",
    role: "listbox",
    "aria-label": "Background tasks",
  });

  const backBtn = el(
    "button",
    {
      class: "bg-panel-back",
      type: "button",
      title: "Back",
      "aria-label": "Back to task list",
      onclick: () => card.classList.remove("is-detail"),
    },
    icon("back", 16),
  ) as HTMLButtonElement;
  const detailTitleEl = el("span", { class: "bg-panel-detail-title" }, "Background");
  const urlTagEl = el("span", { class: "bg-panel-url-tag", hidden: true });
  const stopBtn = el(
    "button",
    {
      class: "bg-panel-action-btn is-stop",
      type: "button",
      hidden: true,
      onclick: () => void handleStop(),
    },
    icon("circleStop", 13),
    "Stop",
  ) as HTMLButtonElement;

  const logEl = el("div", { class: "bg-panel-log", role: "log" });
  const stdinInput = el("input", {
    class: "bg-panel-stdin-input",
    type: "text",
    placeholder: "Send input, press Enter…",
    "aria-label": "Send input to background task",
  }) as HTMLInputElement;
  stdinInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const value = stdinInput.value;
    stdinInput.value = "";
    void handleSendInput(value);
  });
  const sigintBtn = el(
    "button",
    {
      class: "bg-panel-sigint",
      type: "button",
      title: "Send SIGINT (^C)",
      "aria-label": "Send SIGINT (^C)",
      onclick: () => void handleSendInput("", "SIGINT"),
    },
    "^C",
  ) as HTMLButtonElement;
  const stdinBar = el(
    "div",
    { class: "bg-panel-stdin", hidden: true },
    el("span", { class: "bg-panel-stdin-chevron", "aria-hidden": "true" }, ">"),
    stdinInput,
    sigintBtn,
  );

  const footerMetaEl = el("span");
  const copyBtn = el(
    "button",
    {
      class: "files-panel-iconbtn",
      type: "button",
      title: "Copy logs",
      "aria-label": "Copy logs",
      onclick: () => {
        void navigator.clipboard?.writeText(logText).catch(() => {});
      },
    },
    icon("copy", 13),
  ) as HTMLButtonElement;
  const footerBar = el(
    "div",
    { class: "bg-panel-footer", hidden: true },
    footerMetaEl,
    copyBtn,
  );

  const titleIcon = el("span", { class: "bg-panel-title-icon", "aria-hidden": "true" });
  titleIcon.innerHTML = icon("squareTerminal", 17);

  const card = el(
    "div",
    {
      class: "bg-panel-card",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Background tasks",
    },
    el(
      "div",
      { class: "bg-panel-head" },
      titleIcon,
      el("span", { class: "bg-panel-title-text" }, "Background"),
      countEl,
      el("span", { class: "spacer" }),
      el(
        "div",
        { class: "files-panel-head-actions", role: "group", "aria-label": "Background task actions" },
        refreshBtn,
        closeBtn,
      ),
    ),
    el(
      "div",
      { class: "bg-panel-body" },
      el("section", { class: "bg-panel-section bg-panel-section-list" }, listEl),
      el(
        "section",
        { class: "bg-panel-section bg-panel-section-detail" },
        el(
          "div",
          { class: "bg-panel-detail-head" },
          backBtn,
          detailTitleEl,
          el("div", { class: "bg-panel-detail-actions" }, urlTagEl, stopBtn),
        ),
        el("div", { class: "bg-panel-surface" }, logEl, stdinBar, footerBar),
      ),
    ),
  );

  const root = el(
    "div",
    { class: "bg-panel", hidden: true },
    el("div", { class: "bg-panel-backdrop", onclick: () => close() }),
    card,
  );

  const onKeydown = (e: KeyboardEvent): void => {
    if (e.key === "Escape") close();
  };

  function stopPolling(): void {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function syncPolling(): void {
    const selected = tasks.find((t) => t.id === selectedId);
    const shouldPoll = isOpen && selected?.status === "running";
    if (shouldPoll && pollTimer === null) {
      pollTimer = window.setInterval(() => {
        void pollLogTail();
      }, POLL_INTERVAL_MS);
    } else if (!shouldPoll && pollTimer !== null) {
      stopPolling();
    }
  }

  function renderHeaderCount(): void {
    const running = tasks.filter((t) => t.status === "running").length;
    countEl.textContent =
      running > 0
        ? `${running} running`
        : tasks.length > 0
          ? String(tasks.length)
          : "";
  }

  function renderList(): void {
    renderHeaderCount();
    reconcileKeyedChildren(listEl, tasks, {
      key: (item) => item.id,
      signature: (item) =>
        `${item.label}|${item.status}|${item.exitCode}|${item.id === selectedId ? "1" : "0"}`,
      create: (item) => {
        const row = el("button", {
          class: "bg-panel-row",
          type: "button",
          role: "option",
        }) as HTMLButtonElement;
        row.dataset.taskId = item.id;
        row.addEventListener("click", () => {
          const targetId = row.dataset.taskId ?? "";
          if (!targetId) return;
          selectTask(targetId, true);
        });
        patchRow(row, item);
        return row;
      },
      update: (row, item) => {
        row.dataset.taskId = item.id;
        patchRow(row, item);
      },
      empty: {
        key: "empty",
        create: () => el("div", { class: "bg-panel-empty" }, "No background tasks yet."),
      },
    });
  }

  function patchRow(row: HTMLElement, item: BackgroundTaskSummary): void {
    const active = item.id === selectedId;
    row.classList.toggle("is-active", active);
    row.setAttribute("aria-selected", active ? "true" : "false");
    const meta =
      item.status === "failed" && item.exitCode !== null
        ? `exit ${item.exitCode}`
        : item.status === "stopped"
          ? "stopped"
          : item.status === "interrupted"
            ? "interrupted"
            : formatElapsed(item);
    row.replaceChildren(
      makeStatusNode(item),
      el(
        "span",
        { class: "bg-panel-row-main" },
        el("span", { class: "bg-panel-row-name" }, item.label),
        el("span", { class: "bg-panel-row-cmd" }, `$ ${item.command}`),
      ),
      el("span", { class: "bg-panel-row-meta" }, meta),
    );
  }

  function renderDetailChrome(): void {
    const task = tasks.find((t) => t.id === selectedId) ?? null;
    if (!task) {
      detailTitleEl.textContent = "Background";
      urlTagEl.hidden = true;
      stopBtn.hidden = true;
      stdinBar.hidden = true;
      footerBar.hidden = true;
      logEl.replaceChildren(
        el("div", { class: "bg-panel-empty" }, "Select a background task to inspect its logs."),
      );
      return;
    }
    detailTitleEl.textContent = task.label;
    const primaryUrl = task.detectedUrls[0] ?? "";
    urlTagEl.hidden = !primaryUrl;
    if (primaryUrl) urlTagEl.textContent = shortHost(primaryUrl);

    const running = task.status === "running";
    const editable = deps.canControl();
    stopBtn.hidden = !running || !editable;
    stopBtn.disabled = stoppingId === task.id;
    stdinBar.hidden = !running || !editable;
    footerBar.hidden = running;
    if (!running) {
      const statusText =
        task.status === "stopped"
          ? "stopped"
          : task.status === "interrupted"
            ? "interrupted"
            : task.exitCode !== null
              ? `exit ${task.exitCode}`
              : task.status;
      footerMetaEl.textContent = `${statusText} · ${formatElapsed(task)}`;
    }
  }

  function renderLogText(task: BackgroundTaskSummary): void {
    const cmdLine = el("div", { class: "bg-panel-log-cmd" }, `$ ${task.command}`);
    const pre = document.createTextNode(logText);
    logEl.replaceChildren(cmdLine, pre);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function selectTask(taskId: string, openMobileDetail = false): void {
    selectedId = taskId;
    if (openMobileDetail) card.classList.add("is-detail");
    renderList();
    renderDetailChrome();
    void loadFullLog(taskId);
    syncPolling();
  }

  async function loadFullLog(taskId: string): Promise<void> {
    const seq = ++logSeq;
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    logOffsetBytes = 0;
    logText = "";
    renderLogText(task);
    try {
      const res = await deps.deviceRequest<BackgroundTaskLogReadResult>(
        "getBackgroundTaskLog",
        { taskId },
      );
      if (!isOpen || seq !== logSeq || selectedId !== taskId) return;
      if (res && res.ok) {
        logText = res.content;
        logOffsetBytes = res.nextOffsetBytes;
        renderLogText(task);
      }
    } catch {
    }
  }

  async function pollLogTail(): Promise<void> {
    if (!isOpen || !selectedId) return;
    const taskId = selectedId;
    const task = tasks.find((t) => t.id === taskId);
    if (!task || task.status !== "running") {
      syncPolling();
      return;
    }
    try {
      const res = await deps.deviceRequest<BackgroundTaskLogReadResult>(
        "getBackgroundTaskLog",
        { taskId, offsetBytes: logOffsetBytes },
      );
      if (!isOpen || selectedId !== taskId) return;
      if (res && res.ok && res.content) {
        logText += res.content;
        logOffsetBytes = res.nextOffsetBytes;
        const nearBottom =
          logEl.scrollHeight - (logEl.scrollTop + logEl.clientHeight) <= 32;
        logEl.append(document.createTextNode(res.content));
        if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
      }
    } catch {
    }
  }

  async function refresh(): Promise<void> {
    if (!sessionId) return;
    const seq = ++refreshSeq;
    refreshBtn.classList.add("is-busy");
    try {
      const list = await deps.deviceRequest<BackgroundTaskSummary[]>(
        "listBackgroundTasks",
        { sessionId },
      );
      if (!isOpen || seq !== refreshSeq) return;
      tasks = sortBackgroundTasksForDisplay(Array.isArray(list) ? list : []);
      if (!selectedId || !tasks.some((t) => t.id === selectedId)) {
        selectedId = tasks[0]?.id ?? "";
      }
      renderList();
      renderDetailChrome();
      if (selectedId) void loadFullLog(selectedId);
      syncPolling();
    } catch {
    } finally {
      refreshBtn.classList.remove("is-busy");
    }
  }

  async function handleStop(): Promise<void> {
    if (!selectedId || stoppingId === selectedId) return;
    const targetId = selectedId;
    stoppingId = targetId;
    renderDetailChrome();
    try {
      await deps.deviceRequest("stopBackgroundTask", { taskId: targetId });
      await refresh();
    } catch {
    } finally {
      stoppingId = "";
      renderDetailChrome();
    }
  }

  async function handleSendInput(
    input: string,
    signal?: "SIGINT" | "EOF",
  ): Promise<void> {
    if (!selectedId) return;
    const targetId = selectedId;
    try {
      await deps.deviceRequest("sendBackgroundTaskInput", {
        taskId: targetId,
        input,
        ...(signal ? { signal } : { appendNewline: true }),
      });
      void pollLogTail();
    } catch {
    }
  }

  function open(nextSessionId: string, focusTaskId?: string): void {
    sessionId = nextSessionId;
    selectedId = focusTaskId ?? "";
    isOpen = true;
    root.hidden = false;
    card.classList.toggle("is-detail", Boolean(focusTaskId));
    window.addEventListener("keydown", onKeydown);
    void refresh();
  }

  function close(): void {
    if (!isOpen) return;
    isOpen = false;
    stopPolling();
    window.removeEventListener("keydown", onKeydown);
    card.classList.remove("is-detail");
    root.hidden = true;
  }

  function applyTaskUpdate(
    targetSessionId: string,
    task: BackgroundTaskSummary,
    removed = false,
  ): void {
    if (!isOpen || targetSessionId !== sessionId) return;
    const next = tasks.filter((item) => item.id !== task.id);
    if (!removed) next.push(task);
    tasks = sortBackgroundTasksForDisplay(next);
    if (!selectedId || !tasks.some((t) => t.id === selectedId)) {
      selectedId = tasks[0]?.id ?? "";
      if (selectedId) void loadFullLog(selectedId);
    }
    renderList();
    renderDetailChrome();
    syncPolling();
  }

  return { root, open, close, applyTaskUpdate };
}
