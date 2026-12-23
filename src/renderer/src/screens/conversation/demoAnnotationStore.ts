import {
  DEMO_ANNOTATION_IMAGE_PREFIX,
  buildDemoAnnotationMessage,
  type DemoAnnotationItem,
  type DemoAnnotationPayloadEntry,
  type DemoAnnotationScreenshotMeta,
} from "../../../../session/demoAnnotations.js";
import type { DemoCardValues } from "../../../../session/demoCardState.js";
import type { PendingAttachment } from "../../ui/taskComposer/bindComposerAttachments.js";

export const MAX_DEMO_ANNOTATION_SNAPSHOTS = 4;

export type DemoAnnotationTargetDemo = {
  toolCallId: string;
  title: string;
  path: string;
  kind?: "demo" | "web";
  tabId?: string;
  url?: string;
};

export type DemoAnnotationViewportSnapshot = {
  groupId: string;
  scrollTop: number;
  viewportW: number;
  viewportH: number;
  baseDataUrl: string;
  annotatedDataUrl: string;
};

export type DemoAnnotationDraftView = {
  demo: DemoAnnotationTargetDemo | null;
  items: readonly DemoAnnotationItem[];
  snapshots: readonly DemoAnnotationViewportSnapshot[];
  selectedId: string | null;
};

export type DemoAnnotationSubmitSnapshot = {
  demo: DemoAnnotationTargetDemo;
  items: DemoAnnotationItem[];
  snapshots: DemoAnnotationViewportSnapshot[];
};

type DemoAnnotationListener = () => void;
type FocusHandler = (annotationId: string) => void;
type ExitAnnotateHandler = () => void;

export function currentAnnotationTheme(): "dark" | "light" {
  return document.documentElement?.getAttribute("data-theme") === "light"
    ? "light"
    : "dark";
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function decodeBase64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function dataUrlToPngBytes(dataUrl: string): Uint8Array | null {
  const marker = "base64,";
  const idx = dataUrl.indexOf(marker);
  if (idx < 0) return null;
  try {
    return decodeBase64Bytes(dataUrl.slice(idx + marker.length));
  } catch {
    return null;
  }
}

export async function compositeAnnotatedScreenshot(input: {
  baseDataUrl: string;
  viewportW: number;
  viewportH: number;
  scrollTop: number;
  items: ReadonlyArray<{ item: DemoAnnotationItem; number: number }>;
  theme: "dark" | "light";
}): Promise<string> {
  if (!input.baseDataUrl || typeof Image === "undefined") {
    return input.baseDataUrl;
  }
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const w = img.naturalWidth || Math.max(1, input.viewportW);
        const h = img.naturalHeight || Math.max(1, input.viewportH);
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(input.baseDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);

        const scaleX = w / Math.max(1, input.viewportW);
        const scaleY = h / Math.max(1, input.viewportH);
        ctx.save();
        ctx.scale(scaleX, scaleY);

        const isLight = input.theme === "light";
        const fillWash = isLight
          ? "rgba(0, 107, 214, 0.13)"
          : "rgba(255, 255, 255, 0.12)";
        const pinBg = isLight ? "#17202b" : "#e8e8e8";
        const pinFg = isLight ? "#ffffff" : "#141414";

        for (const { item, number } of input.items) {
          const bx = item.normRect
            ? Math.round(item.normRect.xRatio * input.viewportW)
            : item.rect.x;
          const bw = item.normRect
            ? Math.round(item.normRect.wRatio * input.viewportW)
            : item.rect.w;
          const by = item.rect.y - input.scrollTop;
          const bh = item.rect.h;

          ctx.save();
          ctx.fillStyle = fillWash;
          drawRoundedRect(ctx, bx, by, bw, bh, 8);
          ctx.fill();

          const px = Math.max(11, Math.min(input.viewportW - 11, bx));
          const py = Math.max(11, Math.min(input.viewportH - 11, by));
          ctx.beginPath();
          ctx.arc(px, py, 10, 0, Math.PI * 2);
          ctx.fillStyle = pinBg;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = pinFg;
          ctx.stroke();

          ctx.fillStyle = pinFg;
          ctx.font = '700 10.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(number), px, py + 0.5);
          ctx.restore();
        }
        ctx.restore();
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(input.baseDataUrl);
      }
    };
    img.onerror = () => resolve(input.baseDataUrl);
    img.src = input.baseDataUrl;
  });
}

