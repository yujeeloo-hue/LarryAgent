import { QUEUED_DECISION_SUMMARY } from "../../../src/coco/decisionPrompt.js";
import { isGlobalCocoWorkspace } from "../../../src/coco/teammates.js";
import type { CocoController } from "./CocoController.js";
import { parseMarkdownBlocks, renderMarkdownBlocks } from "./markdown.js";
import { el } from "./render.js";
import { workspaceIcon } from "./workspaceIcons.js";
import type {
  CocoSnapshot,
  CocoTimelineEntry,
  CocoWorkResult,
  CocoWorkStatus,
  CocoWorkSummary,
} from "./types.js";

export type CocoWorkDetailHandle = {
  readonly workId: string;
  readonly root: HTMLElement;
  update(snapshot: CocoSnapshot): void;
  close(): void;
};

export type CocoWorkDetailOptions = {
  container: HTMLElement;
  controller: CocoController;
  snapshot: CocoSnapshot;
  workId: string;
  onClose?: () => void;
};

type TimelineEvent = CocoTimelineEntry & { result?: CocoWorkResult };

const STATUS_LABELS: Record<CocoWorkStatus, string> = {
  draft: "Draft",
  queued: "Queued",
  executing: "Executing",
  recovering: "Recovering",
  verifying: "Verifying",
  waiting: "Waiting",
  to_decide: "To decide",
  completed: "Verified",
  cancelled: "Cancelled",
};

const TIMELINE_TITLES: Record<CocoWorkStatus, string> = {
  draft: "Plan saved",
  queued: "Queued",
  executing: "Execution started",
  recovering: "Recovering execution",
  verifying: "Checking acceptance",
  waiting: "Waiting",
  to_decide: "Your decision is needed",
  completed: "Verification passed",
  cancelled: "Cancelled",
};

const text = (value: string) => document.createTextNode(value);
function parseSvg(markup: string): DocumentFragment {
  const tpl = document.createElement("template");
  tpl.innerHTML = markup;
  return tpl.content;
}
const dayKey = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const clockText = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
const dateText = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "short", day: "numeric" }).format(at);
const dateTimeText = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);

