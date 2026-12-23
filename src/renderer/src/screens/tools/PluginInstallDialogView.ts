import { AlertTriangle, FileArchive, FolderOpen, ShieldCheck } from "lucide";
import { AppDropdown } from "../../ui/appDropdown.js";
import { createSectionRenderer } from "../../ui/dirtyRegion.js";
import { createLucideIcon } from "../../ui/originalIcons.js";
import { messagePanelArtwork } from "../../ui/messageDialogs.js";
import { claimDevModal } from "../../devmode/modalLayer.js";
import { createKeyStatusBadge } from "../setting/keyStatusBadge.js";
import { t } from "../../../../i18n/t.js";
import type {
  PluginInstallCommitRequest,
  PluginInstallPreview,
  PluginPermission,
  PluginPermissionDecision,
  PluginRuntimeSummary,
  PluginSource,
  PluginUpgradeCommitRequest,
} from "../../../../plugins/types.js";
import {
  activationLabel,
  createPluginIconElement,
  pluginEntrypointTypeLabel,
  pluginPermissionLabel,
} from "./pluginCopy.js";
import "./mcp-server-dialog.css";
import "./plugins.css";

type InstallSource = Exclude<PluginSource, "bundled">;

export type PluginUpgradeTarget = Pick<
  PluginRuntimeSummary,
  "dir" | "name" | "displayName" | "version" | "source" | "permissions" | "secrets"
>;

export type PluginInstallDialogCallbacks = {
  pickSource: (source: InstallSource) => Promise<string | null>;
  previewInstall: (req: {
    source: InstallSource;
    sourcePath: string;
    upgradeDir?: string;
  }) => Promise<PluginInstallPreview>;
};

export type OfficialPluginPreloadedBundle = {
  preview: PluginInstallPreview;
  sha256: string;
  sha256Verified: boolean;
  catalogHost: string;
};

export function showPluginInstallDialog(
  callbacks: PluginInstallDialogCallbacks,
): Promise<PluginInstallCommitRequest | null> {
  return openPluginBundleDialog(callbacks).then((result) =>
    result
      ? {
          source: result.source,
          sourcePath: result.sourcePath,
          permissions: result.permissions,
          ...(result.secrets ? { secrets: result.secrets } : {}),
          enabled: true,
        }
      : null,
  );
}

export function showOfficialPluginInstallDialog(
  preloaded: OfficialPluginPreloadedBundle,
): Promise<PluginInstallCommitRequest | null> {
  return openPluginBundleDialog(undefined, undefined, preloaded).then((result) =>
    result
      ? {
          source: result.source,
          sourcePath: result.sourcePath,
          permissions: result.permissions,
          ...(result.secrets ? { secrets: result.secrets } : {}),
          enabled: true,
        }
      : null,
  );
}

export function showPluginUpgradeDialog(
  target: PluginUpgradeTarget,
  callbacks: PluginInstallDialogCallbacks,
): Promise<PluginUpgradeCommitRequest | null> {
  return openPluginBundleDialog(callbacks, target).then((result) =>
    result
      ? {
          dir: target.dir,
          source: result.source,
          sourcePath: result.sourcePath,
          permissions: result.permissions,
          ...(result.secrets ? { secrets: result.secrets } : {}),
        }
      : null,
  );
}

export function showOfficialPluginUpgradeDialog(
  target: PluginUpgradeTarget,
  preloaded: OfficialPluginPreloadedBundle,
): Promise<PluginUpgradeCommitRequest | null> {
  return openPluginBundleDialog(undefined, target, preloaded).then((result) =>
    result
      ? {
          dir: target.dir,
          source: result.source,
          sourcePath: result.sourcePath,
          permissions: result.permissions,
          ...(result.secrets ? { secrets: result.secrets } : {}),
        }
      : null,
  );
}

