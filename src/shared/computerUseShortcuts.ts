import type {
  ComputerShortcutRisk,
  ComputerShortcutStatus,
  ComputerShortcutSummaryItem,
  ComputerUseAccelerationStatus,
} from "./computerUseAcceleration.js";

export type {
  ComputerShortcutRisk,
  ComputerShortcutStatus,
  ComputerShortcutSummaryItem,
  ComputerUseAccelerationStatus,
};

export type ComputerUsePlatform = "windows" | "macos";

export type MouseButton = "left" | "right" | "middle";

export type ShortcutSelector = {
  name?: string;
  role?: string;
  automation_id?: string;
};

export type ComputerShortcutStep =
  | { op: "ensure_app"; app: string; window_title?: string }
  | { op: "open_url"; app: string; url: string }
  | {
      op: "click";
      app?: string;
      target?: ShortcutSelector;
      text?: string;
      index?: number;
      lang?: "zh-Hans" | "en";
      button?: MouseButton;
      clicks?: 1 | 2 | 3;
    }
  | { op: "press"; keys: string[] }
  | { op: "type"; text: string; submit?: boolean }
  | { op: "scroll"; delta_x?: number; delta_y?: number; unit?: "line" | "pixel" }
  | {
      op: "wait_for";
      until: "appears" | "disappears" | "focused" | "screen_shows";
      app?: string;
      target?: ShortcutSelector;
      text?: string;
      timeout_s?: number;
    };

export type ComputerShortcutVerify = {
  until: "appears" | "disappears" | "focused" | "screen_shows";
  app?: string;
  target?: ShortcutSelector;
  text?: string;
  timeout_s?: number;
};

export type ComputerShortcutParamSpec = {
  type: "string";
  required: boolean;
  description?: string;
};

export type ComputerShortcutRecord = {
  id: string;
  fingerprint: string;
  title: string;
  platform: ComputerUsePlatform;
  triggers: string[];
  keywords: string[];
  params: Record<string, ComputerShortcutParamSpec>;
  steps: ComputerShortcutStep[];
  verify?: ComputerShortcutVerify;
  risk: ComputerShortcutRisk;
  status: ComputerShortcutStatus;
  runs: number;
  successes: number;
  consecutiveFailures: number;
  lastRunAt?: number;
  createdAt: number;
  updatedAt: number;
};

export type ComputerShortcutTraceRecord = {
  id: string;
  sessionId: string;
  platform: ComputerUsePlatform;
  fingerprint: string;
  userPrompt: string;
  apps: string[];
  steps: ComputerShortcutStep[];
  createdAt: number;
};
