import type { BrowserPageSnapshot, BrowserSnapshotElement } from "./types.js";

function escapeInline(text: string, maxLen = 80): string {
  const normalized = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLen - 1))}…`;
}

function formatElementLine(el: BrowserSnapshotElement): string {
  const role = el.role || el.tag || "element";
  const name = el.name ? ` "${escapeInline(el.name, 72)}"` : "";
  const valPart =
    !el.protected && el.value && el.value.trim().length > 0 && el.value.trim() !== el.name.trim()
      ? ` = "${escapeInline(el.value, 60)}"`
      : "";
  const placeholderPart =
    !el.name && !el.value && el.placeholder
      ? ` placeholder="${escapeInline(el.placeholder, 48)}"`
      : "";
  const hrefPart =
    el.href && el.role === "link" && el.href.length <= 72
      ? ` -> ${escapeInline(el.href, 72)}`
      : "";

  const flags: string[] = [];
  if (el.focused) flags.push("focused");
  if (el.disabled) flags.push("disabled");
  if (el.checked === true) flags.push("checked");
  if (el.checked === false) flags.push("unchecked");
  if (el.expanded === true) flags.push("expanded");
  if (el.expanded === false) flags.push("collapsed");
  if (el.selected === true) flags.push("selected");
  if (el.protected) {
    flags.push(el.passwordPresent ? "password, filled" : "password, empty");
  }
  const flagPart = flags.length > 0 ? ` [${flags.join(", ")}]` : "";
  const cx = Math.round(el.center.x);
  const cy = Math.round(el.center.y);
  return `#${el.id} ${role}${name}${valPart}${placeholderPart}${hrefPart} @(${cx},${cy})${flagPart}`;
}

export function formatCompactBrowserSnapshot(snapshot: BrowserPageSnapshot): string {
  const countLabel = snapshot.truncated
    ? `${snapshot.elements.length}/${snapshot.totalFound} interactive elements (truncated)`
    : `${snapshot.elements.length} interactive elements`;

  const headerParts = [
    "Built-in Browser Snapshot",
    `tab=${snapshot.tabId}`,
    `table=${snapshot.tableId}`,
    `url="${escapeInline(snapshot.url, 140)}"`,
    ...(snapshot.title.trim() ? [`title="${escapeInline(snapshot.title, 72)}"`] : []),
    `viewport=${snapshot.viewport.width}x${snapshot.viewport.height}`,
    `scroll=${snapshot.scroll.y}/${snapshot.scroll.maxY}`,
    countLabel,
    "use ref={table_id,id} in browser_batch",
  ];

  const lines: string[] = [`[${headerParts.join(" | ")}]`];
  if (snapshot.savedAccounts && snapshot.savedAccounts.length > 0) {
    const accountsList = snapshot.savedAccounts
      .map((acc) => `"${escapeInline(acc, 64)}"`)
      .join(", ");
    lines.push(
      `[Saved logins for this origin: ${accountsList} — use browser_batch action="fill_login" to sign in automatically without exposing password]`,
    );
  }
  if (snapshot.elements.length === 0) {
    lines.push("(no visible interactive elements in current viewport)");
  } else {
    for (const el of snapshot.elements) {
      lines.push(formatElementLine(el));
    }
  }

  const digest = snapshot.textDigest.trim();
  if (digest) {
    lines.push("", "[Visible Page Text]", digest);
  }

  return lines.join("\n");
}