function openPluginBundleDialog(
  callbacks?: PluginInstallDialogCallbacks,
  upgradeTarget?: PluginUpgradeTarget,
  preloaded?: OfficialPluginPreloadedBundle,
): Promise<{
  source: InstallSource;
  sourcePath: string;
  permissions: Partial<Record<PluginPermission, PluginPermissionDecision>>;
  secrets?: Record<string, string>;
} | null> {
  const isUpgrade = Boolean(upgradeTarget);
  const isOfficialPreloaded = Boolean(preloaded);
  return new Promise((resolve) => {
    let source: InstallSource = preloaded
      ? "archive"
      : upgradeTarget && upgradeTarget.source !== "bundled"
        ? upgradeTarget.source
        : "local";
    let sourcePath = preloaded?.preview.sourcePath ?? "";
    let preview: PluginInstallPreview | null = preloaded?.preview ?? null;
    let loading = false;
    let previewError: string | null = null;
    let previewSeq = 0;
    const permSelections: Partial<Record<PluginPermission, PluginPermissionDecision>> = {};
    if (preloaded) {
      for (const scope of preloaded.preview.declaredPermissions) {
        const prevDecision = upgradeTarget?.permissions[scope];
        permSelections[scope] =
          prevDecision ?? preloaded.preview.defaultPermissions[scope] ?? "ask";
      }
    }
    const secretValues: Record<string, string> = {};
    const activeDropdowns: AppDropdown[] = [];
    const configuredSecretNames = new Set(
      (upgradeTarget?.secrets ?? [])
        .filter((s) => s.configured)
        .map((s) => s.name),
    );

    const overlay = document.createElement("div");
    overlay.className = "mcp-dialog-overlay";
    overlay.setAttribute("role", "presentation");

    const dialog = document.createElement("div");
    dialog.className = "mcp-dialog plugin-install-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "plugin-install-dialog-title");

    const title = document.createElement("h2");
    title.id = "plugin-install-dialog-title";
    title.className = "mcp-dialog-title";
    title.textContent = isUpgrade
      ? t("Upgrade Plugin")
      : isOfficialPreloaded
        ? t("Install Official Plugin")
        : t("Install Plugin");

    const form = document.createElement("form");
    form.className = "mcp-dialog-form";

    const isArchivePath = (value: string): boolean =>
      /\.(zip|plugin|larryplugin)$/i.test(value.trim());

    // Segmented source selector
    const seg = document.createElement("div");
    seg.className = "plugin-source-seg";
    const sourceDefs: Array<{ id: InstallSource; label: string }> = [
      { id: "local", label: t("Local Folder") },
      { id: "linked", label: t("Dev Link") },
      { id: "archive", label: t("ZIP / .plugin / .larryplugin") },
    ];
    const sourceButtons = new Map<InstallSource, HTMLButtonElement>();
    const syncSourceUi = (): void => {
      for (const [id, button] of sourceButtons) {
        button.setAttribute("aria-pressed", String(id === source));
      }
      pathInput.placeholder =
        source === "archive"
          ? t("Select a .zip, .plugin or .larryplugin file…")
          : t("Select a plugin folder…");
      browseBtn.replaceChildren(
        createLucideIcon(source === "archive" ? FileArchive : FolderOpen, { size: 14 }),
        document.createTextNode(t("Browse…")),
      );
    };
    for (const opt of sourceDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "plugin-source-btn";
      btn.setAttribute("aria-pressed", String(opt.id === source));
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        if (source === opt.id) return;
        source = opt.id;
        syncSourceUi();
        const trimmed = sourcePath.trim();
        const mismatch =
          trimmed.length > 0 &&
          ((source === "archive") !== isArchivePath(trimmed));
        if (mismatch) {
          previewSeq += 1;
          sourcePath = "";
          pathInput.value = "";
          loading = false;
          preview = null;
          previewError = null;
          syncState();
        } else if (trimmed) {
          void loadPreview(trimmed);
        } else {
          preview = null;
          previewError = null;
          syncState();
        }
      });
      sourceButtons.set(opt.id, btn);
      seg.append(btn);
    }

    // Source path + Browse
    const pathField = document.createElement("div");
    pathField.className = "mcp-dialog-field";
    const pathLabel = document.createElement("label");
    pathLabel.className = "mcp-dialog-label";
    pathLabel.textContent = t("Source path");
    pathLabel.htmlFor = "plugin-install-source-path";

    const pathRow = document.createElement("div");
    pathRow.className = "plugin-source-path-row";

    const pathInput = document.createElement("input");
    pathInput.id = "plugin-install-source-path";
    pathInput.className = "mcp-dialog-input plugin-source-path-input";
    pathInput.type = "text";
    pathInput.placeholder = t("Select a plugin folder…");
    pathInput.autocomplete = "off";
    pathInput.spellcheck = false;
    pathInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void loadPreview(pathInput.value.trim());
      }
    });
    pathInput.addEventListener("blur", () => {
      const trimmed = pathInput.value.trim();
      if (trimmed && trimmed !== sourcePath) {
        void loadPreview(trimmed);
      }
    });

    const browseBtn = document.createElement("button");
    browseBtn.type = "button";
    browseBtn.className = "plugin-btn-outlined";
    browseBtn.append(
      createLucideIcon(FolderOpen, { size: 14 }),
      document.createTextNode(t("Browse…")),
    );
    browseBtn.addEventListener("click", () => {
      if (!callbacks) return;
      void (async () => {
        try {
          const picked = await callbacks.pickSource(source);
          if (!picked) return;
          pathInput.value = picked;
          await loadPreview(picked);
        } catch (err) {
          previewError = err instanceof Error ? err.message : t("Failed to read plugin manifest.");
          syncState();
        }
      })();
    });

    pathRow.append(pathInput, browseBtn);
    pathField.append(pathLabel, pathRow);

    // Preview host (rendered through createSectionRenderer for lint compliance)
    const previewHost = document.createElement("div");
    previewHost.className = "plugin-install-preview-host";

    const buildInstallPreviewBody = (item: PluginInstallPreview): HTMLElement => {
      const body = document.createElement("div");
      body.className = "mcp-dialog-panel";

      // Summary card
      const summary = document.createElement("div");
      summary.className = "plugin-install-summary";

      const head = document.createElement("div");
      head.className = "plugin-install-head";
      head.append(createPluginIconElement(item, "install"));

      const headCopy = document.createElement("div");
      headCopy.className = "plugin-install-head-copy";

      const titleRow = document.createElement("div");
      titleRow.className = "plugin-title-row";
      const nameEl = document.createElement("strong");
      nameEl.textContent = item.displayName;
      const verEl = document.createElement("span");
      verEl.className = "plugin-version";
      verEl.textContent =
        upgradeTarget && upgradeTarget.version !== item.version
          ? `v${upgradeTarget.version} → v${item.version}`
          : `v${item.version}`;
      const actChip = document.createElement("span");
      actChip.className = "nws-chip is-neutral";
      actChip.textContent = activationLabel(item.activation);
      const hashChip = document.createElement("span");
      if (preloaded?.sha256Verified) {
        hashChip.className = "nws-chip is-running";
        hashChip.title = `sha256:${preloaded.sha256}`;
        hashChip.append(
          createLucideIcon(ShieldCheck, { size: 12 }),
          document.createTextNode(t("SHA-256 Verified")),
        );
      } else {
        hashChip.className = "nws-chip is-neutral";
        hashChip.textContent = `sha256:${item.bundleHash.slice(0, 8)}`;
      }
      titleRow.append(nameEl, verEl, actChip, hashChip);

      const descEl = document.createElement("div");
      descEl.className = "plugin-desc";
      descEl.textContent = item.description;
      headCopy.append(titleRow, descEl);
      head.append(headCopy);
      summary.append(head);

      const metaParts: string[] = [];
      if (item.mcpServerCount > 0) {
        metaParts.push(t("{count} MCP server(s)", { count: item.mcpServerCount }));
      }
      if (item.assets.length > 0) {
        metaParts.push(t("{count} bundled asset(s)", { count: item.assets.length }));
      }
      if (item.hookCount > 0) {
        metaParts.push(t("{count} hook(s)", { count: item.hookCount }));
      }
      if (item.browserInjections && item.browserInjections.length > 0) {
        metaParts.push(
          t("{count} browser injection(s)", { count: item.browserInjections.length }),
        );
      }
      for (const epType of item.entrypointTypes) {
        metaParts.push(pluginEntrypointTypeLabel(epType));
      }
      if (preloaded?.catalogHost) {
        metaParts.push(preloaded.catalogHost);
      }
      if (metaParts.length > 0) {
        const metaEl = document.createElement("div");
        metaEl.className = "plugin-install-meta";
        metaEl.textContent = metaParts.join(" · ");
        summary.append(metaEl);
      }

      if (item.cspOrigins.length > 0) {
        const cspEl = document.createElement("div");
        cspEl.className = "plugin-install-csp";
        cspEl.textContent = `${t("External Origins (CSP)")}: ${item.cspOrigins.join(", ")}`;
        summary.append(cspEl);
      }
      if (item.browserInjections && item.browserInjections.length > 0) {
        const injEl = document.createElement("div");
        injEl.className = "plugin-install-csp";
        const detail = item.browserInjections
          .map((inj) => `${inj.script} (${inj.matches.join(", ")})`)
          .join(" · ");
        injEl.textContent = `${t("Browser Page Injections")}: ${detail}`;
        summary.append(injEl);
      }
      body.append(summary);

      if (item.conflictReason) {
        const conflict = document.createElement("p");
        conflict.className = "mcp-dialog-error";
        conflict.textContent = item.conflictReason;
        body.append(conflict);
      } else if (isUpgrade) {
        const keepNote = document.createElement("p");
        keepNote.className = "plugin-upgrade-note";
        keepNote.textContent = t(
          "Existing settings, plugin data (${PLUGIN_DATA}), workspace scope, activation mode, assigned LLM, and saved secrets are preserved.",
        );
        body.append(keepNote);
      }

      // Declared Permissions
      if (item.declaredPermissions.length > 0) {
        const permBox = document.createElement("div");
        permBox.className = "mcp-dialog-field";
        const permLabel = document.createElement("span");
        permLabel.className = "mcp-dialog-label";
        permLabel.textContent = t("Declared Permissions");
        const permCard = document.createElement("div");
        permCard.className = "plugin-panel-card plugin-install-perms-card";

        for (const scope of item.declaredPermissions) {
          const row = document.createElement("div");
          row.className = "plugin-perm-row";
          const info = document.createElement("div");
          info.className = "plugin-perm-info";
          const nameLine = document.createElement("span");
          nameLine.className = "plugin-perm-label";
          nameLine.textContent = pluginPermissionLabel(scope);
          if (upgradeTarget && !(scope in upgradeTarget.permissions)) {
            const newBadge = document.createElement("span");
            newBadge.className = "nws-chip is-warn-tint plugin-perm-new-chip";
            newBadge.textContent = t("New");
            nameLine.append(newBadge);
          }
          const scopeEl = document.createElement("span");
          scopeEl.className = "plugin-perm-scope";
          scopeEl.textContent = scope;
          info.append(nameLine, scopeEl);

          const prevDecision = upgradeTarget?.permissions[scope];
          const currentVal =
            permSelections[scope] ??
            prevDecision ??
            item.defaultPermissions[scope] ??
            "ask";
          permSelections[scope] = currentVal;
          const dropdown = new AppDropdown(
            [
              { value: "allow", label: t("Allow") },
              { value: "ask", label: t("Ask") },
              { value: "deny", label: t("Deny") },
            ],
            currentVal,
            { className: "plugin-perm-select", ariaLabel: scope },
          );
          dropdown.addEventListener("change", () => {
            permSelections[scope] = dropdown.value as PluginPermissionDecision;
          });
          activeDropdowns.push(dropdown);
          row.append(info, dropdown.el);
          permCard.append(row);
        }

        permBox.append(permLabel, permCard);
        body.append(permBox);
      }

      // Required Secrets (optional fill during install)
      if (item.requiredSecrets.length > 0) {
        const secBox = document.createElement("div");
        secBox.className = "mcp-dialog-field";
        const secLabel = document.createElement("span");
        secLabel.className = "mcp-dialog-label";
        secLabel.textContent = t("Secrets");
        const secList = document.createElement("div");
        secList.className = "plugin-install-secrets-list";

        for (const key of item.requiredSecrets) {
          const alreadyConfigured = configuredSecretNames.has(key);
          const input = document.createElement("input");
          input.type = "password";
          input.className = alreadyConfigured
            ? "plugin-secret-input"
            : "mcp-dialog-input";
          input.placeholder = alreadyConfigured
            ? `${key} (${t("Leave blank to keep existing value")})`
            : `${key} (${t("Optional — configure later")})`;
          input.value = secretValues[key] ?? "";
          input.addEventListener("input", () => {
            secretValues[key] = input.value;
          });
          if (alreadyConfigured) {
            const box = document.createElement("div");
            box.className = "plugin-secret-box is-dialog";
            box.addEventListener("click", (event) => {
              if (event.target !== input) input.focus();
            });
            const badgeWrap = document.createElement("div");
            badgeWrap.className = "setting-api-key-status";
            badgeWrap.append(createKeyStatusBadge(true));
            box.append(input, badgeWrap);
            secList.append(box);
          } else {
            secList.append(input);
          }
        }

        secBox.append(secLabel, secList);
        body.append(secBox);
      }

      return body;
    };

    const previewSection = createSectionRenderer<{
      loading: boolean;
      error: string | null;
      preview: PluginInstallPreview | null;
      source: InstallSource;
    }>({
      signature: (state) =>
        JSON.stringify([
          state.loading,
          state.error,
          state.source,
          state.preview?.bundleHash ?? null,
          state.preview?.dir ?? null,
          state.preview?.conflictReason ?? null,
        ]),
      render: (state) => {
        activeDropdowns.splice(0).forEach((dd) => dd.dispose());

        if (state.loading) {
          const note = document.createElement("p");
          note.className = "plugin-desc";
          note.textContent = t("Inspecting plugin bundle…");
          previewHost.replaceChildren(note);
          return;
        }
        if (state.error) {
          const err = document.createElement("p");
          err.className = "mcp-dialog-error";
          err.textContent = state.error;
          previewHost.replaceChildren(err);
          return;
        }
        if (!state.preview) {
          previewHost.replaceChildren();
          return;
        }
        previewHost.replaceChildren(buildInstallPreviewBody(state.preview));
      },
    });

    // OS subprocess disclaimer
    const disclaimer = document.createElement("div");
    disclaimer.className = "plugin-disclaimer";
    const disclaimerText = document.createElement("span");
    disclaimerText.textContent = t(
      "Local stdio / command subprocesses run with current OS user privileges (no container sandbox).",
    );
    disclaimer.append(createLucideIcon(AlertTriangle, { size: 14 }), disclaimerText);

    // Actions
    const actions = document.createElement("div");
    actions.className = "mcp-dialog-actions";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "mcp-dialog-btn";
    cancelBtn.textContent = t("Cancel");

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "submit";
    confirmBtn.className = "plugin-btn-primary action-primary";
    confirmBtn.textContent = isUpgrade
      ? t("Upgrade & Keep Settings")
      : t("Install & Enable");
    confirmBtn.disabled = true;

    actions.append(cancelBtn, confirmBtn);

    if (isOfficialPreloaded) {
      form.append(previewHost, disclaimer, actions);
    } else {
      form.append(seg, pathField, previewHost, disclaimer, actions);
    }
    dialog.append(title, form);
    overlay.append(dialog);
    document.body.append(overlay);
    const releaseModal = claimDevModal();
    if (!isOfficialPreloaded) {
      syncSourceUi();
    }

    const syncState = (): void => {
      previewSection.update({
        loading,
        error: previewError,
        preview,
        source,
      });
      confirmBtn.disabled =
        loading || !preview || Boolean(preview.conflictReason);
    };

    if (isOfficialPreloaded) {
      syncState();
    }

    const loadPreview = async (nextPath: string): Promise<void> => {
      if (!callbacks) return;
      if (nextPath && source !== "archive" && isArchivePath(nextPath)) {
        source = "archive";
        syncSourceUi();
      }
      sourcePath = nextPath;
      if (!nextPath) {
        preview = null;
        previewError = null;
        loading = false;
        syncState();
        return;
      }
      const seq = ++previewSeq;
      loading = true;
      previewError = null;
      syncState();
      try {
        const result = await callbacks.previewInstall({
          source,
          sourcePath: nextPath,
          ...(upgradeTarget ? { upgradeDir: upgradeTarget.dir } : {}),
        });
        if (seq !== previewSeq) return;
        preview = result;
        for (const key of Object.keys(permSelections) as PluginPermission[]) {
          delete permSelections[key];
        }
        for (const scope of result.declaredPermissions) {
          const prevDecision = upgradeTarget?.permissions[scope];
          permSelections[scope] =
            prevDecision ?? result.defaultPermissions[scope] ?? "ask";
        }
      } catch (err) {
        if (seq !== previewSeq) return;
        preview = null;
        previewError =
          err instanceof Error ? err.message : t("Failed to read plugin manifest.");
      } finally {
        if (seq === previewSeq) {
          loading = false;
          syncState();
        }
      }
    };

    const finish = (
      result: {
        source: InstallSource;
        sourcePath: string;
        permissions: Partial<Record<PluginPermission, PluginPermissionDecision>>;
        secrets?: Record<string, string>;
      } | null,
    ): void => {
      for (const dd of activeDropdowns) dd.dispose();
      activeDropdowns.length = 0;
      window.removeEventListener("keydown", onKeyDown);
      releaseModal();
      overlay.remove();
      resolve(result);
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    cancelBtn.addEventListener("click", () => finish(null));

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!preview || preview.conflictReason) return;
      const cleanedSecrets: Record<string, string> = {};
      for (const key of preview.requiredSecrets) {
        const val = secretValues[key]?.trim();
        if (val) cleanedSecrets[key] = val;
      }
      finish({
        source,
        sourcePath: preview.sourcePath,
        permissions: { ...permSelections },
        ...(Object.keys(cleanedSecrets).length > 0 ? { secrets: cleanedSecrets } : {}),
      });
    });

    queueMicrotask(() => {
      if (isOfficialPreloaded) {
        if (!confirmBtn.disabled) confirmBtn.focus();
        else cancelBtn.focus();
      } else {
        pathInput.focus();
      }
    });
  });
}

