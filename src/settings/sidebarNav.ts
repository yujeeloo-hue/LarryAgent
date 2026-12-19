export const DEFAULT_SIDEBAR_NAV_ORDER = [
  "new-task",
  "loop",
  "tools",
  "skills",
  "graphs",
] as const;

export type SidebarNavItemId = (typeof DEFAULT_SIDEBAR_NAV_ORDER)[number];

export type SidebarNavConfig = {
  order: SidebarNavItemId[];
  hidden: SidebarNavItemId[];
};

const VALID_IDS = new Set<string>(DEFAULT_SIDEBAR_NAV_ORDER);

function isSidebarNavItemId(value: unknown): value is SidebarNavItemId {
  return typeof value === "string" && VALID_IDS.has(value);
}

export function defaultSidebarNavConfig(): SidebarNavConfig {
  return {
    order: [...DEFAULT_SIDEBAR_NAV_ORDER],
    hidden: [],
  };
}

export function normalizeSidebarNavConfig(input: unknown): SidebarNavConfig {
  const raw =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};

  const order: SidebarNavItemId[] = [];
  const seenOrder = new Set<SidebarNavItemId>();
  if (Array.isArray(raw.order)) {
    for (const item of raw.order) {
      if (isSidebarNavItemId(item) && !seenOrder.has(item)) {
        seenOrder.add(item);
        order.push(item);
      }
    }
  }
  for (const id of DEFAULT_SIDEBAR_NAV_ORDER) {
    if (!seenOrder.has(id)) {
      seenOrder.add(id);
      order.push(id);
    }
  }

  const hidden: SidebarNavItemId[] = [];
  const seenHidden = new Set<SidebarNavItemId>();
  if (Array.isArray(raw.hidden)) {
    for (const item of raw.hidden) {
      if (isSidebarNavItemId(item) && !seenHidden.has(item)) {
        seenHidden.add(item);
        hidden.push(item);
      }
    }
  }

  // Always keep at least one navigation item visible.
  if (hidden.length >= order.length && order.length > 0) {
    const first = order[0]!;
    const idx = hidden.indexOf(first);
    if (idx >= 0) hidden.splice(idx, 1);
  }

  return { order, hidden };
}

export function isDefaultSidebarNavConfig(config: SidebarNavConfig): boolean {
  if (config.hidden.length > 0) return false;
  if (config.order.length !== DEFAULT_SIDEBAR_NAV_ORDER.length) return false;
  return config.order.every((id, i) => id === DEFAULT_SIDEBAR_NAV_ORDER[i]);
}
