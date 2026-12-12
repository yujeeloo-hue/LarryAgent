import type { SessionDatabase } from "../session/db/openDb.js";
import type { TurnCheckpointChangedEvent } from "../shared/turnCheckpoints.js";
import type { TurnCheckpointPort } from "../tools/turnCheckpointPort.js";
import { turnCheckpointBlobRoot } from "./blobStore.js";
import { createTurnCheckpointRecorder } from "./recorder.js";

export type TurnCheckpointRuntimeConfig = {
  db: SessionDatabase;
  blobRoot: string;
  onChanged?: (event: TurnCheckpointChangedEvent) => void;
};

let activeConfig: TurnCheckpointRuntimeConfig | null = null;

export function configureTurnCheckpoints(input: {
  db: SessionDatabase;
  appDataRoot: string;
  onChanged?: (event: TurnCheckpointChangedEvent) => void;
}): void {
  activeConfig = {
    db: input.db,
    blobRoot: turnCheckpointBlobRoot(input.appDataRoot),
    ...(input.onChanged ? { onChanged: input.onChanged } : {}),
  };
}

export function getTurnCheckpointConfig(): TurnCheckpointRuntimeConfig | null {
  return activeConfig;
}

export function createConfiguredTurnCheckpointRecorder(
  sessionId: string,
  anchorMessageId?: string | null,
): TurnCheckpointPort | undefined {
  if (!activeConfig) return undefined;
  return createTurnCheckpointRecorder({
    db: activeConfig.db,
    blobRoot: activeConfig.blobRoot,
    sessionId,
    anchorMessageId: anchorMessageId ?? null,
    ...(activeConfig.onChanged ? { onChanged: activeConfig.onChanged } : {}),
  });
}