function downloadMarkdown(filename: string, markdown: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  el("a", { href: url, download: filename }).click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function selectVisibleResults(raw: readonly CocoWorkResult[]): CocoWorkResult[] {
  const reports = raw.filter((result) => result.source !== "message");
  return [
    ...reports,
    ...raw.filter(
      (result) =>
        result.source === "message" &&
        !reports.some((report) => report.revision === result.revision && report.attemptId === result.attemptId),
    ),
  ].sort((a, b) => b.revision - a.revision || b.at - a.at);
}

function resolveCompletionTime(work: CocoWorkSummary, snapshot: CocoSnapshot): number {
  const completion = work.timeline
    .filter((entry) => entry.status === "completed" && (entry.revision === undefined || entry.revision === work.revision))
    .at(-1)?.at;
  if (completion !== undefined) return completion;
  const verified = (snapshot.verifications ?? [])
    .filter((check) => check.workId === work.id && check.passed && check.revision === work.revision)
    .reduce<number | undefined>((latest, check) => (latest === undefined || check.at > latest ? check.at : latest), undefined);
  return verified ?? work.updatedAt;
}

function projectNameFor(work: CocoWorkSummary, snapshot: CocoSnapshot): string | undefined {
  if (!work.workspaceId) return undefined;
  if (isGlobalCocoWorkspace(work.workspaceId)) return "Team";
  const matched = snapshot.workspaces?.find((ws) => ws.id === work.workspaceId)?.name;
  return matched ?? (snapshot.workspaces ? "Unavailable project" : undefined);
}

export function openCocoWorkDetailModal(options: CocoWorkDetailOptions): CocoWorkDetailHandle {
  let closed = false;
  let snapshot = options.snapshot;
  let currentWork: CocoWorkSummary | undefined = snapshot.work.find((item) => item.id === options.workId);
  let results: CocoWorkResult[] = [];
  let loading = false;
  let error = "";
  let unsupported = false;
  let selectedResultId: string | undefined;
  let requestSeq = 0;
  let fetchKey = "";
  let paintKey = "";
  let feedbackMessage = "";
  const timelineExpanded = new Set<string>();
  const criteriaExpanded = new Set<string>();

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const titleId = `coco-work-detail-title-${Math.random().toString(36).slice(2, 8)}`;

  const headIcon = el("span", { class: "coco-work-detail-icon", "aria-hidden": "true" });
  const headTitle = el("h2", { class: "th-dialog-title coco-work-detail-title", id: titleId });
  const headStatus = el("span", { class: "coco-work-status" });
  const closeBtn = el(
    "button",
    { class: "ghost-btn coco-icon-button coco-work-detail-close", type: "button", "aria-label": "Close" },
    workspaceIcon("X", 15, "currentColor"),
  ) as HTMLButtonElement;
  const body = el("div", { class: "coco-work-detail-body" });
  const feedbackEl = el("p", { class: "coco-result-feedback", role: "status", "aria-live": "polite" });

  const dialog = el(
    "div",
    {
      class: "th-dialog coco-work-detail-dialog",
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": titleId,
    },
    el(
      "div",
      { class: "th-dialog-head coco-work-detail-head" },
      headIcon,
      el("div", { class: "coco-work-detail-head-main" }, headTitle, headStatus),
      closeBtn,
    ),
    body,
  );
  const backdrop = el("div", { class: "coco-modal-backdrop coco-work-detail-backdrop" }, dialog);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    requestSeq += 1;
    window.removeEventListener("keydown", onKeyDown);
    backdrop.remove();
    if (previousFocus && previousFocus.isConnected) {
      try {
        previousFocus.focus({ preventScroll: true });
      } catch {
      }
    }
    options.onClose?.();
  };

  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) close();
  });
  window.addEventListener("keydown", onKeyDown);
  options.container.append(backdrop);

  const setFeedback = (message: string) => {
    feedbackMessage = message;
    feedbackEl.textContent = message;
  };

  const loadResults = (work: CocoWorkSummary, force = false) => {
    const attempts = (snapshot.attempts ?? []).filter((attempt) => attempt.workId === work.id);
    const nextFetchKey = JSON.stringify([work.id, work.revision, work.status, work.updatedAt, attempts]);
    if (!force && nextFetchKey === fetchKey) return;
    fetchKey = nextFetchKey;
    loading = true;
    error = "";
    unsupported = false;
    const seq = ++requestSeq;
    paint(true);
    void options.controller.readWorkResults(work.id).then(
      (loaded) => {
        if (closed || seq !== requestSeq) return;
        results = loaded.filter((item) => item.workId === work.id);
        loading = false;
        error = "";
        unsupported = false;
        paint(true);
      },
      (err) => {
        if (closed || seq !== requestSeq) return;
        const message = err instanceof Error ? err.message : String(err);
        loading = false;
        unsupported = /unknown action/i.test(message);
        error = unsupported ? "" : message;
        paint(true);
      },
    );
  };

  const buildOverview = (work: CocoWorkSummary): HTMLElement => {
    const timezone = snapshot.settings.timezone;
    const timestamp = work.status === "completed"
      ? resolveCompletionTime(work, snapshot)
      : (work.createdAt ?? work.updatedAt);
    const project = projectNameFor(work, snapshot);
    const metaParts = [
      project,
      `${work.status === "completed" ? "Completed " : ""}${dateTimeText(timestamp, timezone)}`,
      timezone,
    ].filter(Boolean);

    const overview = el("section", { class: "coco-work-detail-overview" },
      el("p", { class: "coco-muted coco-work-detail-meta" }, text(metaParts.join(" · "))),
    );
    if (work.assignee) {
      const ownerLine = work.assignee.reason
        ? `Assigned to ${work.assignee.memberName} · ${work.assignee.reason}`
        : `Assigned to ${work.assignee.memberName}`;
      overview.append(el("p", { class: "coco-muted coco-work-detail-assignee" }, text(ownerLine)));
    }
    if (work.objective?.trim()) {
      overview.append(el("p", { class: "coco-work-detail-objective" }, text(work.objective)));
    }
    if (work.summary?.trim()) {
      const summary = work.summary === QUEUED_DECISION_SUMMARY ? QUEUED_DECISION_SUMMARY : work.summary;
      overview.append(el("p", { class: "coco-muted coco-work-detail-summary" }, text(summary)));
    }
    return overview;
  };

  const buildReportSection = (work: CocoWorkSummary): HTMLElement => {
    const timezone = snapshot.settings.timezone;
    const visible = selectVisibleResults(results);
    const hasReports = results.some((item) => item.source !== "message");
    const section = el("section", { class: "coco-detail-section coco-work-results", "aria-label": "Run results" });
    const heading = el("header", { class: "coco-detail-section-head" },
      el("h3", {}, hasReports ? "Run report" : "Execution result"),
    );
    section.append(heading);

    if (!visible.length) {
      if (loading) {
        section.append(el("p", { class: "coco-muted" }, "Loading saved results…"));
        return section;
      }
      if (unsupported) {
        section.append(
          el("p", { class: "coco-muted" }, "Update Larry Agent on this device to load saved task reports."),
        );
        return section;
      }
      if (error) {
        section.append(
          el("p", { class: "coco-muted" }, "Saved results could not be loaded."),
          el("p", { class: "coco-work-detail-error" }, text(error)),
          el("button", {
            class: "ghost-btn coco-control",
            type: "button",
            onclick: () => loadResults(work, true),
          }, "Retry"),
        );
        return section;
      }
      const emptyMessage = work.status === "completed" || work.status === "cancelled"
        ? "No readable output was saved for this run."
        : "Saved reports and the execution result will appear here when available.";
      section.append(el("p", { class: "coco-muted" }, emptyMessage));
      return section;
    }

    const selected = visible.find((item) => item.id === selectedResultId)
      ?? visible.find((item) => item.revision === work.revision)
      ?? visible[0]!;
    selectedResultId = selected.id;

    const actions = el("div", { class: "coco-result-actions" },
      el("button", {
        class: "ghost-btn coco-control coco-result-action",
        type: "button",
        onclick: () => {
          const clipboard = navigator.clipboard;
          if (!clipboard?.writeText) {
            setFeedback("Could not copy the report. Try exporting it instead.");
            return;
          }
          void clipboard.writeText(selected.markdown).then(
            () => setFeedback("Report copied."),
            () => setFeedback("Could not copy the report. Try exporting it instead."),
          );
        },
      }, workspaceIcon("Copy", 13, "currentColor"), "Copy"),
      el("button", {
        class: "ghost-btn coco-control coco-result-action coco-result-export",
        type: "button",
        onclick: () => downloadMarkdown(`coco-result-${selected.at}.md`, selected.markdown),
      }, workspaceIcon("Download", 13, "currentColor"), "Export Markdown"),
    );
    heading.append(actions);

    if (visible.length > 1) {
      const picker = el("select", {
        class: "th-input coco-editor-select coco-result-select",
        "aria-label": "Saved output",
        onchange: (event) => {
          selectedResultId = (event.target as HTMLSelectElement).value;
          paint(true);
        },
      }) as HTMLSelectElement;
      for (const item of visible) {
        const optionLabel = `${item.title} · ${dateText(item.at, timezone)} ${clockText(item.at, timezone)} · Revision ${item.revision}`;
        const opt = el("option", { value: item.id }, text(optionLabel)) as HTMLOptionElement;
        if (item.id === selected.id) {
          opt.selected = true;
          opt.setAttribute("selected", "");
        }
        picker.append(opt);
      }
      section.append(
        el("label", { class: "coco-result-picker" },
          el("span", { class: "coco-muted" }, "Saved output"),
          picker,
        ),
      );
    }

    const sourceLabel = selected.imported
      ? "Imported from execution history"
      : selected.source === "message"
        ? "Execution reply"
        : "Saved report";
    const workAttempts = (snapshot.attempts ?? []).filter((attempt) => attempt.workId === work.id);
    const attemptIndex = selected.attemptId
      ? workAttempts.findIndex((attempt) => attempt.id === selected.attemptId)
      : -1;
    const meta = [
      sourceLabel,
      `${dateText(selected.at, timezone)} ${clockText(selected.at, timezone)}`,
      timezone,
      attemptIndex >= 0 ? `Attempt ${attemptIndex + 1}` : "",
      selected.revision !== work.revision ? `Earlier requirements · Revision ${selected.revision}` : "",
    ].filter(Boolean).join(" · ");

    const markdownBody = el("div", { class: "coco-report-markdown coco-work-result-body" });
    renderMarkdownBlocks(parseMarkdownBlocks(selected.markdown), markdownBody);
    const firstHeading = markdownBody.firstElementChild;
    if (
      selected.source !== "message" &&
      firstHeading &&
      /^H[1-3]$/i.test(firstHeading.tagName) &&
      firstHeading.textContent?.trim() === selected.title.trim()
    ) {
      firstHeading.remove();
    }

    const article = el("article", {
      class: `coco-work-result-document${selected.source === "message" ? " is-execution-reply" : ""}`,
      id: `coco-result-${selected.id}`,
    },
      el("p", { class: "coco-result-meta coco-muted" }, text(meta)),
      selected.source !== "message" ? el("h4", { class: "coco-result-title" }, text(selected.title)) : null,
      markdownBody,
    );

    if (selected.path) {
      article.append(
        el("div", { class: "coco-result-source" },
          el("span", { class: "coco-muted" }, text(selected.path)),
        ),
      );
    }
    if (error) {
      article.append(
        el("p", { class: "coco-work-detail-error" }, "Could not refresh saved results. Showing the last loaded output."),
      );
    }

    section.append(article);
    return section;
  };

  const buildTimelineSection = (work: CocoWorkSummary): HTMLElement => {
    const timezone = snapshot.settings.timezone;
    const section = el("section", { class: "coco-detail-section coco-progress-timeline", "aria-label": "Progress timeline" });
    const events: TimelineEvent[] = [
      ...work.timeline,
      ...results
        .filter((result) => result.source !== "message")
        .map((result) => ({ at: result.at, text: result.title, result, revision: result.revision })),
    ].sort((a, b) => a.at - b.at);

    const head = el("header", { class: "coco-detail-section-head" },
      el("h3", {}, "Progress timeline"),
      events.length ? el("span", { class: "coco-muted" }, `${events.length} ${events.length === 1 ? "event" : "events"}`) : null,
    );
    section.append(head);

    if (!events.length) {
      section.append(el("p", { class: "coco-muted" }, "No progress events yet."));
      return section;
    }

    let currentDay = "";
    let list: HTMLOListElement | undefined;
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      const day = dayKey(event.at, timezone);
      if (day !== currentDay) {
        currentDay = day;
        section.append(el("h4", { class: "coco-timeline-day" }, text(`${dateText(event.at, timezone)} · ${timezone}`)));
        list = el("ol", { class: "coco-progress-events" });
        section.append(list);
      }
      const eventStatus = event.status;
      const node = el("span", { class: "coco-progress-node", "aria-hidden": "true" });
      if (event.result) node.append(parseSvg(workspaceIcon("FileText", 12, "currentColor")));
      else if (eventStatus === "completed") node.append(parseSvg(workspaceIcon("Check", 12, "currentColor")));
      else if (eventStatus === "waiting") node.append(parseSvg(workspaceIcon("Pause", 12, "currentColor")));
      else if (eventStatus === "recovering") node.append(parseSvg(workspaceIcon("RotateCcw", 12, "currentColor")));
      else if (eventStatus === "to_decide") node.append(parseSvg(workspaceIcon("CircleHelp", 12, "currentColor")));
      else if (eventStatus === "cancelled") node.append(parseSvg(workspaceIcon("X", 12, "currentColor")));

      const titleLabel = event.result
        ? "Report saved"
        : eventStatus
          ? TIMELINE_TITLES[eventStatus]
          : index === 0 && work.createdAt !== undefined && event.at === work.createdAt
            ? "Plan saved"
            : "Progress update";
      const copy = el("div", { class: "coco-progress-copy" },
        el("div", { class: "coco-progress-title" }, titleLabel),
      );
      if (event.result) {
        const result = event.result;
        copy.append(
          el("button", {
            class: "coco-result-timeline-link",
            type: "button",
            onclick: () => {
              selectedResultId = result.id;
              paint(true);
              const target = [...body.querySelectorAll<HTMLElement>(".coco-work-result-document")]
                .find((node) => node.id === `coco-result-${result.id}`);
              target?.scrollIntoView?.({ block: "start" });
            },
          }, workspaceIcon("FileText", 13, "currentColor"), text(result.title)),
        );
      } else if (event.text && event.text.length > 500) {
        const key = `${work.id}:${event.at}:${index}`;
        const details = el("details", { class: "coco-progress-more", open: timelineExpanded.has(key) },
          el("summary", {}, "Read event details"),
          el("p", { class: "coco-progress-description" }, text(event.text)),
        ) as HTMLDetailsElement;
        details.addEventListener("toggle", () => {
          if (details.open) timelineExpanded.add(key);
          else timelineExpanded.delete(key);
        });
        copy.append(details);
      } else if (event.text) {
        copy.append(el("p", { class: "coco-progress-description" }, text(event.text)));
      }
      if (event.revision !== undefined && event.revision !== work.revision) {
        copy.append(el("small", { class: "coco-muted" }, `Revision ${event.revision}`));
      }

      const item = el("li", {
        class: `coco-progress-event${eventStatus ? ` is-${eventStatus}` : ""}${index === events.length - 1 ? " is-latest" : ""}`,
      },
        el("time", { class: "coco-progress-time", datetime: new Date(event.at).toISOString() }, clockText(event.at, timezone)),
        node,
        copy,
      );
      list!.append(item);
    }
    return section;
  };

  const buildAcceptanceSection = (work: CocoWorkSummary): HTMLElement | null => {
    const acceptance = work.acceptance ?? [];
    const verification = [...(snapshot.verifications ?? [])]
      .reverse()
      .find((entry) => entry.workId === work.id && entry.revision === work.revision);
    if (!acceptance.length && !verification) return null;

    const statusLabel = verification
      ? verification.passed ? "Verified" : "Needs review"
      : "Pending verification";
    const statusClass = `coco-acceptance-status${verification ? (verification.passed ? " is-passed" : " is-failed") : ""}`;
    const details = el("details", {
      class: "coco-detail-section coco-result-acceptance",
      open: criteriaExpanded.has(work.id) || Boolean(verification && !verification.passed),
    },
      el("summary", {},
        el("span", {}, "Acceptance criteria"),
        el("span", { class: statusClass }, statusLabel),
      ),
    ) as HTMLDetailsElement;
    details.addEventListener("toggle", () => {
      if (details.open) criteriaExpanded.add(work.id);
      else criteriaExpanded.delete(work.id);
    });

    if (acceptance.length) {
      const list = el("ul", { class: "coco-result-criteria" });
      for (const criterion of acceptance) {
        const check = verification?.checks?.find((item) => item.criterionId === criterion.id);
        list.append(
          el("li", {},
            el("span", {}, text(criterion.description)),
            check
              ? el(
                  "small",
                  { class: check.passed ? "coco-criterion-passed" : "coco-work-detail-error" },
                  text(`${check.passed ? "Passed" : "Needs review"} · ${check.evidence}`),
                )
              : null,
          ),
        );
      }
      details.append(list);
    } else {
      details.append(el("p", { class: "coco-muted" }, "No acceptance criteria were saved."));
    }
    if (verification?.summary) {
      details.append(el("p", { class: "coco-muted coco-acceptance-summary" }, text(verification.summary)));
    }
    return details;
  };

  const paint = (force = false) => {
    if (closed) return;
    const work = currentWork;
    if (!work) {
      headIcon.replaceChildren(parseSvg(workspaceIcon("FileText", 16, "var(--fg-muted)")));
      headTitle.textContent = "Task report";
      headStatus.hidden = true;
      body.replaceChildren(el("p", { class: "coco-muted" }, "This task is no longer available."));
      return;
    }

    const workVerifications = (snapshot.verifications ?? []).filter((entry) => entry.workId === work.id);
    const workAttempts = (snapshot.attempts ?? []).filter((entry) => entry.workId === work.id);
    const nextKey = JSON.stringify([
      work,
      snapshot.settings.timezone,
      snapshot.workspaces ?? null,
      workVerifications,
      workAttempts,
      results,
      loading,
      error,
      unsupported,
      selectedResultId ?? null,
    ]);
    if (!force && nextKey === paintKey) return;
    paintKey = nextKey;

    headIcon.replaceChildren(
      parseSvg(
        work.status === "completed"
          ? workspaceIcon("CircleCheck", 16, "var(--ok)")
          : workspaceIcon("FileText", 16, "var(--accent)"),
      ),
    );
    headTitle.textContent = work.title;
    headStatus.hidden = false;
    headStatus.dataset.status = work.status;
    headStatus.textContent = STATUS_LABELS[work.status] ?? work.status;

    feedbackEl.textContent = feedbackMessage;
    const sections: Array<HTMLElement | null> = [
      buildOverview(work),
      buildReportSection(work),
      buildTimelineSection(work),
      buildAcceptanceSection(work),
      feedbackEl,
    ];
    body.replaceChildren(...sections.filter((node): node is HTMLElement => node !== null));
  };

  const update = (nextSnapshot: CocoSnapshot) => {
    if (closed) return;
    snapshot = nextSnapshot;
    const found = nextSnapshot.work.find((item) => item.id === options.workId);
    if (found) {
      currentWork = found;
      loadResults(found);
      paint();
    } else if (!currentWork) {
      paint();
    }
  };

  if (currentWork) {
    loadResults(currentWork);
  }
  paint(true);

  return {
    workId: options.workId,
    root: backdrop,
    update,
    close,
  };
}
