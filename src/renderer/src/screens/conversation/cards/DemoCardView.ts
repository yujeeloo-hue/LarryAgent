import { appendDemoParamsPopover, createDemoSelectControl } from "../../../../../shared/demoParamsPopover.js";
import { DEMO_ANNOTATE_MSG } from "../../../../../shared/demoAnnotateProtocol.js";
import {
  isSliderNumberSpec,
  parseDemoParams,
  sliderDecimals,
  type DemoParamSpec,
} from "../../../../../session/demoParams.js";
import type {
  DemoAnnotationNormRect,
  DemoAnnotationRect,
  DemoAnnotationStyles,
} from "../../../../../session/demoAnnotations.js";
import { localFileMediaUrl } from "../../../ui/localFileUrl.js";
import { playDemoConfirmChime } from "../../../ui/attentionSounds.js";
import {
  restoreDemoDecision,
  submitDemoDecision,
  type DemoCardState,
  type DemoCardValues,
  type DemoSettled,
  type DemoSubmitHandler,
} from "../../../../../session/demoCardState.js";
import {
  currentAnnotationTheme,
  type DemoAnnotationStore,
} from "../demoAnnotationStore.js";
import { createDemoAnnotationPopover } from "./DemoAnnotationPopover.js";
import { t } from "../../../../../i18n/t.js";
export type { DemoCardState, DemoCardValues } from "../../../../../session/demoCardState.js";

export type DemoCardPanelInput = {
  toolCallId: string;
  path: string;
  title: string;
  prompt?: string;
  params: DemoParamSpec[];
  hasResult: boolean;
  ok: boolean;
  settled: DemoSettled | null;
  state: DemoCardState;
  onSubmitDemoParams?: DemoSubmitHandler;
  annotationStore?: DemoAnnotationStore;
};

export const DEMO_PARAMS_MESSAGE_TYPE = "jellybot-demo-params";
const POST_MESSAGE_THROTTLE_MS = 60;

type IframePickedPayload = {
  kind: "element" | "region";
  rect: DemoAnnotationRect;
  normRect?: DemoAnnotationNormRect;
  viewportRect: DemoAnnotationRect;
  scrollTop: number;
  viewportW: number;
  viewportH: number;
  selector: string;
  label: string;
  tag: string;
  text?: string;
  outerHtml?: string;
  styles?: DemoAnnotationStyles | null;
  enclosedLabels?: string[];
};

function initialFormValue(spec: DemoParamSpec): string | number | boolean {
  if (spec.type === "boolean") return spec.default === true;
  if (spec.type === "number") {
    const n = Number(spec.default);
    return Number.isFinite(n) ? n : 0;
  }
  return String(spec.default);
}

export function demoSettledSummaryText(paramsJson: string): string {
  const text = paramsJson.trim();
  if (!text) return t("Submitted");
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed as Record<string, unknown>);
      if (entries.length === 0) return t("Submitted");
      return t("Submitted · {value}", {
        value: entries
          .map(
            ([key, value]) =>
              `${key}=${value === null || value === undefined ? "—" : String(value)}`,
          )
          .join(", "),
      });
    }
  } catch {
  }
  return t("Submitted");
}

