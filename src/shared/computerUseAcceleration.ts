export type ComputerShortcutPlatform = "macos" | "windows";

export type ComputerShortcutRisk = "safe" | "consequential";

export type ComputerShortcutStatus = "active" | "stale" | "disabled";

export type ComputerShortcutSummaryItem = {
  id: string;
  title: string;
  platform: ComputerShortcutPlatform;
  triggers: string[];
  risk: ComputerShortcutRisk;
  status: ComputerShortcutStatus;
  runs: number;
  successes: number;
  consecutiveFailures: number;
  lastRunAt?: number;
  updatedAt: number;
};

export type ComputerUseAccelerationStatus = {
  shortcuts: {
    enabled: boolean;
    activeCount: number;
    staleCount: number;
    traceCount: number;
    totalRuns: number;
    totalSuccesses: number;
    items: ComputerShortcutSummaryItem[];
  };
};

export type ClearComputerUseShortcutsResult = {
  clearedShortcuts: number;
  clearedTraces: number;
  status: ComputerUseAccelerationStatus;
};

export type DeleteComputerUseShortcutResult = {
  removed: boolean;
  status: ComputerUseAccelerationStatus;
};
