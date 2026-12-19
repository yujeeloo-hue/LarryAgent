import type { DemoCardValues } from "./demoCardState.js";

export const DEMO_ANNOTATIONS_PREFIX = "Demo annotations [demo:";
export const DEMO_ANNOTATION_IMAGE_PREFIX = "demo-annotations-";

export type DemoAnnotationKind = "element" | "region";

export type DemoAnnotationRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type DemoAnnotationNormRect = {
  xRatio: number;
  wRatio: number;
};

export type DemoAnnotationStyles = {
  fontSize?: string;
  fontWeight?: string;
  color?: string;
  backgroundColor?: string;
  borderRadius?: string;
  padding?: string;
};

export type DemoAnnotationItem = {
  id: string;
  kind: DemoAnnotationKind;
  rect: DemoAnnotationRect;
  normRect?: DemoAnnotationNormRect;
  viewportGroup: string;
  scrollTop: number;
  selector: string;
  label: string;
  tag: string;
  text?: string;
  outerHtml?: string;
  styles?: DemoAnnotationStyles | null;
  enclosedLabels?: string[];
  comment: string;
};

export type DemoAnnotationScreenshotMeta = {
  index: number;
  viewport: string;
  scrollTop: number;
  attachment: string;
};

export type DemoAnnotationPayloadEntry = {
  number: number;
  kind: DemoAnnotationKind;
  screenshotIndex?: number;
  selector: string;
  label?: string;
  text?: string;
  enclosedElements?: string[];
  rect: DemoAnnotationRect;
  styles?: DemoAnnotationStyles;
  outerHtml?: string;
  comment: string;
};

export type DemoAnnotationPayload = {
  type: "demo_annotations";
  demo: {
    toolCallId: string;
    title: string;
    path: string;
    currentParams?: DemoCardValues;
  };
  screenshots: DemoAnnotationScreenshotMeta[];
  annotations: DemoAnnotationPayloadEntry[];
};

export type DemoAnnotationMessage = {
  userText: string;
  toolCallId: string;
  payload: DemoAnnotationPayload;
  rawJson: string;
};

export function isDemoAnnotationAttachmentName(name: string | undefined): boolean {
  if (!name) return false;
  return name.startsWith(DEMO_ANNOTATION_IMAGE_PREFIX) && /\.(png|jpe?g|webp)$/i.test(name);
}

export function buildDemoAnnotationMessage(input: {
  userText?: string;
  toolCallId: string;
  title: string;
  path: string;
  currentParams?: DemoCardValues;
  screenshots: DemoAnnotationScreenshotMeta[];
  annotations: DemoAnnotationPayloadEntry[];
}): string {
  const payload: DemoAnnotationPayload = {
    type: "demo_annotations",
    demo: {
      toolCallId: input.toolCallId,
      title: input.title,
      path: input.path,
      ...(input.currentParams && Object.keys(input.currentParams).length > 0
        ? { currentParams: input.currentParams }
        : {}),
    },
    screenshots: input.screenshots,
    annotations: input.annotations,
  };
  const header = input.userText?.trim();
  const block = [
    `${DEMO_ANNOTATIONS_PREFIX}${input.toolCallId}]:`,
    "```json",
    JSON.stringify(payload, null, 2),
    "```",
  ].join("\n");
  return header ? `${header}\n\n${block}` : block;
}

function isValidPayload(value: unknown): value is DemoAnnotationPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.type !== "demo_annotations") return false;
  if (!rec.demo || typeof rec.demo !== "object" || Array.isArray(rec.demo)) return false;
  if (!Array.isArray(rec.annotations)) return false;
  return true;
}

export function parseDemoAnnotationMessage(
  text: string,
): DemoAnnotationMessage | null {
  if (!text) return null;
  const markerIndex = text.indexOf(DEMO_ANNOTATIONS_PREFIX);
  if (markerIndex < 0) return null;
  if (markerIndex > 0 && text[markerIndex - 1] !== "\n") return null;

  const afterPrefix = text.slice(markerIndex + DEMO_ANNOTATIONS_PREFIX.length);
  const closeIndex = afterPrefix.indexOf("]:");
  if (closeIndex <= 0) return null;
  const toolCallId = afterPrefix.slice(0, closeIndex).trim();
  if (!toolCallId) return null;

  const rest = afterPrefix.slice(closeIndex + 2).trim();
  const fence = rest.match(/^```json\r?\n([\s\S]*?)\r?\n```/);
  if (!fence) return null;

  const rawJson = fence[1]!.trim();
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!isValidPayload(parsed)) return null;
    const trailing = rest.slice(fence[0].length).trim();
    const leading = text.slice(0, markerIndex).trim();
    const userText = [leading, trailing].filter(Boolean).join("\n\n");
    return {
      userText,
      toolCallId,
      payload: parsed,
      rawJson,
    };
  } catch {
    return null;
  }
}
