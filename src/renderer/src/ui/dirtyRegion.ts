export interface SectionRendererOptions<T> {
  /** Return a deterministic string signature for `data`. Identical consecutive signatures skip `render`. */
  signature: (data: T) => string;
  render: (data: T) => void;
}

export interface SectionRenderer<T> {
  /** Render only when `signature(data)` differs from the last rendered signature (or `force` is true). */
  update(data: T, force?: boolean): boolean;
  /** Forget the last rendered signature so the next `update()` will render. */
  reset(): void;
  /** Last rendered signature, or null if not yet rendered / reset. */
  lastSignature(): string | null;
}

/**
 * Signature-guarded renderer for an independent UI section.
 * Prevents heavy or unrelated sections from repainting when their slice of state did not change.
 */
export function createSectionRenderer<T>(
  options: SectionRendererOptions<T>,
): SectionRenderer<T> {
  let lastSig: string | null = null;
  return {
    update(data: T, force = false): boolean {
      const sig = options.signature(data);
      if (!force && sig === lastSig) return false;
      lastSig = sig;
      options.render(data);
      return true;
    },
    reset(): void {
      lastSig = null;
    },
    lastSignature(): string | null {
      return lastSig;
    },
  };
}

export interface DirtyRegionOptions<T> {
  /** Whether the region starts visible (default: true). */
  visible?: boolean;
  /** Optional content signature; if unchanged since the last paint, `invalidate` is a no-op. */
  signature?: (data: T) => string;
  /** Actual DOM update callback, only invoked while visible (or on forced flush). */
  render: (data: T) => void;
}

export interface DirtyRegion<T> {
  /**
   * Supply updated data. Paints immediately if currently visible and data changed;
   * otherwise stashes the latest data and marks dirty until `setVisible(true)`.
   */
  invalidate(data: T, options?: { force?: boolean }): boolean;
  /** Update visibility; if becoming visible with pending dirty data, flushes immediately. */
  setVisible(visible: boolean): boolean;
  /** Manually flush pending dirty data (requires visible unless `force` is true). */
  flush(force?: boolean): boolean;
  isVisible(): boolean;
  isDirty(): boolean;
  /** Clear pending data and last rendered signature. */
  reset(): void;
}

/**
 * Visibility-gated lazy region controller.
 * Avoids tearing down DOM or firing IPC loads for collapsed panes and hidden tabs.
 */
export function createDirtyRegion<T>(
  options: DirtyRegionOptions<T>,
): DirtyRegion<T> {
  let visible = options.visible !== false;
  let dirty = false;
  let hasData = false;
  let latestData!: T;
  let hasRenderedSig = false;
  let renderedSig = "";

  const paint = (force: boolean): boolean => {
    if (!hasData) return false;
    if (options.signature) {
      const sig = options.signature(latestData);
      if (!force && hasRenderedSig && sig === renderedSig) {
        dirty = false;
        return false;
      }
      renderedSig = sig;
      hasRenderedSig = true;
    }
    dirty = false;
    options.render(latestData);
    return true;
  };

  return {
    invalidate(data: T, opts?: { force?: boolean }): boolean {
      const force = opts?.force === true;
      latestData = data;
      hasData = true;
      if (!force && options.signature && hasRenderedSig) {
        if (options.signature(data) === renderedSig) {
          dirty = false;
          return false;
        }
      }
      if (!visible) {
        dirty = true;
        return false;
      }
      return paint(force);
    },
    setVisible(nextVisible: boolean): boolean {
      if (visible === nextVisible) return false;
      visible = nextVisible;
      if (visible && dirty) {
        return paint(false);
      }
      return false;
    },
    flush(force = false): boolean {
      if (!hasData) return false;
      if (!force && (!visible || !dirty)) return false;
      return paint(force);
    },
    isVisible(): boolean {
      return visible;
    },
    isDirty(): boolean {
      return dirty;
    },
    reset(): void {
      dirty = false;
      hasData = false;
      hasRenderedSig = false;
      renderedSig = "";
    },
  };
}
