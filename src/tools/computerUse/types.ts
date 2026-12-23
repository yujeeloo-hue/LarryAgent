import type {
  ComputerUsePlatform,
  MouseButton,
} from "../../shared/computerUseShortcuts.js";

export type { ComputerUsePlatform, MouseButton };

export type Point = { x: number; y: number };

export type Rect = { x: number; y: number; width: number; height: number };

export type ScreenInfo = Rect & {
  id: number;
  is_main: boolean;
  scale: number;
  pixels_wide: number;
  pixels_high: number;
};

export type PermissionStatus = {
  accessibility: boolean;
  screen_capture: boolean;
  hints: string[];
};

export type AppInfo = { pid: number; name: string; bundle_id: string };

export type WindowSummary = Rect & {
  title: string;
  active: boolean;
  minimized?: boolean;
};

export type UiElement = {
  role: string;
  name: string;
  frame: Rect | null;
  center?: Point;
  automation_id?: string;
  enabled?: boolean;
  protected?: boolean;
  password_present?: true;
  ref_id?: number;
};

export type AxElementRef = {
  table_id: string;
  id: number;
};

export type AxSnapshotElement = {
  id: number;
  role: string;
  name: string;
  center: Point;
  frame: Rect;
  value?: string;
  automation_id?: string;
  enabled?: boolean;
  focused?: boolean;
  protected?: boolean;
  password_present?: true;
};

export type AxWindowSnapshot = {
  single_window: boolean;
  table_id?: string;
  pid: number;
  window_id?: string;
  window_title?: string;
  window_frame?: Rect;
  elements: AxSnapshotElement[];
  total_found: number;
  visited: number;
  truncated: boolean;
  duration_ms: number;
};

export type AxActRefResult = {
  acted: "press" | "focus" | "type";
  ref_id: number;
  table_id: string;
  clicked?: Point;
  center: Point;
  clicks?: number;
  typed?: string;
  submitted?: boolean;
  needs_submit_key?: boolean;
  fallback_required?: boolean;
  target: UiElement;
  delivery: Record<string, unknown>;
};

export type WaitChangeResult = {
  changed: boolean;
  waited_ms: number;
  frame_seq: number;
  changed_rect?: Rect;
};

export type DiffRegionResult = {
  changed: boolean;
  latest_seq: number;
};

export type OcrRegionResult = {
  width: number;
  height: number;
  rect: Rect;
  language: string;
  lines: OcrLine[];
  frame_seq?: number;
  capture_ms?: number;
  ocr_ms?: number;
  source?: string;
};

export type BatchDesktopState = {
  pid: number | null;
  window: { id: string; title: string; frame: Rect } | null;
  modal: boolean;
  focused?: { role: string; name: string; automation_id?: string; protected: boolean; password_present?: true };
  hit_window_id?: string;
};

export type OcrBox = Rect & { text: string };

export type OcrLine = OcrBox & { words?: OcrBox[] };

export type ScreenLine = { text: string; frame: Rect; center: Point };

export type FrontWindow = { pid: number; title: string; frame: Rect; windowId?: string };

export type CaptureResult = {
  path: string;
  width: number;
  height: number;
  /** Captured area in global screen coordinates. */
  rect: Rect;
  source_width?: number;
  source_height?: number;
  bytes?: number;
  format?: "jpeg" | "png";
  frame_seq?: number;
  capture_ms?: number;
  source?: string;
  changed_rect?: Rect;
};

export const PLATFORM_COORDINATES: Record<ComputerUsePlatform, string> = {
  macos: "global screen points (top-left of the main display is 0,0)",
  windows: "global physical pixels of the virtual desktop (DPI-aware; secondary displays may be negative)",
};