export function showPluginDeleteDialog(options: {
  displayName: string;
  isLinked: boolean;
}): Promise<{ confirmed: boolean; purgeData: boolean }> {
  const dialog = document.createElement("dialog");
  dialog.className = "message-panel";
  dialog.dataset.tone = "danger";
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "plugin-delete-title");

  const form = document.createElement("form");
  form.method = "dialog";

  const content = document.createElement("div");
  content.className = "message-panel-content";

  const icon = document.createElement("span");
  icon.className = "message-panel-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.style.setProperty(
    "--panel-artwork",
    `url("data:image/svg+xml,${messagePanelArtwork("Trash2")}")`,
  );

  const copy = document.createElement("div");
  copy.className = "message-panel-copy";

  const title = document.createElement("h2");
  title.id = "plugin-delete-title";
  title.textContent = t("Delete “{name}”?", { name: options.displayName });

  const msg = document.createElement("p");
  msg.textContent = options.isLinked
    ? t("Removes the plugin registration and stops its process. The linked source directory on disk is not deleted.")
    : t("Removes the plugin registration and stops its process.");

  const purgeLabel = document.createElement("label");
  purgeLabel.className = "mcp-dialog-check plugin-delete-purge-check";
  const purgeInput = document.createElement("input");
  purgeInput.type = "checkbox";
  purgeInput.checked = false;
  const purgeText = document.createElement("span");
  purgeText.textContent = `${t("Also delete plugin data")} (\${PLUGIN_DATA})`;
  purgeLabel.append(purgeInput, purgeText);

  copy.append(title, msg, purgeLabel);
  content.append(icon, copy);

  const actions = document.createElement("div");
  actions.className = "message-panel-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "message-panel-button";
  cancelBtn.type = "submit";
  cancelBtn.value = "cancel";
  cancelBtn.textContent = t("Cancel");
  cancelBtn.autofocus = true;

  const confirmBtn = document.createElement("button");
  confirmBtn.className = "message-panel-button message-panel-accept action-danger";
  confirmBtn.type = "submit";
  confirmBtn.value = "confirm";
  confirmBtn.textContent = t("Delete");

  actions.append(cancelBtn, confirmBtn);
  form.append(content, actions);
  dialog.append(form);
  dialog.addEventListener("keydown", (event) => event.stopPropagation());
  document.body.append(dialog);

  try {
    dialog.showModal();
  } catch (error) {
    dialog.remove();
    throw error;
  }

  const releaseModal = claimDevModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        releaseModal();
        const confirmed = dialog.returnValue === "confirm";
        const purgeData = confirmed && purgeInput.checked;
        dialog.remove();
        resolve({ confirmed, purgeData });
      },
      { once: true },
    );
  });
}
