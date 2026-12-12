export type TeamChatSanitizeOptions = {
  streaming?: boolean;
};

const PIPE_CHARS = "[｜|¦]";
const DSML_OPEN_HEAD = `<\\s*${PIPE_CHARS}+\\s*DSML\\s*${PIPE_CHARS}+`;
const DSML_CLOSE_HEAD = `<\\s*\\/\\s*${PIPE_CHARS}+\\s*DSML\\s*${PIPE_CHARS}+`;

const LEAKED_BLOCK_STICKY_PATTERNS: readonly RegExp[] = [
  new RegExp(
    `${DSML_OPEN_HEAD}\\s*(?:function_calls|calls)\\b[^>]*>[\\s\\S]*?(?:${DSML_CLOSE_HEAD}\\s*(?:function_calls|calls)\\s*>|$)`,
    "iy",
  ),
  new RegExp(
    `${DSML_OPEN_HEAD}\\s*invoke\\b[^>]*>[\\s\\S]*?(?:${DSML_CLOSE_HEAD}\\s*invoke\\s*>|$)`,
    "iy",
  ),
  new RegExp(
    `${DSML_OPEN_HEAD}\\s*parameter\\b[^>]*>[\\s\\S]*?(?:${DSML_CLOSE_HEAD}\\s*parameter\\s*>|$)`,
    "iy",
  ),
  new RegExp(
    `<\\s*\\/?\\s*${PIPE_CHARS}+\\s*DSML\\s*${PIPE_CHARS}+[^>]*>`,
    "iy",
  ),
  new RegExp(
    `<\\s*${PIPE_CHARS}+\\s*tool[▁_\\s]calls[▁_\\s](?:section[▁_\\s])?begin\\s*${PIPE_CHARS}+\\s*>[\\s\\S]*?(?:<\\s*${PIPE_CHARS}+\\s*tool[▁_\\s]calls[▁_\\s](?:section[▁_\\s])?end\\s*${PIPE_CHARS}+\\s*>|$)`,
    "iy",
  ),
  new RegExp(
    `<\\s*${PIPE_CHARS}+\\s*tool[▁_\\s]call[▁_\\s]begin\\s*${PIPE_CHARS}+\\s*>[\\s\\S]*?(?:<\\s*${PIPE_CHARS}+\\s*tool[▁_\\s]call[▁_\\s]end\\s*${PIPE_CHARS}+\\s*>|$)`,
    "iy",
  ),
  new RegExp(
    `<\\s*${PIPE_CHARS}+\\s*tool[▁_\\s](?:calls|call|sep|outputs?)[▁_\\s]?(?:section[▁_\\s])?(?:begin|end)?\\s*${PIPE_CHARS}+\\s*>`,
    "iy",
  ),
  /<\s*(?:antml:)?function_calls\b[^>]*>[\s\S]*?(?:<\/\s*(?:antml:)?function_calls\s*>|$)/iy,
  /<\s*(?:antml:)?invoke\s+name\s*=\s*["'][^"']+["'][^>]*>[\s\S]*?(?:<\/\s*(?:antml:)?invoke\s*>|$)/iy,
  /<\s*(?:minimax:)?tool_calls?\b[^>]*>[\s\S]*?(?:<\/\s*(?:minimax:)?tool_calls?\s*>|$)/iy,
  /<\/\s*(?:(?:antml:)?function_calls|(?:antml:)?invoke|(?:minimax:)?tool_calls?)\s*>/iy,
];

const STREAMING_TAIL_PATTERNS: readonly RegExp[] = [
  new RegExp(`<\\s*${PIPE_CHARS}+[^>]*$`, "i"),
  /<\s*\/?\s*(?:(?:antml:)?function_calls?|(?:antml:)?invoke\s+name|(?:minimax:)?tool_calls?)[^>]*$/i,
  /<\s*(?:antml:f(?:u(?:n(?:c(?:t(?:i(?:o(?:n(?:_(?:c(?:a(?:l(?:l(?:s)?)?)?)?)?)?)?)?)?)?)?)?)?|function_c(?:a(?:l(?:l(?:s)?)?)?)?|minimax:t(?:o(?:o(?:l(?:_(?:c(?:a(?:l(?:l(?:s)?)?)?)?)?)?)?)?)?|tool_c(?:a(?:l(?:l(?:s)?)?)?)?)$/i,
  /(?:^|\n)[ \t]*<$/,
];

