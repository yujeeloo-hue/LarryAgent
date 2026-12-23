export const BROWSER_SNAPSHOT_PART_ID = "browser_elements_snapshot";

export type BrowserPoint = { x: number; y: number };

export type BrowserElementFrame = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type BrowserElementRef = {
  table_id: string;
  id: number;
};

export type BrowserSnapshotElement = {
  id: number;
  role: string;
  name: string;
  tag: string;
  center: BrowserPoint;
  frame: BrowserElementFrame;
  value?: string;
  placeholder?: string;
  href?: string;
  checked?: boolean;
  expanded?: boolean;
  selected?: boolean;
  disabled?: boolean;
  focused?: boolean;
  protected?: boolean;
  passwordPresent?: boolean;
  frameId?: string;
  selector?: string;
};

export type BrowserCapturedScreenshot = {
  path: string;
  bytes: number;
  width: number;
  height: number;
  mimeType: "image/jpeg" | "image/png";
};

export type BrowserPageSnapshot = {
  tabId: string;
  tableId: string;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number; maxY: number };
  elements: BrowserSnapshotElement[];
  totalFound: number;
  truncated: boolean;
  textDigest: string;
  durationMs: number;
  savedAccounts?: string[];
  screenshot?: BrowserCapturedScreenshot;
};

export type BrowserBatchStep =
  | {
      action: "click";
      ref?: BrowserElementRef;
      selector?: string;
      x?: number;
      y?: number;
      button?: "left" | "right" | "middle";
      clicks?: 1 | 2 | 3;
    }
  | {
      action: "type";
      ref?: BrowserElementRef;
      selector?: string;
      text: string;
      clear?: boolean;
      submit?: boolean;
    }
  | {
      action: "press";
      key: string;
      modifiers?: Array<"cmd" | "ctrl" | "alt" | "shift" | "meta">;
    }
  | {
      action: "select";
      ref?: BrowserElementRef;
      selector?: string;
      value?: string;
      label?: string;
    }
  | {
      action: "hover";
      ref?: BrowserElementRef;
      selector?: string;
      x?: number;
      y?: number;
    }
  | {
      action: "scroll";
      ref?: BrowserElementRef;
      selector?: string;
      delta_x?: number;
      delta_y?: number;
      direction?: "up" | "down" | "top" | "bottom";
    }
  | {
      action: "wait_for";
      until: "text" | "selector" | "url_includes" | "network_idle" | "ms";
      text?: string;
      selector?: string;
      url?: string;
      ms?: number;
      timeout_s?: number;
    }
  | {
      action: "upload_file";
      ref?: BrowserElementRef;
      selector?: string;
      paths: string[];
    }
  | {
      action: "fill_login";
      account?: string;
      account_ref?: BrowserElementRef;
      account_selector?: string;
      password_ref?: BrowserElementRef;
      password_selector?: string;
      submit?: boolean;
    }
  | {
      action: "handoff";
      reason?: string;
      message: string;
      timeout_s?: number;
    };

export type BrowserBatchStepOutcome = {
  index: number;
  action: BrowserBatchStep["action"];
  ok: boolean;
  detail?: string;
  x?: number;
  y?: number;
};

export type BrowserBatchStoppedReason =
  | "completed"
  | "stopped_by_user"
  | "handoff_stopped"
  | "handoff_timeout"
  | "error"
  | "aborted";

export type BrowserBatchResult = {
  tabId: string;
  url: string;
  title: string;
  completed: BrowserBatchStepOutcome[];
  skipped: number;
  stoppedReason: BrowserBatchStoppedReason;
  error?: string;
  snapshot?: BrowserPageSnapshot;
};

export type BrowserEvalResult = {
  tabId: string;
  url: string;
  value: unknown;
  truncated?: boolean;
};
