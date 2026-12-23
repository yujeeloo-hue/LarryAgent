import { el } from "./render.js";
import { icon } from "./icons.js";
import { cardHeaderIcon } from "./cardHeaderIcons.js";

export type MemoryOverview = {
  version: string;
  sqlite: boolean;
  reason: string | null;
  seq: number;
  historyRows: number;
  docEntries: { worklog: number; pitfalls: number; style: number };
  tombstones: number;
  dbSizeBytes: number;
  devices: Array<{ deviceId: string; keyId: string | null; lastPushAt: number | null; lastPullSeq: number | null; lastSeenAt: number | null; ip: string | null }>;
  projects: Array<{ projectKey: string; counts: { worklog: number; pitfalls: number; style: number } }>;
};

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtSyncTime(ts: number | null): string {
  if (!ts) return "never";
  const delta = Date.now() - ts;
  if (delta < 60_000) return "just now";
  if (delta < 3600_000) return `${Math.round(delta / 60_000)}m ago`;
  if (delta < 24 * 3600_000) return `${Math.round(delta / 3600_000)}h ago`;
  return new Date(ts).toLocaleDateString();
}

/**
 * The Memory panel of Manage, rendered from a `/api/memory/overview` payload.
 * Shared by the console and the website demo so both show the same cards and rows.
 */
export function buildMemoryPanel(overview: MemoryOverview | null | undefined): DocumentFragment {
  const body = document.createDocumentFragment();
  const o = overview;
  const degraded = o?.sqlite === false;
  let detail = "Cross-device memory sync";
  if (o?.sqlite) detail = `Cross-device memory · relay v${o.version} · global seq ${o.seq}`;
  else if (o) detail = `Node.js ≥ 22.13 is required. Reason: ${o.reason ?? "unknown"}.`;
  const summary = el("div", { class: degraded ? "card memory-degraded" : "card" },
    el("div", { class: "card-head" },
      degraded ? el("span", { class: "ic" }, icon("warn", 15))
        : el("span", { class: "ic card-header-symbol" }, cardHeaderIcon("memory")),
      el("div", {},
        el("div", { class: "t" }, degraded ? "Memory unavailable on this relay" : "Memory"),
        el("div", { class: "d" }, detail),
      ),
    ),
  );
  body.append(summary);
  if (o?.sqlite) {
    const stat = (label: string, value: string): HTMLElement =>
      el("div", { class: "memory-stat" },
        el("div", { class: "memory-stat-v" }, value),
        el("div", { class: "memory-stat-l" }, label));
    summary.append(el("div", { class: "card-body" },
      el("div", { class: "memory-stats" },
        stat("Archived sessions", String(o.historyRows)),
        stat("Worklog entries", String(o.docEntries.worklog)),
        stat("Pitfalls entries", String(o.docEntries.pitfalls)),
        stat("Style entries", String(o.docEntries.style)),
        stat("Tombstones", String(o.tombstones)),
        stat("Database", fmtBytes(o.dbSizeBytes)),
      ),
    ));
    if (o.projects.length > 0) {
      const tbody = el("tbody");
      for (const p of o.projects) {
        tbody.append(el("tr", { class: "static" },
          el("td", { class: "key-mono" }, p.projectKey),
          el("td", {}, String(p.counts.worklog)),
          el("td", {}, String(p.counts.pitfalls)),
          el("td", {}, String(p.counts.style)),
        ));
      }
      body.append(el("div", { class: "card" },
        el("div", { class: "card-head" },
          el("span", { class: "ic" }, icon("folderOpen", 15) as unknown as string),
          el("div", {},
            el("div", { class: "t" }, "Projects"),
            el("div", { class: "d" }, "Entry counts per project key (git remote)"),
          ),
        ),
        el("div", { class: "card-body flush" },
          el("div", { class: "card-scroll" },
            el("table", { class: "zebra dev-table" },
              el("thead", {}, el("tr", {},
                el("th", {}, "Project"),
                el("th", {}, "Worklog"),
                el("th", {}, "Pitfalls"),
                el("th", {}, "Style"),
              )),
              tbody,
            ),
            el("div", { class: "m-rows", "aria-label": "Projects" },
              ...o.projects.map((p) => el("div", { class: "m-row" },
                el("div", { class: "m-row-main" },
                  el("div", { class: "m-row-title key-mono" }, p.projectKey),
                  el("div", { class: "m-row-sub" }, `worklog ${p.counts.worklog} · pitfalls ${p.counts.pitfalls} · style ${p.counts.style}`),
                ),
              )),
            ),
          ),
        ),
      ));
    }
    {
      const tbody = el("tbody");
      for (const d of o.devices) {
        tbody.append(el("tr", { class: "static" },
          el("td", {}, el("span", { class: "cell-title" }, d.deviceId)),
          el("td", { class: "cell-sub" }, fmtSyncTime(d.lastPushAt)),
          el("td", { class: "cell-sub" }, d.lastPullSeq == null ? "—" : `seq ${d.lastPullSeq}`),
          el("td", { class: "cell-sub" }, fmtSyncTime(d.lastSeenAt)),
        ));
      }
      if (!o.devices.length) {
        tbody.append(el("tr", { class: "static" },
          el("td", { colspan: "4", class: "empty-cell" }, "No devices have synced memory yet — enable memory sync on a client to see it here."),
        ));
      }
      const mobileRows = el("div", { class: "m-rows", "aria-label": "Sync devices" },
        ...(o.devices.length
          ? o.devices.map((d) => el("div", { class: "m-row" },
              el("div", { class: "m-row-main" },
                el("div", { class: "m-row-title key-mono" }, d.deviceId),
                el("div", { class: "m-row-sub" }, `push ${fmtSyncTime(d.lastPushAt)} · pull ${d.lastPullSeq == null ? "—" : `seq ${d.lastPullSeq}`} · seen ${fmtSyncTime(d.lastSeenAt)}`),
              ),
            ))
          : [el("div", { class: "m-row m-row-empty" }, "No devices have synced memory yet.")]));
      body.append(el("div", { class: "card" },
        el("div", { class: "card-head" },
          el("span", { class: "ic" }, icon("monitor", 15) as unknown as string),
          el("div", {},
            el("div", { class: "t" }, "Sync devices"),
            el("div", { class: "d" }, "Devices that pushed or pulled memory"),
          ),
        ),
        el("div", { class: "card-body flush" },
          el("div", { class: "card-scroll" },
            el("table", { class: "zebra dev-table" },
              el("thead", {}, el("tr", {},
                el("th", {}, "Device"),
                el("th", {}, "Last push"),
                el("th", {}, "Last pull"),
                el("th", {}, "Last seen"),
              )),
              tbody,
            ),
            mobileRows,
          ),
        ),
      ));
    }
  } else if (!o) {
    summary.append(el("div", { class: "card-body", role: "status" },
      o === undefined ? "Loading memory overview…" : "Memory overview unavailable."));
  }

  return body;
}