export class DemoAnnotationStore {
  private demo: DemoAnnotationTargetDemo | null = null;
  private items: DemoAnnotationItem[] = [];
  private snapshots = new Map<string, DemoAnnotationViewportSnapshot>();
  private selectedId: string | null = null;
  private nextSeq = 1;
  private compositeEpoch = 0;
  private readonly listeners = new Set<DemoAnnotationListener>();
  private readonly focusHandlers = new Map<string, Set<FocusHandler>>();
  private readonly exitHandlers = new Set<ExitAnnotateHandler>();

  subscribe(listener: DemoAnnotationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
      }
    }
  }

  registerHostHandlers(
    toolCallId: string,
    handlers: { onFocus: FocusHandler; onExitAnnotate: ExitAnnotateHandler },
  ): () => void {
    let set = this.focusHandlers.get(toolCallId);
    if (!set) {
      set = new Set();
      this.focusHandlers.set(toolCallId, set);
    }
    set.add(handlers.onFocus);
    this.exitHandlers.add(handlers.onExitAnnotate);
    return () => {
      set?.delete(handlers.onFocus);
      if (set && set.size === 0) this.focusHandlers.delete(toolCallId);
      this.exitHandlers.delete(handlers.onExitAnnotate);
    };
  }

  getDraft(): DemoAnnotationDraftView {
    return {
      demo: this.demo,
      items: this.items,
      snapshots: [...this.snapshots.values()],
      selectedId: this.selectedId,
    };
  }

  hasItems(): boolean {
    return this.items.length > 0;
  }

  getItemsForDemo(toolCallId: string): readonly DemoAnnotationItem[] {
    if (!this.demo || this.demo.toolCallId !== toolCallId) return [];
    return this.items;
  }

  getCountForDemo(toolCallId: string): number {
    return this.getItemsForDemo(toolCallId).length;
  }

  getSelectedIdForDemo(toolCallId: string): string | null {
    if (!this.demo || this.demo.toolCallId !== toolCallId) return null;
    return this.selectedId;
  }

  setSelectedId(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.emit();
  }

  focusAnnotation(id: string): void {
    if (!this.demo) return;
    const exists = this.items.some((item) => item.id === id);
    if (!exists) return;
    this.selectedId = id;
    this.emit();
    const handlers = this.focusHandlers.get(this.demo.toolCallId);
    if (handlers) {
      for (const fn of handlers) {
        try {
          fn(id);
        } catch {
        }
      }
    }
  }

  exitAllAnnotateModes(): void {
    for (const fn of this.exitHandlers) {
      try {
        fn();
      } catch {
      }
    }
  }

  addAnnotation(input: {
    demo: DemoAnnotationTargetDemo;
    item: Omit<DemoAnnotationItem, "id" | "viewportGroup">;
    viewportW: number;
    viewportH: number;
    baseDataUrl?: string | null;
  }): DemoAnnotationItem {
    if (this.demo && this.demo.toolCallId !== input.demo.toolCallId) {
      this.items = [];
      this.snapshots.clear();
      this.selectedId = null;
    }
    this.demo = { ...input.demo };

    const groupId = this.resolveViewportGroup({
      scrollTop: input.item.scrollTop,
      viewportW: input.viewportW,
      viewportH: input.viewportH,
      ...(input.baseDataUrl ? { baseDataUrl: input.baseDataUrl } : {}),
    });

    const created: DemoAnnotationItem = {
      ...input.item,
      id: `anno_${this.nextSeq++}`,
      viewportGroup: groupId,
    };
    this.items = [...this.items, created];
    this.selectedId = null;
    this.emit();
    void this.recompositeAll();
    return created;
  }

  updateComment(id: string, comment: string): void {
    let changed = false;
    this.items = this.items.map((item) => {
      if (item.id !== id) return item;
      changed = true;
      return { ...item, comment };
    });
    if (!changed) return;
    this.selectedId = null;
    this.emit();
  }

  removeAnnotation(id: string): void {
    const next = this.items.filter((item) => item.id !== id);
    if (next.length === this.items.length) return;
    this.items = next;
    if (this.selectedId === id) this.selectedId = null;
    if (this.items.length === 0) {
      this.demo = null;
      this.snapshots.clear();
      this.emit();
      return;
    }
    this.pruneUnusedSnapshots();
    this.emit();
    void this.recompositeAll();
  }

  clear(): void {
    if (!this.demo && this.items.length === 0 && !this.selectedId) return;
    this.demo = null;
    this.items = [];
    this.snapshots.clear();
    this.selectedId = null;
    this.emit();
  }

  refreshTheme(): void {
    if (this.snapshots.size === 0) return;
    void this.recompositeAll();
  }

  takeForSubmit(): DemoAnnotationSubmitSnapshot | null {
    if (!this.demo || this.items.length === 0) return null;
    const snap: DemoAnnotationSubmitSnapshot = {
      demo: { ...this.demo },
      items: this.items.map((item) => ({ ...item, rect: { ...item.rect } })),
      snapshots: [...this.snapshots.values()].map((s) => ({ ...s })),
    };
    this.clear();
    this.exitAllAnnotateModes();
    return snap;
  }

  restoreFromSubmit(snapshot: DemoAnnotationSubmitSnapshot): void {
    this.demo = { ...snapshot.demo };
    this.items = snapshot.items.map((item) => ({ ...item, rect: { ...item.rect } }));
    this.snapshots.clear();
    for (const s of snapshot.snapshots) {
      this.snapshots.set(s.groupId, { ...s });
    }
    this.selectedId = null;
    this.emit();
  }

  private resolveViewportGroup(input: {
    scrollTop: number;
    viewportW: number;
    viewportH: number;
    baseDataUrl?: string;
  }): string {
    for (const [groupId, snap] of this.snapshots.entries()) {
      if (
        Math.abs(snap.scrollTop - input.scrollTop) <= 48 &&
        Math.abs(snap.viewportW - input.viewportW) <= 64 &&
        Math.abs(snap.viewportH - input.viewportH) <= 64
      ) {
        if (input.baseDataUrl) {
          snap.baseDataUrl = input.baseDataUrl;
          snap.scrollTop = input.scrollTop;
          snap.viewportW = input.viewportW;
          snap.viewportH = input.viewportH;
        }
        return groupId;
      }
    }
    if (this.snapshots.size >= MAX_DEMO_ANNOTATION_SNAPSHOTS) {
      let bestId = "";
      let bestDist = Infinity;
      for (const [groupId, snap] of this.snapshots.entries()) {
        const dist = Math.abs(snap.scrollTop - input.scrollTop);
        if (dist < bestDist) {
          bestDist = dist;
          bestId = groupId;
        }
      }
      if (bestId) return bestId;
    }
    const groupId = `vp_${Date.now()}_${this.nextSeq++}`;
    if (input.baseDataUrl) {
      this.snapshots.set(groupId, {
        groupId,
        scrollTop: input.scrollTop,
        viewportW: input.viewportW,
        viewportH: input.viewportH,
        baseDataUrl: input.baseDataUrl,
        annotatedDataUrl: input.baseDataUrl,
      });
    }
    return groupId;
  }

  private pruneUnusedSnapshots(): void {
    const used = new Set(this.items.map((item) => item.viewportGroup));
    for (const groupId of [...this.snapshots.keys()]) {
      if (!used.has(groupId)) this.snapshots.delete(groupId);
    }
  }

  private async recompositeAll(): Promise<void> {
    const epoch = ++this.compositeEpoch;
    const theme = currentAnnotationTheme();
    const entries = [...this.snapshots.values()];
    if (entries.length === 0) return;

    const results = await Promise.all(
      entries.map(async (snap) => {
        const groupItems = this.items
          .map((item, idx) => ({ item, number: idx + 1 }))
          .filter(({ item }) => item.viewportGroup === snap.groupId);
        const annotatedDataUrl = await compositeAnnotatedScreenshot({
          baseDataUrl: snap.baseDataUrl,
          viewportW: snap.viewportW,
          viewportH: snap.viewportH,
          scrollTop: snap.scrollTop,
          items: groupItems,
          theme,
        });
        return { groupId: snap.groupId, annotatedDataUrl };
      }),
    );

    if (epoch !== this.compositeEpoch) return;
    let updated = false;
    for (const { groupId, annotatedDataUrl } of results) {
      const target = this.snapshots.get(groupId);
      if (target && target.annotatedDataUrl !== annotatedDataUrl) {
        target.annotatedDataUrl = annotatedDataUrl;
        updated = true;
      }
    }
    if (updated) this.emit();
  }
}

