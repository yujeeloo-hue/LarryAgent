import {
  defaultSkillGovernance,
  type SkillConfig,
  type SkillGovernance,
  type SkillLifecycle,
  type SkillOrigin,
  type SkillStatus,
} from "../toolsConfig/types.js";

export { defaultSkillGovernance };
export type {
  SkillConfig,
  SkillGovernance,
  SkillLifecycle,
  SkillOrigin,
  SkillStatus,
};

export type SkillActor = SkillOrigin;

export type SkillWritePolicy = "direct" | "auto_owned_only";

export const AUTO_EDITABLE_ORIGINS: readonly SkillOrigin[] = [
  "reflector",
  "coco",
  "agent",
];

export function isAutoGoverned(
  skill: Pick<SkillRecord, "origin" | "governance">,
): boolean {
  return (skill.governance ?? defaultSkillGovernance(skill.origin)) === "auto";
}

export type SkillMutationContext = {
  actor: SkillActor;
  reason?: string | undefined;
  sessionId?: string | undefined;
  userMessageId?: string | undefined;
  preserveGovernance?: boolean | undefined;
};

export type SkillRecord = {
  id: string;
  name: string;
  enabled: boolean;
  description: string;
  body: string;
  path: string;
  directory: string;
  files: string[];
  origin: SkillOrigin;
  status: SkillStatus;
  lifecycle: SkillLifecycle;
  governance: SkillGovernance;
  project?: string;
  supersededBy?: string;
  supersededByName?: string;
  createdAt?: number;
  updatedAt?: number;
  createdFrom?: { sessionId: string; userMessageId?: string };
  revision: number;
};

export type SkillCatalogEntry = {
  name: string;
  description: string;
  body?: string;
  project?: string;
  workflows?: string[];
  enabled?: boolean;
  status?: SkillStatus;
  lifecycle?: SkillLifecycle;
  governance?: SkillGovernance;
  createdAt?: number;
  supersededByName?: string;
  id?: string;
};

export type SkillFileInput = {
  path: string;
  content: string;
};

export type SkillUpsertInput = {
  id?: string | undefined;
  name: string;
  description: string;
  body: string;
  enabled: boolean;
  project?: string | undefined;
  lifecycle?: SkillLifecycle | undefined;
  governance?: SkillGovernance | undefined;
  files?: SkillFileInput[] | undefined;
  removeFiles?: string[] | undefined;
};

export type SkillInstallOptions = {
  overwrite?: boolean;
  enabled?: boolean;
  name?: string | undefined;
};

export type SkillInstallResult = {
  installed: SkillRecord[];
  overwritten: string[];
};

export type SkillInstallConflict = {
  conflict: true;
  token: string;
  message: string;
};

export type SkillRevisionMeta = {
  revision: number;
  name: string;
  description: string;
  savedAt: number;
  replacedBy: {
    actor: SkillActor;
    reason?: string;
    sessionId?: string;
  };
};

export type SkillRevisionEntry = SkillRevisionMeta & { current: boolean };

export type SkillRevisionContent = {
  revision: number;
  name: string;
  description: string;
  body: string;
  skillMd: string;
  files: string[];
};
