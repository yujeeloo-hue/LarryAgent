export type TurnCheckpointPort = {
  captureBefore(
    absolutePath: string,
    opts?: { trackMissingParentDirs?: boolean },
  ): Promise<void>;
  recordAfter(
    absolutePath: string,
    opts: { existed: boolean; content?: Buffer | null; movedFrom?: string },
  ): Promise<void>;
  markShellRan(): void;
  setAnchorMessageId(messageId: string): void;
  finalize(): Promise<boolean>;
};
