import type { Message } from "../../../session/types.js";
import type { UserAskRequestPayload } from "../../ipcTypes.js";
import type { FsmGraphLibraryRecord } from "../graphLibrary/types.js";
import type { GraphValidation } from "./diagnostics.js";

export type FsmEditorAiDiff = {
  addedNodeIds: string[];
  removedNodeIds: string[];
  addedEdges: string[];
  removedEdges: string[];
  netNodes: number;
  netEdges: number;
};

export type FsmEditorAiEditRequest = {
  editorSessionId: string;
  graphId: string;
  record: FsmGraphLibraryRecord;
  prompt: string;
  providerId?: string;
  selectedNodeId?: string | null;
};

export type FsmEditorAiEditResult =
  | {
      status: "ok";
      changed: boolean;
      record: FsmGraphLibraryRecord;
      validation: GraphValidation;
      summary: string;
      diff: FsmEditorAiDiff;
    }
  | {
      status: "cancelled";
    };

export type FsmEditorAiTraceStatus = "idle" | "running" | "error" | "cancelled";

export type FsmEditorAiTranscript = {
  status: FsmEditorAiTraceStatus;
  messages: Message[];
  progressText?: string;
  pendingAsks?: UserAskRequestPayload[];
};

export type FsmEditorAiStreamPayload =
  | {
      editorSessionId: string;
      kind: "delta";
      channel: "text" | "reasoning";
      text: string;
    }
  | {
      editorSessionId: string;
      kind: "snapshot";
      status: FsmEditorAiTraceStatus;
      messages: Message[];
      progressText?: string;
      pendingAsks?: UserAskRequestPayload[];
    };
