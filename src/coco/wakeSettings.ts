export const COCO_WAKE_EVENTS = [
  "work_status",
  "workspace_added",
  "workspace_removed",
  "project_memory",
  "project_worklog",
  "vcs",
  "skill_library",
  "idle_greeting",
  "visit",
] as const;

export type CocoWakeEvent = (typeof COCO_WAKE_EVENTS)[number];
export type CocoWakeSettings = Partial<Record<CocoWakeEvent, boolean>>;

export type CocoPluginWakeSecurityMode = "strict" | "high_risk";

export type CocoPluginWakeRule = {
  enabled: boolean;
  securityMode: CocoPluginWakeSecurityMode;
};

export type CocoPluginWakeRules = Record<string, CocoPluginWakeRule>;

export function isPluginWakeEnabled(
  rules: CocoPluginWakeRules | undefined,
  pluginDir: string,
): boolean {
  return rules?.[pluginDir]?.enabled === true;
}

export function resolvePluginWakeSecurityMode(
  rules: CocoPluginWakeRules | undefined,
  pluginDir: string,
): CocoPluginWakeSecurityMode {
  return rules?.[pluginDir]?.securityMode === "high_risk" ? "high_risk" : "strict";
}
