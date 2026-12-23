import { ChevronDown } from "lucide";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import type { DemoAnnotationMessage } from "../../../../../session/demoAnnotations.js";
import {
  openDemoAnnotationLightbox,
  type DemoAnnotationLightboxImage,
} from "./DemoAnnotationLightbox.js";

function circledNumber(n: number): string {
  const map = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
  return n >= 1 && n <= map.length ? map[n - 1]! : String(n);
}

export function createDemoAnnotationCard(
  input: DemoAnnotationMessage,
  images: ReadonlyArray<DemoAnnotationLightboxImage> = [],
): HTMLElement {
  const items = input.payload.annotations;
  const card = document.createElement("details");
  card.className = "content-card-demo-anno-summary";
  card.dataset.demoToolCallId = input.toolCallId;

  const head = document.createElement("summary");
  head.className = "content-card-demo-anno-head";

  if (images.length > 0 && images[0]?.src) {
    const thumb = document.createElement("img");
    thumb.className = "content-card-demo-anno-thumb";
    thumb.src = images[0].src;
    thumb.alt = "Annotated preview";
    thumb.decoding = "async";
    thumb.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openDemoAnnotationLightbox({
        title: input.payload.demo.title || "Annotated preview",
        images,
        initialIndex: 0,
      });
    });
    head.append(thumb);
  }

  const headCopy = document.createElement("div");
  headCopy.className = "content-card-demo-anno-head-copy";

  const titleRow = document.createElement("div");
  titleRow.className = "content-card-demo-anno-title";

  const isWeb = input.payload.demo.kind === "web";
  const titleText = document.createElement("span");
  titleText.className = "content-card-demo-anno-title-text";
  const kindPrefix = isWeb ? "Page annotations" : "Demo annotations";
  titleText.textContent =
    items.length === 1
      ? `${kindPrefix} · 1 item`
      : `${kindPrefix} · ${items.length} items`;
  titleRow.append(titleText);

  if (isWeb && (input.payload.demo.url || input.payload.demo.title)) {
    const hostSpan = document.createElement("span");
    hostSpan.className = "content-card-demo-anno-views";
    let hostLabel = input.payload.demo.title || "";
    if (input.payload.demo.url) {
      try {
        hostLabel = new URL(input.payload.demo.url).host || hostLabel;
      } catch {
        hostLabel = input.payload.demo.url;
      }
    }
    if (hostLabel) {
      hostSpan.textContent = `· ${hostLabel}`;
      titleRow.append(hostSpan);
    }
  }

  const viewCount = Math.max(images.length, input.payload.screenshots.length);
  if (viewCount > 1) {
    const views = document.createElement("span");
    views.className = "content-card-demo-anno-views";
    views.textContent = `· ${viewCount} views`;
    titleRow.append(views);
  }

  const brief = document.createElement("div");
  brief.className = "content-card-demo-anno-brief";
  const briefText = items
    .map((item, idx) => {
      const display =
        item.comment && item.comment !== "(referenced)"
          ? item.comment
          : item.label || item.selector;
      return `${circledNumber(item.number || idx + 1)} ${display}`;
    })
    .join(" · ");
  brief.textContent = briefText;
  brief.title = briefText;

  headCopy.append(titleRow, brief);

  const chevron = createLucideIcon(ChevronDown, { size: 13 });
  chevron.classList.add("content-card-demo-anno-chevron");

  head.append(headCopy, chevron);
  card.append(head);

  const body = document.createElement("div");
  body.className = "content-card-demo-anno-body";

  items.forEach((item, idx) => {
    const row = document.createElement("div");
    row.className = "content-card-demo-anno-row";

    const num = document.createElement("span");
    num.className = "content-card-demo-anno-num";
    num.textContent = String(item.number || idx + 1);

    const copy = document.createElement("div");
    copy.className = "content-card-demo-anno-row-copy";

    const commentEl = document.createElement("div");
    commentEl.className = "content-card-demo-anno-row-comment";
    commentEl.textContent =
      item.comment && item.comment !== "(referenced)"
        ? item.comment
        : item.label || item.selector;

    const metaEl = document.createElement("div");
    metaEl.className = "content-card-demo-anno-row-meta";
    const dims =
      item.rect && typeof item.rect.w === "number" && typeof item.rect.h === "number"
        ? ` · ${item.rect.w}×${item.rect.h}`
        : "";
    metaEl.textContent = `${item.selector}${dims}`;
    metaEl.title = item.selector;

    copy.append(commentEl, metaEl);
    row.append(num, copy);
    body.append(row);
  });

  const payloadBtn = document.createElement("button");
  payloadBtn.type = "button";
  payloadBtn.className = "content-card-demo-anno-payload-btn action-ghost";
  payloadBtn.textContent = "JSON payload";

  const payloadPre = document.createElement("pre");
  payloadPre.className = "content-card-demo-anno-payload";
  payloadPre.hidden = true;
  payloadPre.textContent = input.rawJson;

  payloadBtn.addEventListener("click", () => {
    payloadPre.hidden = !payloadPre.hidden;
    payloadBtn.textContent = payloadPre.hidden ? "JSON payload" : "Hide payload";
  });

  body.append(payloadBtn, payloadPre);
  card.append(body);
  return card;
}
