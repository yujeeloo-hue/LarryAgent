import {
  FSM_NODE_W,
  measureFsmNodeWidth,
} from "../../dev-tools/fsmLayout.js";
import type { NodeLayoutMap } from "./graphEditorLayout.js";

type LayoutGraphLike = {
  nodes: ReadonlyArray<{ id: string; name?: string }>;
  edges: ReadonlyArray<{ from: string; to: string }>;
};

type Point = { x: number; y: number };
type PlacedRect = { x: number; y: number; w: number };

const STEP_GAP_X = 64;
const CLEAR_GAP_X = 32;
const PITCH_Y = 120;
const CLEAR_Y = 86;
const GRID = 16;
const MIN_COORD = 24;

function snap(value: number): number {
  return Math.max(MIN_COORD, Math.round(value / GRID) * GRID);
}

function averagePoint(points: readonly Point[]): Point {
  let sumX = 0;
  let sumY = 0;
  for (const point of points) {
    sumX += point.x;
    sumY += point.y;
  }
  return {
    x: sumX / points.length,
    y: sumY / points.length,
  };
}

function collides(
  candidate: PlacedRect,
  placed: readonly PlacedRect[],
): boolean {
  for (const existing of placed) {
    if (
      candidate.x < existing.x + existing.w + CLEAR_GAP_X &&
      candidate.x + candidate.w + CLEAR_GAP_X > existing.x &&
      Math.abs(existing.y - candidate.y) < CLEAR_Y
    ) {
      return true;
    }
  }
  return false;
}

function findFreeSlot(
  anchor: Point,
  width: number,
  placed: readonly PlacedRect[],
): Point {
  const baseX = snap(anchor.x);
  const baseY = snap(anchor.y);
  const stepX = width + STEP_GAP_X;
  const ySteps = [0, 1, -1, 2, -2, 3, -3, 4, -4];
  const xSteps = [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, 6];

  for (const dx of xSteps) {
    for (const dy of ySteps) {
      const candidate: PlacedRect = {
        x: snap(baseX + dx * stepX),
        y: snap(baseY + dy * PITCH_Y),
        w: width,
      };
      if (!collides(candidate, placed)) {
        return { x: candidate.x, y: candidate.y };
      }
    }
  }

  let maxRight = MIN_COORD;
  for (const rect of placed) {
    const right = rect.x + rect.w;
    if (right > maxRight) maxRight = right;
  }
  return {
    x: placed.length > 0 ? snap(maxRight + STEP_GAP_X) : MIN_COORD,
    y: baseY,
  };
}

/**
 * Preserves exact coordinates for every node that already existed on canvas
 * (preferring stored manual coordinates, falling back to live rendered rects)
 * and places only newly introduced node IDs near their connected neighbors
 * without overlapping occupied nodes.
 */
export function mergeLayoutPreservingManual(
  prevLayout: NodeLayoutMap | undefined,
  nextConfig: LayoutGraphLike,
  currentRects?: NodeLayoutMap,
): NodeLayoutMap | undefined {
  const base: NodeLayoutMap = {};
  if (currentRects) {
    for (const [id, pos] of Object.entries(currentRects)) {
      if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        base[id] = { x: pos.x, y: pos.y };
      }
    }
  }
  if (prevLayout) {
    for (const [id, pos] of Object.entries(prevLayout)) {
      if (Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        base[id] = { x: pos.x, y: pos.y };
      }
    }
  }

  if (Object.keys(base).length === 0) {
    return undefined;
  }

  const widthOf = new Map(
    nextConfig.nodes.map((node) => [node.id, measureFsmNodeWidth(node)]),
  );
  const next: NodeLayoutMap = {};
  const placed: PlacedRect[] = [];
  const pending: string[] = [];

  for (const node of nextConfig.nodes) {
    const existing = base[node.id];
    if (existing) {
      const copy = { x: existing.x, y: existing.y };
      next[node.id] = copy;
      placed.push({ ...copy, w: widthOf.get(node.id) ?? FSM_NODE_W });
    } else {
      pending.push(node.id);
    }
  }

  if (pending.length === 0) {
    return next;
  }

  let remaining = pending;
  while (remaining.length > 0) {
    const deferred: string[] = [];
    let placedInPass = false;

    for (const id of remaining) {
      const nodeW = widthOf.get(id) ?? FSM_NODE_W;
      const preds: PlacedRect[] = [];
      const succs: PlacedRect[] = [];
      for (const edge of nextConfig.edges) {
        if (edge.to === id && edge.from !== id && next[edge.from]) {
          preds.push({
            ...next[edge.from]!,
            w: widthOf.get(edge.from) ?? FSM_NODE_W,
          });
        }
        if (edge.from === id && edge.to !== id && next[edge.to]) {
          succs.push({
            ...next[edge.to]!,
            w: widthOf.get(edge.to) ?? FSM_NODE_W,
          });
        }
      }

      if (preds.length === 0 && succs.length === 0) {
        deferred.push(id);
        continue;
      }

      let anchor: Point;
      if (preds.length > 0 && succs.length > 0) {
        const predAvg = averagePoint(preds);
        const succAvg = averagePoint(succs);
        const predRightAvg =
          preds.reduce((sum, p) => sum + p.x + p.w, 0) / preds.length;
        const succRightAvg =
          succs.reduce((sum, p) => sum + p.x + p.w, 0) / succs.length;
        const leftToRight = predAvg.x <= succAvg.x;
        const gap = leftToRight
          ? succAvg.x - predRightAvg
          : predAvg.x - succRightAvg;
        const midX = leftToRight
          ? predRightAvg + (gap - nodeW) / 2
          : succRightAvg + (gap - nodeW) / 2;
        const midY = (predAvg.y + succAvg.y) / 2;
        if (gap >= nodeW + CLEAR_GAP_X * 2) {
          anchor = { x: midX, y: midY };
        } else {
          const aboveY = Math.min(predAvg.y, succAvg.y) - PITCH_Y;
          anchor = {
            x: midX,
            y:
              aboveY >= MIN_COORD
                ? aboveY
                : Math.max(predAvg.y, succAvg.y) + PITCH_Y,
          };
        }
      } else if (preds.length > 0) {
        const predMaxRight = Math.max(...preds.map((p) => p.x + p.w));
        anchor = { x: predMaxRight + STEP_GAP_X, y: averagePoint(preds).y };
      } else {
        const succMinLeft = Math.min(...succs.map((p) => p.x));
        anchor = {
          x: succMinLeft - nodeW - STEP_GAP_X,
          y: averagePoint(succs).y,
        };
      }

      const slot = findFreeSlot(anchor, nodeW, placed);
      next[id] = slot;
      placed.push({ ...slot, w: nodeW });
      placedInPass = true;
    }

    if (!placedInPass) {
      const maxRight =
        placed.length > 0
          ? Math.max(...placed.map((p) => p.x + p.w))
          : MIN_COORD;
      const minY =
        placed.length > 0 ? Math.min(...placed.map((p) => p.y)) : 72;
      for (const id of deferred) {
        const nodeW = widthOf.get(id) ?? FSM_NODE_W;
        const anchor: Point = {
          x: placed.length > 0 ? maxRight + STEP_GAP_X : MIN_COORD,
          y: minY,
        };
        const slot = findFreeSlot(anchor, nodeW, placed);
        next[id] = slot;
        placed.push({ ...slot, w: nodeW });
      }
      break;
    }

    remaining = deferred;
  }

  return next;
}
