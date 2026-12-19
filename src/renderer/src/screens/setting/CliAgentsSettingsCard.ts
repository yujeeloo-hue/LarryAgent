import { Check } from "lucide";
import { t } from "../../../../i18n/t.js";
import { AppDropdown } from "../../ui/appDropdown.js";
import { CLI_AGENT_DISPLAY_NAMES, createCliAgentIcon } from "../../ui/cliAgentIcons.js";
import { createLucideIcon } from "../../ui/icons.js";

const CLI_ORDER: readonly CliAgentId[] = ["antigravity", "cursor", "codex"];

function statusLabel(status: CliAgentProbeResult["status"]): string {
  if (status === "ready") return t("Ready");
  if (status === "auth_required") return t("Sign in required");
  if (status === "missing") return t("Not installed");
  return t("Error");
}

function statusBadgeClass(status: CliAgentProbeResult["status"]): string {
  if (status === "ready") return "setting-key-badge is-ok";
  if (status === "auth_required") return "setting-key-badge is-warn";
  if (status === "error") return "setting-key-badge is-error";
  return "setting-key-badge is-missing";
}

export type CliAgentsSettingsMount = {
  cliBody: HTMLElement;
  memoryBody: HTMLElement;
};

/**
 * Populates the native `CLI Agents` and `Shared Memory` cards inside
 * `Settings -> CLI Agents`, using Larry Agent's native controls
 * (`AppDropdown`, `setting-btn`, `setting-key-badge`, `setting-toggle`)
 * inside a structured table with aligned column headers.
 */