function nextAnimationFrames(count: number): Promise<void> {
  if (typeof requestAnimationFrame !== "function") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let left = count;
    const step = (): void => {
      left -= 1;
      if (left <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function isRectLike(value: unknown): value is DemoAnnotationRect {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.w === "number" &&
    typeof r.h === "number"
  );
}

export function createDemoCardPanel(input: DemoCardPanelInput): HTMLElement {
  const root = document.createElement("div");
  root.className = "content-card-demo";
  root.dataset.demoToolCallId = input.toolCallId;

  restoreDemoDecision(input.state, input.settled);
  const settled = input.state.status !== undefined;

  const preview = document.createElement("div");
  preview.className = "content-card-demo-preview";
  preview.setAttribute("role", "region");
  preview.setAttribute("aria-label", `${input.title} preview`);

  let iframe: HTMLIFrameElement | null = null;
  let iframeLoaded = false;
  let annotating = false;
  const store = input.annotationStore;

  const postToIframe = (payload: Record<string, unknown>): void => {
    const win = iframe?.contentWindow;
    if (!iframe || !win) return;
    try {
      win.postMessage(payload, "*");
    } catch {
    }
  };

  if (input.hasResult && input.ok && input.path) {
    iframe = document.createElement("iframe");
    iframe.className = "content-card-demo-iframe";
    iframe.setAttribute("sandbox", "allow-scripts");
    iframe.setAttribute("title", `${input.title} preview`);
    iframe.src = localFileMediaUrl(input.path, { annotate: true });
    iframe.addEventListener("load", () => {
      if (disposed) return;
      if (root.isConnected) wasConnected = true;
      iframeLoaded = true;
      postValues(true);
      syncIframeAnnotations();
    });
    preview.append(iframe);
  } else if (input.hasResult && !input.ok) {
    const failed = document.createElement("div");
    failed.className = "content-card-demo-preview-note is-failed";
    failed.textContent = t("Demo failed to load — check the tool result.");
    preview.append(failed);
  } else {
    const pending = document.createElement("div");
    pending.className = "content-card-demo-preview-note";
    pending.textContent = t("Loading preview…");
    preview.append(pending);
  }
  root.append(preview);

  const currentValues = (): DemoCardValues => {
    const out: DemoCardValues = {};
    for (const spec of input.params) {
      out[spec.name] =
        spec.name in input.state.values
          ? input.state.values[spec.name]!
          : initialFormValue(spec);
    }
    return out;
  };

  let postTimer: ReturnType<typeof setTimeout> | null = null;
  const postValues = (immediate = false): void => {
    const send = (): void => {
      postTimer = null;
      if (disposed) return;
      if (wasConnected && !root.isConnected) {
        disposeBridge();
        return;
      }
      const win = iframe?.contentWindow;
      if (!iframe || !iframeLoaded || !win) return;
      try {
        win.postMessage(
          { type: DEMO_PARAMS_MESSAGE_TYPE, values: currentValues() },
          "*",
        );
      } catch {
      }
    };
    if (immediate) {
      if (postTimer !== null) {
        clearTimeout(postTimer);
        postTimer = null;
      }
      send();
      return;
    }
    if (postTimer !== null) return;
    postTimer = setTimeout(send, POST_MESSAGE_THROTTLE_MS);
  };

  const form = document.createElement("div");
  form.className = "content-card-demo-form";
  if (input.params.length === 0) form.classList.add("is-empty");
  for (const spec of input.params) {
    if (!(spec.name in input.state.values)) {
      input.state.values[spec.name] = initialFormValue(spec);
    }
    const row = document.createElement("label");
    row.className = "content-card-demo-row";
    const label = document.createElement("span");
    label.className = "content-card-demo-label";
    label.textContent = spec.label || spec.name;
    row.append(label);

    let control: HTMLInputElement | HTMLSelectElement | HTMLButtonElement;
    let controlLine: HTMLDivElement | null = null;
    if (spec.type === "select") {
      const options = spec.options ?? [];
      const initial = String(input.state.values[spec.name] ?? "");
      const value = options.includes(initial) ? initial : options[0] ?? "";
      if (options.length > 0) input.state.values[spec.name] = value;
      control = createDemoSelectControl({
        label: spec.label || spec.name,
        options,
        value,
        onChange: (next) => {
          input.state.values[spec.name] = next;
          postValues();
        },
      }).el;
    } else if (spec.type === "boolean") {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "content-card-demo-control is-checkbox";
      checkbox.checked = input.state.values[spec.name] === true;
      checkbox.addEventListener("change", () => {
        input.state.values[spec.name] = checkbox.checked;
        postValues();
      });
      control = checkbox;
    } else if (spec.type === "number" && isSliderNumberSpec(spec)) {
      const min = spec.min as number;
      const max = spec.max as number;
      const line = document.createElement("div");
      line.className = "content-card-demo-slider-line";
      const range = document.createElement("input");
      range.type = "range";
      range.className = "content-card-demo-control content-card-demo-range";
      range.min = String(min);
      range.max = String(max);
      if (spec.step !== undefined) range.step = String(spec.step);
      const decimals = sliderDecimals(spec.step);
      const readout = document.createElement("span");
      readout.className = "content-card-demo-readout";
      const paint = (value: number) => {
        readout.textContent = value.toFixed(decimals);
        range.style.setProperty(
          "--fill",
          `${((value - min) / (max - min)) * 100}%`,
        );
      };
      const current = Number(input.state.values[spec.name]);
      const initial = Number.isFinite(current)
        ? Math.min(max, Math.max(min, current))
        : min;
      range.value = String(initial);
      input.state.values[spec.name] = initial;
      paint(initial);
      range.addEventListener("input", () => {
        const v = Number(range.value);
        input.state.values[spec.name] = Number.isFinite(v) ? v : null;
        if (Number.isFinite(v)) paint(v);
        postValues();
      });
      line.append(range, readout);
      control = range;
      controlLine = line;
    } else {
      const field = document.createElement("input");
      field.type =
        spec.type === "number" ? "number" : spec.type === "color" ? "color" : "text";
      field.className = "content-card-demo-control";
      if (spec.type === "number") {
        if (spec.min !== undefined) field.min = String(spec.min);
        if (spec.max !== undefined) field.max = String(spec.max);
        if (spec.step !== undefined) field.step = String(spec.step);
        const raw = input.state.values[spec.name];
        const n = raw === null ? NaN : Number(raw);
        field.value = Number.isFinite(n) ? String(n) : "";
        field.addEventListener("input", () => {
          const parsed = Number(field.value);
          input.state.values[spec.name] =
            field.value === "" || !Number.isFinite(parsed) ? null : parsed;
          postValues();
        });
      } else if (spec.type === "color") {
        const c = String(input.state.values[spec.name] ?? "");
        field.value = /^#[0-9a-fA-F]{6}$/.test(c) ? c : "#000000";
        field.addEventListener("input", () => {
          input.state.values[spec.name] = field.value;
          postValues();
        });
      } else {
        field.value = String(input.state.values[spec.name] ?? "");
        if (spec.placeholder) field.placeholder = spec.placeholder;
        field.addEventListener("input", () => {
          input.state.values[spec.name] = field.value;
          postValues();
        });
      }
      control = field;
    }
    if (settled) control.disabled = true;
    row.append(controlLine ?? control);
    form.append(row);
  }
  const paramsToggle = appendDemoParamsPopover(preview, preview, form, input.params.length);

  // Seamless frosted-glass tooltip popover mounted inside preview
  const popover = iframe && store ? createDemoAnnotationPopover(preview) : null;

  const note = document.createElement("input");
  note.type = "text";
  note.className = "content-card-demo-note";
  note.placeholder = t("Add a note (optional)");
  note.value = input.state.note;
  note.addEventListener("input", () => {
    input.state.note = note.value;
  });
  if (settled) note.disabled = true;
  root.append(note);

  if (input.prompt) {
    const prompt = document.createElement("p");
    prompt.className = "content-card-demo-prompt";
    prompt.textContent = input.prompt;
    root.append(prompt);
  }

  const actions = document.createElement("div");
  actions.className = "content-card-demo-actions";
  const primarySlot = document.createElement("div");
  primarySlot.className = "content-card-demo-actions-primary";
  const toolsSlot = document.createElement("div");
  toolsSlot.className = "content-card-demo-actions-tools";

  let annotateBtn: HTMLButtonElement | null = null;
  if (iframe && store) {
    annotateBtn = document.createElement("button");
    annotateBtn.type = "button";
    annotateBtn.className = "content-card-demo-tool-btn content-card-demo-annotate-btn";
    annotateBtn.setAttribute("aria-pressed", "false");
    annotateBtn.textContent = "Annotate";
    toolsSlot.append(annotateBtn);
  }
  if (iframe) {
    const openExternalBtn = document.createElement("button");
    openExternalBtn.type = "button";
    openExternalBtn.className = "content-card-demo-tool-btn content-card-demo-open-external";
    openExternalBtn.textContent = "Open in browser";
    openExternalBtn.addEventListener("click", () => {
      void window.jellybot?.openPath?.(input.path);
    });
    toolsSlot.append(openExternalBtn);
  }
  actions.append(primarySlot);
  if (toolsSlot.childElementCount > 0) actions.append(toolsSlot);

  const syncAnnotateButtonLabel = (): void => {
    if (!annotateBtn || !store) return;
    const count = store.getCountForDemo(input.toolCallId);
    annotateBtn.setAttribute("aria-pressed", String(annotating));
    if (annotating) {
      annotateBtn.textContent = count > 0 ? `Done (${count})` : "Done";
    } else {
      annotateBtn.textContent = count > 0 ? `Annotate (${count})` : "Annotate";
    }
  };

  const syncIframeAnnotations = (): void => {
    if (!iframe || !store) return;
    const theme = currentAnnotationTheme();
    const items = store.getItemsForDemo(input.toolCallId);
    const selectedId = store.getSelectedIdForDemo(input.toolCallId);
    postToIframe({
      type: DEMO_ANNOTATE_MSG.setMode,
      active: annotating,
      theme,
    });
    postToIframe({
      type: DEMO_ANNOTATE_MSG.syncMarks,
      theme,
      marks: items.map((item, idx) => ({
        id: item.id,
        number: idx + 1,
        kind: item.kind,
        selector: item.selector,
        label: item.label,
        rect: item.rect,
        ...(item.normRect ? { normRect: item.normRect } : {}),
        comment: item.comment,
        selected: item.id === selectedId,
      })),
    });
  };

  const setAnnotating = (next: boolean): void => {
    if (annotating === next) return;
    annotating = next;
    preview.classList.toggle("is-annotating", annotating);
    syncAnnotateButtonLabel();
    if (!annotating) {
      popover?.close(false);
      postToIframe({ type: DEMO_ANNOTATE_MSG.setDraftBox, rect: null });
      store?.setSelectedId(null);
    }
    syncIframeAnnotations();
  };

  const captureCleanIframePng = async (): Promise<string | null> => {
    const capture = window.jellybot?.captureDemoPreviewRect;
    if (!iframe || typeof capture !== "function") return null;
    const rect = iframe.getBoundingClientRect();
    if (rect.width < 16 || rect.height < 16) return null;
    postToIframe({
      type: DEMO_ANNOTATE_MSG.setOverlayHidden,
      hidden: true,
    });
    await nextAnimationFrames(2);
    try {
      const captured = await capture({
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
      return captured?.pngBase64
        ? `data:image/png;base64,${captured.pngBase64}`
        : null;
    } catch {
      return null;
    } finally {
      postToIframe({
        type: DEMO_ANNOTATE_MSG.setOverlayHidden,
        hidden: false,
      });
    }
  };

  if (annotateBtn) {
    annotateBtn.addEventListener("click", () => {
      setAnnotating(!annotating);
    });
  }

  let disposed = false;
  let wasConnected = false;
  let unsubStore: (() => void) | null = null;
  let unsubHost: (() => void) | null = null;
  let themeObserver: MutationObserver | null = null;

  const disposeBridge = (): void => {
    if (disposed) return;
    disposed = true;
    if (postTimer !== null) {
      clearTimeout(postTimer);
      postTimer = null;
    }
    window.removeEventListener("message", onIframeMessage);
    document.removeEventListener("keydown", onDocumentKeyDown);
    unsubStore?.();
    unsubHost?.();
    themeObserver?.disconnect();
    popover?.destroy();
  };

  const checkConnectedOrDispose = (): boolean => {
    if (root.isConnected) {
      wasConnected = true;
      return true;
    }
    if (wasConnected || iframeLoaded) {
      disposeBridge();
      return false;
    }
    return true;
  };

  const onIframeMessage = (event: MessageEvent): void => {
    if (!iframe || !store || !popover) return;
    if (!checkConnectedOrDispose()) return;
    if (event.source !== iframe.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== "object" || typeof data.type !== "string") return;

    if (data.type === DEMO_ANNOTATE_MSG.ready) {
      iframeLoaded = true;
      syncIframeAnnotations();
      return;
    }

    if (data.type === DEMO_ANNOTATE_MSG.escape) {
      if (popover.isOpen()) {
        popover.close(true);
      } else if (store.getSelectedIdForDemo(input.toolCallId)) {
        store.setSelectedId(null);
      } else if (annotating) {
        setAnnotating(false);
      }
      return;
    }

    if (data.type === DEMO_ANNOTATE_MSG.scroll) {
      if (popover.isOpen() && isRectLike(data.activeViewportRect)) {
        popover.reposition(data.activeViewportRect);
      }
      return;
    }

    if (data.type === DEMO_ANNOTATE_MSG.pinClicked) {
      const id = typeof data.id === "string" ? data.id : "";
      const items = store.getItemsForDemo(input.toolCallId);
      const index = items.findIndex((item) => item.id === id);
      if (index < 0 || !isRectLike(data.viewportRect)) return;
      const targetItem = items[index]!;
      postToIframe({ type: DEMO_ANNOTATE_MSG.setDraftBox, rect: null });
      store.setSelectedId(targetItem.id);
      popover.open({
        mode: "edit",
        number: index + 1,
        label: targetItem.label,
        viewportRect: data.viewportRect,
        initialComment: targetItem.comment,
        onCommit: (comment) => {
          store.updateComment(targetItem.id, comment);
        },
        onDelete: () => {
          store.removeAnnotation(targetItem.id);
        },
        onClose: () => {
          store.setSelectedId(null);
        },
      });
      return;
    }

    if (data.type === DEMO_ANNOTATE_MSG.picked) {
      if (!isRectLike(data.rect) || !isRectLike(data.viewportRect)) return;
      const picked = data as IframePickedPayload;
      const theme = currentAnnotationTheme();
      const capturePromise = captureCleanIframePng();

      store.setSelectedId(null);
      postToIframe({
        type: DEMO_ANNOTATE_MSG.setDraftBox,
        rect: picked.rect,
        theme,
      });

      const nextNum = store.getCountForDemo(input.toolCallId) + 1;
      popover.open({
        mode: "new",
        number: nextNum,
        label: typeof picked.label === "string" && picked.label ? picked.label : picked.tag || "element",
        viewportRect: picked.viewportRect,
        onCommit: (comment) => {
          postToIframe({ type: DEMO_ANNOTATE_MSG.setDraftBox, rect: null });
          void capturePromise.then((baseDataUrl) => {
            if (disposed) return;
            store.addAnnotation({
              demo: {
                toolCallId: input.toolCallId,
                title: input.title,
                path: input.path,
              },
              item: {
                kind: picked.kind === "region" ? "region" : "element",
                rect: picked.rect,
                ...(picked.normRect ? { normRect: picked.normRect } : {}),
                scrollTop: typeof picked.scrollTop === "number" ? picked.scrollTop : 0,
                selector: typeof picked.selector === "string" ? picked.selector : "",
                label: typeof picked.label === "string" ? picked.label : picked.tag || "element",
                tag: typeof picked.tag === "string" ? picked.tag : "element",
                ...(typeof picked.text === "string" && picked.text ? { text: picked.text } : {}),
                ...(typeof picked.outerHtml === "string" && picked.outerHtml ? { outerHtml: picked.outerHtml } : {}),
                ...(picked.styles ? { styles: picked.styles } : {}),
                ...(Array.isArray(picked.enclosedLabels) && picked.enclosedLabels.length > 0
                  ? { enclosedLabels: picked.enclosedLabels }
                  : {}),
                comment,
              },
              viewportW: typeof picked.viewportW === "number" && picked.viewportW > 0 ? picked.viewportW : Math.max(1, Math.round(iframe?.clientWidth || 420)),
              viewportH: typeof picked.viewportH === "number" && picked.viewportH > 0 ? picked.viewportH : Math.max(1, Math.round(iframe?.clientHeight || 360)),
              baseDataUrl,
            });
          });
        },
        onClose: () => {
          postToIframe({ type: DEMO_ANNOTATE_MSG.setDraftBox, rect: null });
        },
      });
    }
  };

  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    if (!root.isConnected) {
      disposeBridge();
      return;
    }
    if (popover?.isOpen()) {
      event.preventDefault();
      popover.close(true);
      return;
    }
    if (store?.getSelectedIdForDemo(input.toolCallId)) {
      store.setSelectedId(null);
      return;
    }
    if (annotating) {
      event.preventDefault();
      setAnnotating(false);
    }
  };

  if (iframe && store) {
    window.addEventListener("message", onIframeMessage);
    document.addEventListener("keydown", onDocumentKeyDown);
    unsubStore = store.subscribe(() => {
      if (!checkConnectedOrDispose()) return;
      syncAnnotateButtonLabel();
      syncIframeAnnotations();
    });
    unsubHost = store.registerHostHandlers(input.toolCallId, {
      onFocus: (id) => {
        if (!checkConnectedOrDispose()) return;
        postToIframe({ type: DEMO_ANNOTATE_MSG.scrollTo, id });
      },
      onExitAnnotate: () => {
        if (!checkConnectedOrDispose()) return;
        setAnnotating(false);
      },
    });
    if (typeof MutationObserver === "function" && document.documentElement) {
      themeObserver = new MutationObserver(() => {
        if (!checkConnectedOrDispose()) return;
        syncIframeAnnotations();
        popover?.syncShape();
        store.refreshTheme();
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"],
      });
    }
    syncAnnotateButtonLabel();
  }

  const syncSubmission = (): void => {
    const locked = input.state.status !== undefined;
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")) {
      field.disabled = locked;
    }
    note.disabled = locked;
    if (paramsToggle) paramsToggle.disabled = locked;
    primarySlot.replaceChildren();
    const status = input.state.status;
    if (status === "submitted" || status === "queued") {
      const done = document.createElement("span");
      done.className = "content-card-demo-submitted";
      const summaryText = demoSettledSummaryText(input.state.submittedJson ?? "").replace(
        /^Submitted/,
        status === "queued" ? "Queued" : "Submitted",
      );
      done.textContent = summaryText;
      done.title = summaryText;
      primarySlot.append(done);
      return;
    }
    if (!input.hasResult || !input.ok) {
      const waiting = document.createElement("span");
      waiting.className = "content-card-demo-submitted is-waiting";
      waiting.textContent = t("Waiting for the demo…");
      primarySlot.append(waiting);
      return;
    }
    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "content-card-demo-confirm-btn action-primary";
    confirmBtn.textContent =
      status === "submitting"
        ? t("Submitting…")
        : input.state.error
          ? t("Retry")
          : t("Confirm");
    confirmBtn.disabled = status === "submitting" || !input.onSubmitDemoParams;
    confirmBtn.addEventListener("click", () => {
      if (input.state.status || !input.onSubmitDemoParams) return;
      confirmBtn.disabled = true;
      const pending = submitDemoDecision(
        input.state,
        currentValues(),
        input.state.note.trim() || undefined,
        input.onSubmitDemoParams,
      );
      syncSubmission();
      if (pending) {
        void pending.then(() => {
          if (input.state.status === "submitted" || input.state.status === "queued") {
            playDemoConfirmChime();
          }
          syncSubmission();
        });
      } else if (input.state.status) {
        playDemoConfirmChime();
      }
    });
    primarySlot.append(confirmBtn);
    if (input.state.error) {
      const error = document.createElement("span");
      error.className = "content-card-demo-error";
      error.setAttribute("role", "alert");
      error.textContent = t("Could not submit: {error}", { error: input.state.error });
      primarySlot.append(error);
    }
  };
  actions.setAttribute("aria-live", "polite");
  syncSubmission();
  if (input.state.pending) void input.state.pending.then(syncSubmission);
  root.append(actions);

  return root;
}

export type DemoArgsInfo = {
  path: string;
  title: string;
  prompt?: string;
  params: DemoParamSpec[];
};

export function demoArgsInfo(args: unknown): DemoArgsInfo | null {
  const record = args as
    | { path?: unknown; title?: unknown; prompt?: unknown; params?: unknown }
    | null
    | undefined;
  if (!record || typeof record !== "object") return null;
  const path = typeof record.path === "string" ? record.path.trim() : "";
  const title =
    typeof record.title === "string" && record.title.trim()
      ? record.title.trim()
      : "";
  const prompt =
    typeof record.prompt === "string" && record.prompt.trim()
      ? record.prompt.trim()
      : undefined;
  const parsed = parseDemoParams(record.params);
  const base = path ? path.replace(/\\/g, "/").split("/").pop() ?? "" : "";
  return {
    path,
    title: title || base || t("Demo"),
    ...(prompt ? { prompt } : {}),
    params: parsed.ok ? parsed.params : [],
  };
}

export function demoCardHint(info: DemoArgsInfo): string {
  const base = info.path
    ? info.path.replace(/\\/g, "/").split("/").pop() ?? ""
    : "demo";
  return info.params.length > 0
    ? t("{value} · {length} params", { value: base || "demo", length: info.params.length })
    : base || "demo";
}
