export type MessageSequenceDiff =
  | { kind: "same" }
  | { kind: "tail"; from: number }
  | { kind: "replace" };

export function diffMessageSequences(
  prev: readonly string[],
  next: readonly string[],
): MessageSequenceDiff {
  const overlap = Math.min(prev.length, next.length);
  let from = 0;
  while (from < overlap && prev[from] === next[from]) from += 1;
  if (from === prev.length && from === next.length) return { kind: "same" };
  if (from === 0) return { kind: "replace" };
  return { kind: "tail", from };
}

export function sessionColumnSignature(input: {
  deviceId: string | null;
  deviceOnline: boolean;
  projectFilter: string | null;
  loading: boolean;
  selectedSessionId: string | null;
  canDelete: boolean;
  unreadIds?: ReadonlySet<string>;
  rows: readonly {
    id: string;
    title: string;
    status: string;
    progressText?: string | null;
    updatedAt: number;
    messageCount?: number;
    workspaceId?: string | null;
  }[];
}): string {
  return [
    input.deviceId ?? "",
    input.deviceOnline ? "on" : "off",
    input.projectFilter ?? "",
    input.loading ? "loading" : "",
    input.selectedSessionId ?? "",
    input.canDelete ? "del" : "",
    ...input.rows.map((row) => [
      row.id,
      row.title,
      row.status,
      input.unreadIds?.has(row.id) ? "unread" : "",
      row.progressText ?? "",
      row.updatedAt,
      row.messageCount ?? "",
      row.workspaceId ?? "",
    ].join("\u0001")),
  ].join("\u0002");
}
