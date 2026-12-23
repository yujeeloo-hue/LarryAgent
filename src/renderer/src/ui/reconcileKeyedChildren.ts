export interface ReconcileEmptyOptions<E extends Element = HTMLElement> {
  /** Key identifying the empty state (e.g. the empty message text). Re-used without rebuild when unchanged. */
  key?: string;
  create: () => E;
  update?: (el: E) => void;
}

export interface ReconcileKeyedOptions<T, E extends Element = HTMLElement> {
  /** Stable unique key for each item. */
  key: (item: T, index: number) => string;
  /** Create a brand new DOM element for a newly-appearing key. */
  create: (item: T, index: number) => E;
  /** Patch an existing DOM element in place when its key is already mounted. */
  update?: (el: E, item: T, index: number) => void;
  /**
   * Optional content signature for an item. When provided and identical to the
   * last rendered signature for the same key, `update` is skipped completely.
   */
  signature?: (item: T, index: number) => string;
  /** Called immediately before a keyed element is removed from the container. */
  onRemove?: (el: E, key: string) => void;
  /** Optional empty-state element descriptor rendered when `items.length === 0`. */
  empty?: ReconcileEmptyOptions<Element> | (() => Element | null);
  /**
   * Remove any untracked DOM children currently inside `container` (default: true).
   * Set to `false` only if `container` intentionally holds unmanaged static siblings.
   */
  pruneUntracked?: boolean;
}

export interface ReconcileResult {
  created: number;
  updated: number;
  skipped: number;
  removed: number;
  moved: number;
}

interface TrackedEntry {
  el: Element;
  hasSig: boolean;
  sig: string;
}

interface ContainerState {
  entries: Map<string, TrackedEntry>;
  emptyEl: Element | null;
  emptyKey: string | undefined;
}

const containerStates = new WeakMap<ParentNode, ContainerState>();

function getContainerState(container: ParentNode): ContainerState {
  let state = containerStates.get(container);
  if (!state) {
    state = {
      entries: new Map(),
      emptyEl: null,
      emptyKey: undefined,
    };
    containerStates.set(container, state);
  }
  return state;
}

/**
 * Dispose and forget all keyed children tracked for `container`.
 * Useful in `destroy()`/`dispose()` methods when rows hold observers or sub-views.
 */
export function clearKeyedChildren<E extends Element = HTMLElement>(
  container: ParentNode,
  onRemove?: (el: E, key: string) => void,
): void {
  const state = containerStates.get(container);
  if (state) {
    for (const [k, entry] of state.entries) {
      onRemove?.(entry.el as E, k);
      entry.el.remove();
    }
    state.entries.clear();
    state.emptyEl?.remove();
    state.emptyEl = null;
    state.emptyKey = undefined;
  }
}

/**
 * Reconcile a parent DOM container's children against a keyed data list without
 * tearing down unchanged elements. Preserves DOM identity, focus, scroll state,
 * CSS transitions, and embedded sub-views/iframes.
 */
export function reconcileKeyedChildren<T, E extends Element = HTMLElement>(
  container: ParentNode,
  items: readonly T[],
  options: ReconcileKeyedOptions<T, E>,
): ReconcileResult {
  const state = getContainerState(container);
  const result: ReconcileResult = {
    created: 0,
    updated: 0,
    skipped: 0,
    removed: 0,
    moved: 0,
  };
  const pruneUntracked = options.pruneUntracked !== false;

  if (items.length === 0) {
    for (const [k, entry] of state.entries) {
      options.onRemove?.(entry.el as E, k);
      entry.el.remove();
      result.removed += 1;
    }
    state.entries.clear();

    if (pruneUntracked) {
      for (const child of Array.from(container.children)) {
        if (child !== state.emptyEl) {
          child.remove();
        }
      }
    }

    if (options.empty) {
      if (typeof options.empty === "function") {
        if (!state.emptyEl || state.emptyEl.parentNode !== container) {
          const el = options.empty();
          state.emptyEl = el;
          state.emptyKey = undefined;
          if (el) container.append(el);
        }
      } else {
        const nextKey = options.empty.key;
        const canReuse =
          state.emptyEl !== null &&
          state.emptyEl.parentNode === container &&
          (nextKey === undefined || nextKey === state.emptyKey);
        if (canReuse) {
          options.empty.update?.(state.emptyEl!);
        } else {
          state.emptyEl?.remove();
          const el = options.empty.create();
          state.emptyEl = el;
          state.emptyKey = nextKey;
          container.append(el);
        }
      }
    } else if (state.emptyEl) {
      state.emptyEl.remove();
      state.emptyEl = null;
      state.emptyKey = undefined;
    }
    return result;
  }

  if (state.emptyEl) {
    state.emptyEl.remove();
    state.emptyEl = null;
    state.emptyKey = undefined;
  }

  // Disambiguate duplicate keys defensively so no item is silently dropped.
  const nextKeys: string[] = [];
  const nextKeySet = new Set<string>();
  const keyCounts = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const rawKey = options.key(items[i]!, i);
    let effectiveKey = rawKey;
    if (nextKeySet.has(effectiveKey)) {
      let n = keyCounts.get(rawKey) ?? 1;
      while (nextKeySet.has(`${rawKey}\u0000#${n}`)) n += 1;
      keyCounts.set(rawKey, n + 1);
      effectiveKey = `${rawKey}\u0000#${n}`;
    }
    nextKeys.push(effectiveKey);
    nextKeySet.add(effectiveKey);
  }

  // Remove stale keyed elements first so remaining elements stay in-place without unnecessary insertBefore moves.
  for (const [k, entry] of state.entries) {
    if (!nextKeySet.has(k)) {
      options.onRemove?.(entry.el as E, k);
      entry.el.remove();
      state.entries.delete(k);
      result.removed += 1;
    }
  }

  const keptElements = new Set<Element>();
  for (const entry of state.entries.values()) {
    keptElements.add(entry.el);
  }
  if (pruneUntracked) {
    for (const child of Array.from(container.children)) {
      if (!keptElements.has(child)) {
        child.remove();
      }
    }
  }

  // Create or patch entries and align DOM order with minimal mutations.
  const orderedEls: Element[] = new Array(items.length);
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const k = nextKeys[i]!;
    const hasSig = options.signature !== undefined;
    const sig = hasSig ? options.signature!(item, i) : "";
    const existing = state.entries.get(k);
    if (!existing) {
      const el = options.create(item, i);
      state.entries.set(k, { el, hasSig, sig });
      orderedEls[i] = el;
      result.created += 1;
    } else {
      if (hasSig && existing.hasSig && existing.sig === sig) {
        result.skipped += 1;
      } else {
        options.update?.(existing.el as E, item, i);
        existing.hasSig = hasSig;
        existing.sig = sig;
        result.updated += 1;
      }
      orderedEls[i] = existing.el;
    }
  }

  // Place elements in order, moving only when actual position differs.
  let cursor: Element | null = container.firstElementChild;
  if (!pruneUntracked) {
    // Advance past any unmanaged leading siblings.
    const managedSet = new Set<Element>(orderedEls);
    while (cursor && !managedSet.has(cursor)) {
      cursor = cursor.nextElementSibling;
    }
  }

  for (let i = 0; i < orderedEls.length; i += 1) {
    const target = orderedEls[i]!;
    if (cursor === target) {
      cursor = cursor.nextElementSibling;
      continue;
    }
    const wasConnectedHere = target.parentNode === container;
    container.insertBefore(target, cursor);
    if (wasConnectedHere) {
      result.moved += 1;
    }
  }

  return result;
}