export function bindCliAgentsSettingsBodies(mount: CliAgentsSettingsMount): {
  refresh: () => Promise<void>;
} {
  const probing = new Set<CliAgentId>();
  let snapshot: CliAgentsListResponse | null = null;
  let syncing = false;
  const isWindows = window.jellybot?.platform === "win32";

  const table = document.createElement("div");
  table.className = isWindows ? "cli-table" : "cli-table no-runtime";

  // Structured column headers aligned horizontally with controls below
  const header = document.createElement("div");
  header.className = "cli-table-header";
  const makeHeaderCell = (label: string, centered: boolean): HTMLSpanElement => {
    const cell = document.createElement("span");
    if (centered) cell.className = "is-center";
    cell.textContent = label;
    return cell;
  };
  header.append(makeHeaderCell(t("Agent"), false));
  if (isWindows) {
    header.append(makeHeaderCell(t("Runtime"), true));
  }
  header.append(
    makeHeaderCell(t("Permissions"), true),
    makeHeaderCell(t("Verify"), true),
    makeHeaderCell(t("Status"), true),
  );
  table.append(header);

  type CliRowHandles = {
    badge: HTMLSpanElement;
    badgeCheck: SVGElement;
    badgeText: HTMLSpanElement;
    runtimeSelect?: AppDropdown | undefined;
    permSelect: AppDropdown;
    testBtn: HTMLButtonElement;
  };
  const cliRows = new Map<CliAgentId, CliRowHandles>();

  for (const agentId of CLI_ORDER) {
    const row = document.createElement("div");
    row.className = "cli-table-row";

    // Col 1: Agent (icon + display name only, no subtitle)
    const agentCell = document.createElement("div");
    agentCell.className = "cli-agent-cell";
    const name = document.createElement("span");
    name.className = "setting-field-label";
    name.textContent = CLI_AGENT_DISPLAY_NAMES[agentId];
    agentCell.append(createCliAgentIcon(agentId, 16), name);
    row.append(agentCell);

    // Col 2 (Windows only): Runtime
    let runtimeSelect: AppDropdown | undefined;
    if (isWindows) {
      const runtimeCell = document.createElement("div");
      runtimeCell.className = "cli-cell-center";
      if (agentId === "cursor") {
        runtimeSelect = new AppDropdown(
          [
            { value: "native", label: "Windows" },
            { value: "wsl", label: "WSL" },
          ],
          "native",
          { ariaLabel: t("Cursor runtime") },
        );
        runtimeSelect.el.classList.add("cli-table-dropdown");
        runtimeSelect.addEventListener("change", () => {
          if (syncing || !runtimeSelect) return;
          const rt = runtimeSelect.value === "wsl" ? "wsl" : "native";
          void updateAgent(agentId, { runtime: rt });
        });
        runtimeCell.append(runtimeSelect.el);
      } else {
        const staticRt = document.createElement("span");
        staticRt.className = "cli-runtime-static";
        staticRt.textContent = t("Native");
        runtimeCell.append(staticRt);
      }
      row.append(runtimeCell);
    }

    // Col 3: Permissions
    const permCell = document.createElement("div");
    permCell.className = "cli-cell-center";
    const permSelect = new AppDropdown(
      [
        { value: "safe", label: t("Safe mode") },
        { value: "bypass", label: t("Bypass") },
      ],
      "safe",
      { ariaLabel: `${CLI_AGENT_DISPLAY_NAMES[agentId]} permissions` },
    );
    permSelect.el.classList.add("cli-table-dropdown");
    permSelect.addEventListener("change", () => {
      if (syncing) return;
      void updateAgent(agentId, { defaultFullPermissions: permSelect.value === "bypass" });
    });
    permCell.append(permSelect.el);
    row.append(permCell);

    // Col 4: Verify
    const verifyCell = document.createElement("div");
    verifyCell.className = "cli-cell-center";
    const testBtn = document.createElement("button");
    testBtn.type = "button";
    testBtn.className = "setting-btn";
    testBtn.textContent = t("Test");
    testBtn.addEventListener("click", () => {
      void probeAgent(agentId);
    });
    verifyCell.append(testBtn);
    row.append(verifyCell);

    // Col 5 (Far right): Status badge
    const statusCell = document.createElement("div");
    statusCell.className = "cli-cell-center";
    const badge = document.createElement("span");
    badge.className = "setting-key-badge is-missing";
    const badgeCheck = createLucideIcon(Check, { size: 12 });
    badgeCheck.style.display = "none";
    const badgeText = document.createElement("span");
    badgeText.textContent = statusLabel("missing");
    badge.append(badgeCheck, badgeText);
    statusCell.append(badge);
    row.append(statusCell);

    table.append(row);
    cliRows.set(agentId, {
      badge,
      badgeCheck,
      badgeText,
      runtimeSelect,
      permSelect,
      testBtn,
    });
  }

  mount.cliBody.append(table);

  // Shared Memory -> native switch row matching Composer/Agent cards
  const memRow = document.createElement("label");
  memRow.className = "setting-toggle-row";
  const memLabel = document.createElement("span");
  memLabel.className = "setting-field-label";
  memLabel.textContent = t("Memory MCP");

  const memToggle = document.createElement("input");
  memToggle.type = "checkbox";
  memToggle.name = "cliMemoryMcpEnabled";
  memToggle.className = "setting-toggle";
  memToggle.setAttribute("role", "switch");
  memToggle.setAttribute("aria-checked", "true");
  memToggle.checked = true;
  memToggle.addEventListener("change", () => {
    memToggle.setAttribute("aria-checked", memToggle.checked ? "true" : "false");
    if (syncing) return;
    void updateMemoryMcp(memToggle.checked);
  });

  memRow.append(memLabel, memToggle);
  mount.memoryBody.append(memRow);

  const updateCliRows = () => {
    syncing = true;
    try {
      const byId = new Map((snapshot?.agents ?? []).map((a) => [a.agentId, a]));
      for (const agentId of CLI_ORDER) {
        const handles = cliRows.get(agentId);
        if (!handles) continue;
        const entry = byId.get(agentId);
        const status = entry?.probe.status ?? "missing";
        const isBypass = entry?.config.defaultFullPermissions === true;
        const runtime = entry?.config.runtime === "wsl" ? "wsl" : "native";
        const isProbing = probing.has(agentId);

        handles.badge.className = statusBadgeClass(status);
        handles.badgeCheck.style.display = status === "ready" ? "" : "none";
        handles.badgeText.textContent = statusLabel(status);
        handles.badge.title =
          status === "error" && entry?.probe.error?.trim() ? entry.probe.error.trim() : "";
        if (handles.runtimeSelect) {
          handles.runtimeSelect.value = runtime;
        }
        handles.permSelect.value = isBypass ? "bypass" : "safe";
        handles.testBtn.disabled = isProbing;
        handles.testBtn.textContent = isProbing ? "…" : t("Test");
      }
    } finally {
      syncing = false;
    }
  };

  const updateMemoryRow = () => {
    syncing = true;
    try {
      const memOn = snapshot?.memoryMcpEnabled !== false;
      memToggle.checked = memOn;
      memToggle.setAttribute("aria-checked", memOn ? "true" : "false");
    } finally {
      syncing = false;
    }
  };

  const refresh = async () => {
    const api = window.jellybot?.cliAgents;
    if (!api) return;
    try {
      snapshot = await api.list({ forceProbe: false });
      updateCliRows();
      updateMemoryRow();
    } catch {
      // Ignore refresh errors.
    }
  };

  const probeAgent = async (agentId: CliAgentId) => {
    const api = window.jellybot?.cliAgents;
    if (!api || probing.has(agentId)) return;
    probing.add(agentId);
    updateCliRows();
    try {
      await api.probe(agentId);
      snapshot = await api.list({ forceProbe: false });
    } finally {
      probing.delete(agentId);
      updateCliRows();
    }
  };

  const updateAgent = async (
    agentId: CliAgentId,
    patch: Partial<CliAgentConfigSnapshot>,
  ) => {
    const api = window.jellybot?.cliAgents;
    if (!api) return;
    await api.updateConfig({ agents: { [agentId]: patch } });
    await refresh();
  };

  const updateMemoryMcp = async (enabled: boolean) => {
    const api = window.jellybot?.cliAgents;
    if (!api) return;
    await api.updateConfig({ memoryMcpEnabled: enabled });
    await refresh();
  };

  updateCliRows();
  updateMemoryRow();
  void refresh();

  return { refresh };
}
