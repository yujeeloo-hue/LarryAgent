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
