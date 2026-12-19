export const LOCAL_FILE_THUMB_QUERY_KEY = "thumb";
export const LOCAL_FILE_THUMB_MIN_EDGE = 16;
export const LOCAL_FILE_THUMB_MAX_EDGE = 512;

/** Longest-edge pixel budget for thumbnails served through the local file protocol. */
export function parseLocalFileThumbEdge(raw: string | null): number | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const edge = Number(trimmed);
  if (!Number.isFinite(edge) || edge <= 0) return null;
  return Math.min(
    LOCAL_FILE_THUMB_MAX_EDGE,
    Math.max(LOCAL_FILE_THUMB_MIN_EDGE, Math.round(edge)),
  );
}
