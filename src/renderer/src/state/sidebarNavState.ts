import {
  defaultSidebarNavConfig,
  normalizeSidebarNavConfig,
  type SidebarNavConfig,
} from "../../../settings/sidebarNav.js";

type Listener = (config: SidebarNavConfig) => void;

let current: SidebarNavConfig = defaultSidebarNavConfig();
const listeners = new Set<Listener>();

function cloneConfig(config: SidebarNavConfig): SidebarNavConfig {
  return {
    order: [...config.order],
    hidden: [...config.hidden],
  };
}

export function getSidebarNavConfig(): SidebarNavConfig {
  return cloneConfig(current);
}

export function setSidebarNavConfig(next: unknown): SidebarNavConfig {
  current = normalizeSidebarNavConfig(next);
  const snapshot = cloneConfig(current);
  for (const listener of listeners) {
    listener(cloneConfig(snapshot));
  }
  return snapshot;
}

export function subscribeSidebarNavConfig(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
