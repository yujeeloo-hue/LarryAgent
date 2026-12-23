import { icon } from "./icons.js";
import { el } from "./render.js";
import { inlineArtwork } from "./workspaceIcons.js";
import reportsArtworkMarkup from "../../../src/renderer/src/assets/coco/reports.svg?raw";

/** The header's Files action borrows the CoCo "Reports" sheet artwork (same document shape the
 *  CoCo panel uses) recoloured onto the relay blue ramp. Stops are remapped in document order, so
 *  a redesign of the source artwork still flows through with the blue palette. */
const FILES_ARTWORK_RAMP = ["#7cc2ff", "#3d94f5", "#1f6fe0", "#3d94f5", "#1246b8"] as const;

export function filesArtwork(size: number): SVGSVGElement {
  let stop = 0;
  const markup = reportsArtworkMarkup.replace(
    /stop-color="[^"]*"/g,
    () => `stop-color="${FILES_ARTWORK_RAMP[stop++] ?? FILES_ARTWORK_RAMP[2]}"`,
  );
  return inlineArtwork(markup, size);
}

export type ConvHeadElements = {
  head: HTMLElement;
  /** The title is the only thing the header shows; tapping it opens the task sheet. */
  titleBtn: HTMLButtonElement;
  titleText: HTMLElement;
  bgBtn: HTMLButtonElement;
  bgDot: HTMLElement;
  bgCount: HTMLElement;
};

export function buildConvHead(options: {
  title: string;
  onBack: () => void;
  onFiles: () => void;
  onBackgroundTasks?: () => void;
  onTitle?: () => void;
}): ConvHeadElements {
  const titleText = el("span", { class: "conv-title-text" }, options.title);
  const titleBtn = el("button", {
    class: "conv-title", type: "button",
    title: options.title, "aria-label": `${options.title} — current task`,
    onclick: () => options.onTitle?.(),
  }, titleText);
  // Enabled by the conversation while a turn is running on a phone (see syncConvLive).
  titleBtn.disabled = true;
  const bgDot = el("span", { class: "conv-bg-dot", hidden: true, "aria-hidden": "true" });
  const bgCount = el("span", { class: "conv-bg-count" });
  const bgBtn = el(
    "button",
    {
      class: "conv-bg-btn",
      type: "button",
      hidden: true,
      title: "Background tasks",
      "aria-label": "Background tasks",
      onclick: () => options.onBackgroundTasks?.(),
    },
    icon("squareTerminal", 16),
    bgDot,
    bgCount,
  ) as HTMLButtonElement;
  const head = el("div", { class: "conv-head" },
    el("button", {
      class: "m-back", type: "button",
      title: "Back", "aria-label": "Back",
      onclick: options.onBack,
    }, icon("back", 18)),
    titleBtn,
    ...(options.onBackgroundTasks ? [bgBtn] : []),
    el("button", {
      class: "conv-files-btn", type: "button",
      title: "Files", "aria-label": "Conversation files",
      onclick: options.onFiles,
    }, filesArtwork(20)),
  );
  return { head, titleBtn, titleText, bgBtn, bgDot, bgCount };
}

export function convLoadingBody(message: string): HTMLElement {
  return el("div", { class: "conv-loading" }, el("div", { class: "spinner" }), message);
}

export function convNoticeBody(...children: (Node | string)[]): HTMLElement {
  return el("div", { class: "conv-loading" }, ...children);
}
