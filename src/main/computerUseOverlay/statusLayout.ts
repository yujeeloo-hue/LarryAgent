import type { Point, Rect } from "../../tools/computerUse/types.js";

export const STATUS_PADDING = 10;
export const STATUS_FREE_SHIFT = 8;
export const STATUS_SHADOW_MARGIN = 36;
export const STATUS_GUARD = { left: -10, top: -4, right: 26, bottom: 24 };

type Candidate = {
  id: string;
  bias: number;
  x: (point: Point, width: number) => number;
  y: (point: Point, height: number) => number;
};

const CANDIDATES: Candidate[] = [
  { id: "below-right", bias: 0, x: (p) => p.x + 14, y: (p) => p.y + 32 },
  { id: "below-left", bias: 200, x: (p, w) => p.x - 14 - w, y: (p) => p.y + 32 },
  { id: "above-right", bias: 420, x: (p) => p.x + 14, y: (p, h) => p.y - 12 - h },
  { id: "above-left", bias: 620, x: (p, w) => p.x - 14 - w, y: (p, h) => p.y - 12 - h },
  { id: "right", bias: 860, x: (p) => p.x + 34, y: (p, h) => p.y - h / 2 },
  { id: "left", bias: 940, x: (p, w) => p.x - 20 - w, y: (p, h) => p.y - h / 2 },
  { id: "right-far", bias: 1040, x: (p) => p.x + 96, y: (p, h) => p.y - h / 2 },
  { id: "left-far", bias: 1120, x: (p, w) => p.x - 96 - w, y: (p, h) => p.y - h / 2 },
];

export function statusOverlap(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

export function statusFrame(
  chip: { width: number; height: number },
  pointer: Point,
  visible: Rect,
): Rect & { anchor: string } {
  const minX = visible.x + STATUS_PADDING;
  const minY = visible.y + STATUS_PADDING;
  const maxX = Math.max(minX, visible.x + visible.width - chip.width - STATUS_PADDING);
  const maxY = Math.max(minY, visible.y + visible.height - chip.height - STATUS_PADDING);
  const guard: Rect = {
    x: pointer.x + STATUS_GUARD.left,
    y: pointer.y + STATUS_GUARD.top,
    width: STATUS_GUARD.right - STATUS_GUARD.left,
    height: STATUS_GUARD.bottom - STATUS_GUARD.top,
  };
  let best: { score: number; frame: Rect; anchor: string } | null = null;
  for (const candidate of CANDIDATES) {
    const idealX = candidate.x(pointer, chip.width);
    const idealY = candidate.y(pointer, chip.height);
    const x = Math.min(Math.max(idealX, minX), maxX);
    const y = Math.min(Math.max(idealY, minY), maxY);
    const frame = { x, y, width: chip.width, height: chip.height };
    const shift = Math.abs(x - idealX) + Math.abs(y - idealY);
    const penalty = Math.max(0, shift - STATUS_FREE_SHIFT) * 40;
    const score = statusOverlap(frame, guard) * 30 + penalty + candidate.bias;
    if (!best || score < best.score) best = { score, frame, anchor: candidate.id };
  }
  const winner = best as { score: number; frame: Rect; anchor: string };
  return { ...winner.frame, anchor: winner.anchor };
}