export async function materializeDemoAnnotationSubmission(input: {
  snapshot: DemoAnnotationSubmitSnapshot;
  userText: string;
  currentParams?: DemoCardValues;
  saveImage?: (arg: {
    data: Uint8Array;
    mimeType?: string;
    name?: string;
  }) => Promise<{
    path: string;
    name: string;
    kind: string;
    mimeType: string;
    sizeBytes?: number;
  } | null>;
}): Promise<{
  text: string;
  attachments: PendingAttachment[];
}> {
  const { snapshot, userText, currentParams, saveImage } = input;
  const theme = currentAnnotationTheme();
  const attachments: PendingAttachment[] = [];
  const screenshots: DemoAnnotationScreenshotMeta[] = [];
  const groupToShotIndex = new Map<string, number>();

  for (let i = 0; i < snapshot.snapshots.length; i += 1) {
    const snap = snapshot.snapshots[i]!;
    let dataUrl = snap.annotatedDataUrl || snap.baseDataUrl;
    if (snap.baseDataUrl && dataUrl === snap.baseDataUrl) {
      const groupItems = snapshot.items
        .map((item, idx) => ({ item, number: idx + 1 }))
        .filter(({ item }) => item.viewportGroup === snap.groupId);
      dataUrl = await compositeAnnotatedScreenshot({
        baseDataUrl: snap.baseDataUrl,
        viewportW: snap.viewportW,
        viewportH: snap.viewportH,
        scrollTop: snap.scrollTop,
        items: groupItems,
        theme,
      });
    }
    const bytes = dataUrlToPngBytes(dataUrl);
    if (!bytes || !saveImage) continue;
    const shotIndex = screenshots.length + 1;
    const name = `${DEMO_ANNOTATION_IMAGE_PREFIX}${shotIndex}.png`;
    try {
      const saved = await saveImage({
        data: bytes,
        mimeType: "image/png",
        name,
      });
      if (saved) {
        attachments.push({
          id: crypto.randomUUID(),
          path: saved.path,
          name,
          kind: saved.kind,
          mimeType: saved.mimeType,
          ...(typeof saved.sizeBytes === "number"
            ? { sizeBytes: saved.sizeBytes }
            : {}),
        });
        screenshots.push({
          index: shotIndex,
          viewport: `${snap.viewportW}x${snap.viewportH}`,
          scrollTop: snap.scrollTop,
          attachment: name,
        });
        groupToShotIndex.set(snap.groupId, shotIndex);
      }
    } catch {
    }
  }

  const annotations: DemoAnnotationPayloadEntry[] = snapshot.items.map(
    (item, idx) => {
      const shotIdx = groupToShotIndex.get(item.viewportGroup);
      return {
        number: idx + 1,
        kind: item.kind,
        ...(shotIdx !== undefined ? { screenshotIndex: shotIdx } : {}),
        selector: item.selector,
        ...(item.label ? { label: item.label } : {}),
        ...(item.text ? { text: item.text } : {}),
        ...(item.enclosedLabels && item.enclosedLabels.length > 0
          ? { enclosedElements: item.enclosedLabels }
          : {}),
        rect: item.rect,
        ...(item.styles ? { styles: item.styles } : {}),
        ...(item.outerHtml ? { outerHtml: item.outerHtml } : {}),
        comment: item.comment || "(referenced)",
      };
    },
  );

  const text = buildDemoAnnotationMessage({
    ...(userText ? { userText } : {}),
    toolCallId: snapshot.demo.toolCallId,
    title: snapshot.demo.title,
    path: snapshot.demo.path,
    ...(snapshot.demo.kind ? { kind: snapshot.demo.kind } : {}),
    ...(snapshot.demo.tabId ? { tabId: snapshot.demo.tabId } : {}),
    ...(snapshot.demo.url ? { url: snapshot.demo.url } : {}),
    ...(currentParams ? { currentParams } : {}),
    screenshots,
    annotations,
  });

  return { text, attachments };
}
