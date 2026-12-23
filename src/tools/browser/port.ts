import type {
  BrowserNavigateAction,
  BrowserSessionState,
  BrowserTabSummary,
} from "../../shared/browser.js";
import type { UserAskAnswer, UserAskRequestInput } from "../types.js";
import type {
  BrowserBatchResult,
  BrowserBatchStep,
  BrowserEvalResult,
  BrowserPageSnapshot,
} from "./types.js";

export type BrowserBatchExecutionOptions = {
  signal?: AbortSignal;
  requestUserAsk?: (input: UserAskRequestInput) => Promise<UserAskAnswer | null>;
  onProgress?: (text: string) => void;
};

export interface BrowserToolPort {
  listTabs(sessionId: string): BrowserSessionState;
  openTab(
    sessionId: string,
    input: { url?: string; activate?: boolean; revealPane?: boolean },
  ): Promise<BrowserTabSummary>;
  switchTab(sessionId: string, tabId: string): Promise<BrowserTabSummary>;
  closeTab(
    sessionId: string,
    tabId: string,
  ): Promise<{ closed: boolean; activeTabId: string | null }>;
  navigate(
    sessionId: string,
    input: {
      tabId?: string;
      action: BrowserNavigateAction;
      url?: string;
      timeoutMs?: number;
      includeScreenshot?: boolean;
      maxElements?: number;
    },
    signal?: AbortSignal,
  ): Promise<{
    tab: BrowserTabSummary;
    snapshot: BrowserPageSnapshot;
    stoppedByUser?: boolean;
  }>;
  snapshot(
    sessionId: string,
    input: {
      tabId?: string;
      includeScreenshot?: boolean;
      maxElements?: number;
      maxTextChars?: number;
    },
    signal?: AbortSignal,
  ): Promise<BrowserPageSnapshot>;
  runBatch(
    sessionId: string,
    input: {
      tabId?: string;
      steps: BrowserBatchStep[];
      includeScreenshot?: boolean;
      maxElements?: number;
    },
    options: BrowserBatchExecutionOptions,
  ): Promise<BrowserBatchResult>;
  evalScript(
    sessionId: string,
    input: {
      tabId?: string;
      expression: string;
      timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<BrowserEvalResult>;
  releaseControlForSession(sessionId: string): void;
  formatSessionContextNote(sessionId: string): string | null;
}