const FENCE_OPEN_RE = /(^|\n)([ \t]*)(`{3,}|~{3,})[^\n]*\n?/;
const INLINE_CODE_RE = /`[^`\n]+`/;

const START_MARKER_RE = new RegExp(
  [
    `<\\s*\\/?\\s*${PIPE_CHARS}+\\s*DSML\\s*${PIPE_CHARS}+`,
    `<\\s*${PIPE_CHARS}+\\s*tool[▁_\\s](?:calls|call|sep|outputs?)`,
    `<\\s*(?:antml:)?function_calls\\b`,
    `<\\s*(?:antml:)?invoke\\s+name\\s*=`,
    `<\\s*(?:minimax:)?tool_calls?\\b`,
    `<\\/\\s*(?:(?:antml:)?function_calls|(?:antml:)?invoke|(?:minimax:)?tool_calls?)\\s*>`,
  ].join("|"),
  "i",
);

function findClosingFence(input: string, fromIndex: number, markerChar: string, markerLen: number): number {
  const closeRe = new RegExp(`(^|\\n)[ \\t]*${markerChar}{${markerLen},}[ \\t]*(?=\\n|$)`, "g");
  closeRe.lastIndex = fromIndex;
  const match = closeRe.exec(input);
  if (!match) return input.length;
  return match.index + match[0].length;
}

function matchBlockAt(input: string, index: number): number {
  for (const sticky of LEAKED_BLOCK_STICKY_PATTERNS) {
    sticky.lastIndex = index;
    const match = sticky.exec(input);
    if (match && match[0].length > 0) return match.index + match[0].length;
  }
  return -1;
}

function stripStreamingTail(segment: string): string {
  let out = segment;
  for (const pattern of STREAMING_TAIL_PATTERNS) {
    const next = out.replace(pattern, "");
    if (next !== out) out = next;
  }
  return out;
}

export function sanitizeTeamChatText(raw: string, options?: TeamChatSanitizeOptions): string {
  if (!raw) return "";
  const streaming = options?.streaming === true;
  if (!raw.includes("<")) return raw.trim();
  if (!START_MARKER_RE.test(raw)) {
    if (!streaming) return raw.trim();
    const trimmedTail = stripStreamingTail(raw);
    return trimmedTail.trim();
  }
  let pos = 0;
  let stripped = false;
  const chunks: string[] = [];

  while (pos < raw.length) {
    const rest = raw.slice(pos);
    const fenceMatch = FENCE_OPEN_RE.exec(rest);
    const inlineMatch = INLINE_CODE_RE.exec(rest);
    const markerMatch = START_MARKER_RE.exec(rest);

    const fenceAbs = fenceMatch
      ? pos + fenceMatch.index + fenceMatch[1]!.length
      : Number.POSITIVE_INFINITY;
    const inlineAbs = inlineMatch
      ? pos + inlineMatch.index
      : Number.POSITIVE_INFINITY;
    const markerAbs = markerMatch
      ? pos + markerMatch.index
      : Number.POSITIVE_INFINITY;

    if (
      fenceAbs === Number.POSITIVE_INFINITY &&
      inlineAbs === Number.POSITIVE_INFINITY &&
      markerAbs === Number.POSITIVE_INFINITY
    ) {
      chunks.push(streaming ? stripStreamingTail(rest) : rest);
      break;
    }

    if (fenceAbs < markerAbs && fenceAbs <= inlineAbs && fenceMatch) {
      const marker = fenceMatch[3]!;
      const bodyStart = pos + fenceMatch.index + fenceMatch[0].length;
      const fenceEnd = findClosingFence(raw, bodyStart, marker[0]!, marker.length);
      chunks.push(raw.slice(pos, fenceEnd));
      pos = fenceEnd;
      continue;
    }

    if (inlineAbs < markerAbs && inlineMatch) {
      const inlineEnd = inlineAbs + inlineMatch[0].length;
      chunks.push(raw.slice(pos, inlineEnd));
      pos = inlineEnd;
      continue;
    }

    if (markerAbs > pos) {
      chunks.push(raw.slice(pos, markerAbs));
    }
    const blockEnd = matchBlockAt(raw, markerAbs);
    if (blockEnd > markerAbs) {
      stripped = true;
      pos = blockEnd;
      continue;
    }

    if (streaming) {
      const tail = stripStreamingTail(raw.slice(markerAbs));
      if (tail !== raw.slice(markerAbs)) {
        stripped = true;
        chunks.push(tail);
        break;
      }
    }

    chunks.push(raw[markerAbs]!);
    pos = markerAbs + 1;
  }

  let result = chunks.join("");
  if (stripped) {
    result = result.replace(/\n{3,}/g, "\n\n");
  }
  return result.trim();
}

export function containsLeakedToolCallMarkup(raw: string): boolean {
  if (!raw) return false;
  return sanitizeTeamChatText(raw) !== raw.trim();
}
