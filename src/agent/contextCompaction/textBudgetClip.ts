import { estimateTokensFromText } from "../estimateTokens.js";

const SCAN_CHUNK_CHARS = 4_096;

function safeSliceBoundary(text: string, index: number): number {
  if (index <= 0 || index >= text.length) return Math.max(0, Math.min(text.length, index));
  const prev = text.charCodeAt(index - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) {
    return Math.min(text.length, index + 1);
  }
  return index;
}

/**
 * Finds the longest prefix of `text` whose BPE token count is <= `maxTokens`.
 * Scans incrementally in 4KB chunks and binary-searches only the single boundary chunk
 * so even multi-hundred-KB CJK or minified JSON inputs complete in milliseconds.
 */
export function takePrefixWithinTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || text.length === 0) return "";
  if (text.length <= SCAN_CHUNK_CHARS * 2 && estimateTokensFromText(text) <= maxTokens) {
    return text;
  }

  let accChars = 0;
  let accTokens = 0;
  while (accChars < text.length) {
    const nextEnd = safeSliceBoundary(text, Math.min(text.length, accChars + SCAN_CHUNK_CHARS));
    const chunkTokens = estimateTokensFromText(text.slice(accChars, nextEnd));
    if (accTokens + chunkTokens > maxTokens) {
      const remaining = Math.max(0, maxTokens - accTokens);
      let low = 0;
      let high = nextEnd - accChars;
      const chunk = text.slice(accChars, nextEnd);
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (estimateTokensFromText(chunk.slice(0, mid)) <= remaining) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      accChars = safeSliceBoundary(text, accChars + low);
      break;
    }
    accTokens += chunkTokens;
    accChars = nextEnd;
  }

  let prefix = text.slice(0, accChars);
  while (prefix.length > 0 && estimateTokensFromText(prefix) > maxTokens) {
    prefix = prefix.slice(0, Math.floor(prefix.length * 0.92));
  }
  return prefix;
}

/**
 * Finds the longest suffix of `text` whose BPE token count is <= `maxTokens`.
 */
export function takeSuffixWithinTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || text.length === 0) return "";
  if (text.length <= SCAN_CHUNK_CHARS * 2 && estimateTokensFromText(text) <= maxTokens) {
    return text;
  }

  let start = text.length;
  let accTokens = 0;
  while (start > 0) {
    const nextStart = safeSliceBoundary(text, Math.max(0, start - SCAN_CHUNK_CHARS));
    const chunk = text.slice(nextStart, start);
    const chunkTokens = estimateTokensFromText(chunk);
    if (accTokens + chunkTokens > maxTokens) {
      const remaining = Math.max(0, maxTokens - accTokens);
      let low = 0;
      let high = chunk.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (estimateTokensFromText(chunk.slice(chunk.length - mid)) <= remaining) {
          low = mid;
        } else {
          high = mid - 1;
        }
      }
      start = safeSliceBoundary(text, start - low);
      break;
    }
    accTokens += chunkTokens;
    start = nextStart;
  }

  let suffix = text.slice(start);
  while (suffix.length > 0 && estimateTokensFromText(suffix) > maxTokens) {
    suffix = suffix.slice(Math.ceil(suffix.length * 0.08));
  }
  return suffix;
}

/**
 * Clip `text` strictly within `maxTokens`, preserving head and tail portions around `marker`.
 * Returns the original `text` unchanged when it already fits.
 */
export function clipHeadTailWithinTokens(
  text: string,
  maxTokens: number,
  options?: {
    headRatio?: number;
    tailRatio?: number;
    marker?: string | ((omittedChars: number) => string);
  },
): { text: string; truncated: boolean; omittedChars: number } {
  if (text.length === 0) {
    return { text: "", truncated: false, omittedChars: 0 };
  }
  const budget = Math.max(0, Math.floor(maxTokens));
  if (budget === 0) {
    return { text: "", truncated: true, omittedChars: text.length };
  }
  if (estimateTokensFromText(text) <= budget) {
    return { text, truncated: false, omittedChars: 0 };
  }

  const headRatio = options?.headRatio ?? 0.5;
  const tailRatio = options?.tailRatio ?? 0.5;
  const ratioSum = headRatio + tailRatio;
  const normHead = ratioSum > 0 ? headRatio / ratioSum : 0.5;
  const normTail = ratioSum > 0 ? tailRatio / ratioSum : 0.5;
  const formatMarker = (omitted: number): string =>
    typeof options?.marker === "function"
      ? options.marker(omitted)
      : (options?.marker ?? `\n…[truncated +${omitted} chars]…\n`);

  const probeMarker = formatMarker(text.length);
  const markerTokens = estimateTokensFromText(probeMarker);
  const contentBudget = Math.max(0, budget - markerTokens);
  if (contentBudget <= 0) {
    const fallback = takePrefixWithinTokens(text, budget);
    return {
      text: fallback,
      truncated: fallback.length < text.length,
      omittedChars: Math.max(0, text.length - fallback.length),
    };
  }

  let headBudget = Math.floor(contentBudget * normHead);
  let tailBudget = Math.max(0, contentBudget - headBudget);
  if (normTail === 0) {
    headBudget = contentBudget;
    tailBudget = 0;
  } else if (normHead === 0) {
    headBudget = 0;
    tailBudget = contentBudget;
  }

  let head = headBudget > 0 ? takePrefixWithinTokens(text, headBudget) : "";
  let tail = tailBudget > 0 ? takeSuffixWithinTokens(text, tailBudget) : "";

  if (head.length + tail.length >= text.length) {
    const fallback = takePrefixWithinTokens(text, budget);
    return {
      text: fallback,
      truncated: fallback.length < text.length,
      omittedChars: Math.max(0, text.length - fallback.length),
    };
  }

  let omitted = text.length - head.length - tail.length;
  let result = `${head}${formatMarker(omitted)}${tail}`;

  // Final convergence guard in case BPE merges across marker boundary add a few tokens.
  while (estimateTokensFromText(result) > budget && (head.length > 0 || tail.length > 0)) {
    if (head.length >= tail.length && head.length > 0) {
      head = head.slice(0, Math.floor(head.length * 0.9));
    } else if (tail.length > 0) {
      tail = tail.slice(Math.ceil(tail.length * 0.1));
    }
    omitted = text.length - head.length - tail.length;
    result = `${head}${formatMarker(omitted)}${tail}`;
  }

  if (estimateTokensFromText(result) > budget) {
    result = takePrefixWithinTokens(result, budget);
  }

  return { text: result, truncated: true, omittedChars: omitted };
}

/**
 * Prefix-only strict BPE clipping with a trailing notice.
 */
export function clipPrefixWithinTokens(
  text: string,
  maxTokens: number,
  formatSuffix: (omittedChars: number) => string = (omitted) =>
    `\n…[hard-truncated +${omitted} chars]`,
): { text: string; truncated: boolean; omittedChars: number } {
  return clipHeadTailWithinTokens(text, maxTokens, {
    headRatio: 1,
    tailRatio: 0,
    marker: formatSuffix,
  });
}
