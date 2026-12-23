import {
  DEMO_ANNOTATE_QUERY_KEY,
  DEMO_ANNOTATE_QUERY_VALUE,
  LOCAL_FILE_SCHEME,
} from "../../../shared/demoAnnotateProtocol.js";
import { LOCAL_FILE_THUMB_QUERY_KEY } from "../../../shared/localFileThumb.js";

/** Longest-edge budgets (~2x device px) for third pane thumbnail images. */
export const LOCAL_FILE_THUMB_EDGE = {
  dockPeek: 128,
  overview: 160,
  filmstrip: 192,
} as const;

export function localFileMediaUrl(
  absolutePath: string,
  options?: { annotate?: boolean; thumb?: number },
): string {
  const trimmed = absolutePath.trim();
  if (!trimmed) return "";
  let url = `${LOCAL_FILE_SCHEME}://local/?path=${encodeURIComponent(trimmed)}`;
  if (options?.annotate) {
    url += `&${DEMO_ANNOTATE_QUERY_KEY}=${DEMO_ANNOTATE_QUERY_VALUE}`;
  }
  if (typeof options?.thumb === "number" && Number.isFinite(options.thumb)) {
    // Ask the main process for a high-quality downscale; Chromium's own <img>
    // downscale aliases badly once a full-res image is squeezed to tiny thumbs.
    url += `&${LOCAL_FILE_THUMB_QUERY_KEY}=${Math.max(1, Math.round(options.thumb))}`;
  }
  return url;
}
