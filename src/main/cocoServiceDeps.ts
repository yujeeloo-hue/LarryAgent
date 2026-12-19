import type { CocoContext, CocoEngine } from "../coco/engine.js";
import type { CocoProjectLockManager } from "../coco/projectLock.js";
import type { CocoRepository } from "../coco/repository.js";
import type { CocoToolRuntime } from "../coco/toolRuntime.js";
import type { CocoSchedule, CocoSettings } from "../coco/types.js";
import type { CocoTeammateStore } from "./cocoTeammates.js";
import type { SessionStore } from "./sessionRuntime.js";

export type CocoServiceDeps = {
  root: string;
  store: SessionStore;
  repository: CocoRepository;
  tools: CocoToolRuntime;
  teammates?: CocoTeammateStore;
  cocoName?(): string;
  projectLocks?: CocoProjectLockManager;
  onChanged?(): void;
  alive(): boolean;
  engine(): CocoEngine;
  context(settings: CocoSettings, schedule?: CocoSchedule): CocoContext;
};

export type CocoUsageFn = (tokens: number, estimated: boolean, id: string) => void;
