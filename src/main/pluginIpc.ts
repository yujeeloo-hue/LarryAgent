import { BrowserWindow, dialog, ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { loadUserMemory, setUserMemoryProfile } from "../memory/store.js";
import {
  loadProjectMemory,
  setProjectMemoryBody,
} from "../projectMemory/store.js";
import { createHostPluginLlmCompleter } from "../plugins/llmBridge.js";
import {
  createOfficialPluginCatalogService,
  type OfficialPluginCatalogService,
} from "../plugins/catalog.js";
import { pluginRuntime } from "../plugins/runtime.js";
import { DEFAULT_UPDATE_SERVER_URL } from "../settings/updateServerUrl.js";
import type {
  PluginActivationMode,
  PluginCocoEmitEventResult,
  PluginCocoWakeEvent,
  PluginEmbeddedBrowserViewportRequest,
  PluginEmbeddedBrowserViewportResult,
  PluginEvent,
  PluginInstallCommitRequest,
  PluginInstallPreviewRequest,
  PluginOpenSurfaceRequest,
  PluginPermission,
  PluginPermissionDecision,
  PluginUpgradeCommitRequest,
} from "../plugins/types.js";
import type { JsonObject } from "../session/types.js";
import { checkToolPermission } from "../tools/permissions.js";
import { getTool } from "../tools/registry.js";
import { appNotify } from "./appNotify.js";
import type { BuiltInBrowserManager } from "./browser/manager.js";
import { urlMatchesAnyPattern } from "./browser/pluginInjections.js";
import { registerMcpAppDocument } from "./mcpAppProtocol.js";
import {
  broadcastPluginWindowsEnvironment,
  closeAllPluginWindows,
  closePluginWindows,
  openPluginWindow,
} from "./pluginWindows.js";
import { resolveClient, type SessionStore } from "./sessionRuntime.js";

export type PluginIpcDeps = {
  appDataRoot: string;
  store: SessionStore;
  getMainWindow: () => BrowserWindow | null;
  getBuiltInBrowser?: () => BuiltInBrowserManager | null;
  getUpdateServerUrl?: () => Promise<string>;
  broadcast: (channel: string, payload: unknown) => void;
  resumeSessionWith: (sessionId: string, userText: string) => void;
  cocoNotice: (id: string, text: string) => void;
  emitCocoEvent?: (event: PluginCocoWakeEvent) => Promise<PluginCocoEmitEventResult>;
};

let activeOfficialCatalogService: OfficialPluginCatalogService | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function registerPluginIpc(deps: PluginIpcDeps): void {
  let cachedActiveWorkspaceId: string | null = null;
  let cachedActiveSessionId: string | null = null;

  const resolveWorkspacePath = (workspaceId?: string): string | null => {
    const workspaces = deps.store.listWorkspaces();
    const targetId = workspaceId ?? cachedActiveWorkspaceId;
    if (targetId) {
      const hit = workspaces.find((w) => w.id === targetId);
      if (hit) return hit.path;
    }
    return workspaces[0]?.path ?? null;
  };

  const confirmPluginAction = async (params: {
    pluginDir: string;
    permission: PluginPermission;
    summary: string;
    detail?: Record<string, unknown>;
  }): Promise<boolean> => {
    const parent = deps.getMainWindow();
    const detailLines = params.detail
      ? JSON.stringify(params.detail, null, 2).slice(0, 800)
      : "";
    const opts = {
      type: "question" as const,
      buttons: ["Allow Once", "Deny"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: `Plugin Permission — ${params.pluginDir}`,
      message: params.summary,
      ...(detailLines ? { detail: detailLines } : {}),
    };
    const res =
      parent && !parent.isDestroyed()
        ? await dialog.showMessageBox(parent, opts)
        : await dialog.showMessageBox(opts);
    return res.response === 0;
  };

  pluginRuntime.configure({
    appDataRoot: deps.appDataRoot,
    ports: {
      isHeadless: false,
      getActiveWorkspaceId: () => cachedActiveWorkspaceId,
      getActiveWorkspacePath: () => resolveWorkspacePath(),
      confirmPluginAction,
      readMemory: async ({ scope, workspaceId }) => {
        const result: Record<string, unknown> = {};
        if (scope === "user" || scope === "all") {
          const userMem = await loadUserMemory();
          result.user = {
            profile: userMem.profile,
            updatedAt: userMem.updatedAt,
          };
        }
        if (scope === "project" || scope === "all") {
          const wsPath = resolveWorkspacePath(workspaceId);
          if (wsPath) {
            const proj = await loadProjectMemory(wsPath);
            // Explicitly excludes DEPLOY.md — only PROJECT.md body is exposed.
            result.project = {
              workspacePath: proj.workspacePath,
              body: proj.body,
              updatedAt: proj.updatedAt,
            };
          }
        }
        return result;
      },
      writeMemory: async ({ scope, content, workspaceId }) => {
        if (scope === "user") {
          const updated = await setUserMemoryProfile(content);
          return { ok: true, updatedAt: updated.updatedAt };
        }
        const wsPath = resolveWorkspacePath(workspaceId);
        if (!wsPath) {
          throw new Error("No active workspace available for project memory write.");
        }
        const updated = await setProjectMemoryBody(wsPath, content);
        return { ok: true, updatedAt: updated.updatedAt };
      },
      readSession: async ({ sessionId, query, limit }) => {
        if (sessionId) {
          const sess = deps.store.getSession(sessionId);
          if (!sess) return null;
          return {
            id: sess.id,
            title: sess.title,
            workspaceId: sess.workspaceId,
            workspacePath: sess.workspacePath,
            status: sess.status,
            messageCount: sess.messages.length,
            messages: sess.messages.slice(-(limit ?? 20)),
          };
        }
        const all = deps.store.listSessions(false);
        const q = query?.trim().toLowerCase() ?? "";
        const filtered = q
          ? all.filter((s) => `${s.title} ${s.workspacePath}`.toLowerCase().includes(q))
          : all;
        return {
          sessions: filtered.slice(0, limit ?? 20),
        };
      },
      wakeSession: async ({ sessionId, workspaceId, text }) => {
        if (sessionId) {
          deps.resumeSessionWith(sessionId, text);
          return { ok: true, sessionId };
        }
        const started = await deps.store.startTurn({
          userText: text,
          fullPermissions: false,
          ...(workspaceId ? { workspaceId } : {}),
        });
        return { ok: true, sessionId: started.sessionId };
      },
      getSessionWorkspaceId: (sessionId) => {
        const sess = deps.store.getSession(sessionId);
        return sess ? sess.workspaceId : null;
      },
      deliverSessionCallback: async ({ event }) =>
        deps.store.deliverPluginCallback(event),
      emitCocoEvent: async ({ event }) => {
        if (!deps.emitCocoEvent) {
          throw new Error("CoCo event bridge is unavailable.");
        }
        return deps.emitCocoEvent(event);
      },
      callBuiltinTool: async ({ pluginDir, toolName, arguments: args, workspacePath }) => {
        const registered = getTool(toolName);
        if (!registered) {
          throw new Error(`Unknown built-in tool: ${toolName}`);
        }
        const wsPath = workspacePath ?? resolveWorkspacePath() ?? process.cwd();
        const decision = await checkToolPermission({
          toolName: registered.definition.name,
          defaultLevel: registered.definition.defaultPermissionLevel,
          arguments: args as JsonObject,
          workspacePath: wsPath,
          ...(registered.definition.assessRisk
            ? { assessRisk: registered.definition.assessRisk }
            : {}),
          gate: {
            // Never inherit session Bypass!
            fullPermissionsEnabled: false,
            reviewHighRisk: true,
            enableFullPermissions: () => {},
            requestConfirmation: async (req) =>
              confirmPluginAction({
                pluginDir,
                permission: "tools.invoke",
                summary: `Plugin "${pluginDir}" wants to execute "${req.toolName}".`,
                detail: {
                  source: req.source ?? "ask_level",
                  ...(req.risk ? { risk: req.risk } : {}),
                  arguments: req.arguments,
                },
              }),
            requestUserAsk: async () => null,
          },
        });
        if (!decision.allowed) {
          throw new Error(
            decision.detail?.reason ?? `Tool "${toolName}" was not permitted.`,
          );
        }
        return registered.execute(args as JsonObject, {
          sessionId: `plugin:${pluginDir}`,
          workspacePath: wsPath,
          fullPermissionsEnabled: false,
          signal: new AbortController().signal,
        });
      },
      completeLlm: createHostPluginLlmCompleter({
        resolveClientForPlugin: async (_pluginDir, llmProviderId) => {
          const wsPath = resolveWorkspacePath() ?? "";
          return resolveClient(
            deps.appDataRoot,
            wsPath,
            llmProviderId ?? undefined,
            { fallbackIfMissing: !llmProviderId },
          );
        },
      }),
      notify: async ({ pluginDir, channel, title, body, sessionId }) => {
        if (channel === "coco") {
          deps.cocoNotice(`plugin:${pluginDir}:${randomUUID()}`, `[${title}] ${body}`);
          return { ok: true, channel: "coco" };
        }
        appNotify({
          title,
          body,
          inbox: true,
          ...(sessionId ? { sessionId } : {}),
        });
        return { ok: true, channel: "toast" };
      },
      listBrowserTabs: ({ pluginDir, urlPatterns }) => {
        const browser = deps.getBuiltInBrowser?.();
        if (!browser) return [];
        const declaredPatterns = pluginRuntime.getPluginUrlScope(pluginDir);
        const tabs = browser.listTabsForPlugin(pluginDir, declaredPatterns);
        if (urlPatterns && urlPatterns.length > 0) {
          return tabs.filter((tab) => urlMatchesAnyPattern(urlPatterns, tab.url));
        }
        return tabs;
      },
      openBrowserTab: async ({ pluginDir, request }) => {
        const browser = deps.getBuiltInBrowser?.();
        if (!browser) {
          throw new Error("Built-in browser is unavailable.");
        }
        const declaredPatterns = pluginRuntime.getPluginUrlScope(pluginDir);
        if (
          declaredPatterns.length > 0 &&
          !urlMatchesAnyPattern(declaredPatterns, request.url)
        ) {
          throw new Error(
            `URL "${request.url}" is outside plugin "${pluginDir}" declared URL scope.`,
          );
        }
        const targetSessionId =
          request.sessionId?.trim() ||
          cachedActiveSessionId ||
          browser.getAttachedSessionId() ||
          deps.store.listSessions(false)[0]?.id ||
          null;
        if (!targetSessionId) {
          throw new Error(
            "No active conversation session is available to host a built-in browser tab.",
          );
        }
        return browser.openOrReuseTabForPlugin({
          url: request.url,
          sessionId: targetSessionId,
          ...(request.reuseHosts ? { reuseHosts: request.reuseHosts } : {}),
          ...(request.reveal !== undefined ? { reveal: request.reveal } : {}),
          ...(request.focus !== undefined ? { focus: request.focus } : {}),
        });
      },
      sendBrowserSignal: async ({ pluginDir, request }) => {
        const browser = deps.getBuiltInBrowser?.();
        if (!browser) {
          throw new Error("Built-in browser is unavailable.");
        }
        return browser.sendPluginSignalCommand(pluginDir, request);
      },
    },
    onOpenSurface: async ({ dir, surfaceType, entrypoint, plugin, toolArgs }) => {
      if (surfaceType === "window" || entrypoint.type === "window") {
        if (!entrypoint.entry) {
          throw new Error(`Window entrypoint "${entrypoint.id}" is missing entry path.`);
        }
        await openPluginWindow({
          pluginDir: dir,
          installPath: plugin.installPath,
          windowId: entrypoint.id,
          title: entrypoint.title,
          entry: entrypoint.entry,
          ...(entrypoint.width !== undefined ? { width: entrypoint.width } : {}),
          ...(entrypoint.height !== undefined ? { height: entrypoint.height } : {}),
          cspOrigins: plugin.cspOrigins,
          parent: deps.getMainWindow(),
          env: pluginRuntime.getEnvironment(),
        });
        return;
      }

      deps.broadcast("plugin:openSurface", {
        dir,
        surfaceType: entrypoint.type === "global" ? "global" : "aux_pane",
        entrypoint,
        pluginDisplayName: plugin.displayName,
        ...(toolArgs ? { toolArgs } : {}),
      });
    },
    onClosePluginSurfaces: async (pluginDir) => {
      deps.getBuiltInBrowser?.()?.destroyPluginEmbeddedView(pluginDir);
      await closePluginWindows(pluginDir);
      deps.broadcast("plugin:closeSurfaces", { dir: pluginDir });
    },
    onEnvironmentChanged: (env) => {
      broadcastPluginWindowsEnvironment(env);
    },
    onBrowserInjectionsChanged: (entries) => {
      deps.getBuiltInBrowser?.()?.setPluginBrowserInjections(entries);
    },
  });

  // Track active workspace for `on_workspace` lifecycle
  void deps.store.getActiveWorkspaceId().then((id) => {
    cachedActiveWorkspaceId = id;
  });

  ipcMain.handle("plugins:list", () => pluginRuntime.list());
  ipcMain.handle("plugins:reload", () => pluginRuntime.reloadFromDisk());

  const officialCatalog = createOfficialPluginCatalogService({
    getUpdateServerUrl:
      deps.getUpdateServerUrl ?? (() => Promise.resolve(DEFAULT_UPDATE_SERVER_URL)),
    previewInstall: (req) => pluginRuntime.previewInstall(req),
  });
  activeOfficialCatalogService = officialCatalog;

  ipcMain.handle("plugins:listOfficialCatalog", (_event, opts: unknown) => {
    const force = isRecord(opts) && opts.force === true;
    return officialCatalog.listCatalog(force ? { force: true } : undefined);
  });

  ipcMain.handle("plugins:prepareOfficialInstall", (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.slug !== "string" || !req.slug.trim()) {
      throw new Error("Invalid official plugin install request.");
    }
    const upgradeDir =
      typeof req.upgradeDir === "string" && req.upgradeDir.trim()
        ? req.upgradeDir.trim()
        : undefined;
    return officialCatalog.prepareInstall({
      slug: req.slug.trim(),
      ...(upgradeDir ? { upgradeDir } : {}),
    });
  });

  ipcMain.handle("plugins:discardPreparedOfficialInstall", (_event, stagePath: unknown) => {
    if (typeof stagePath !== "string" || !stagePath.trim()) return false;
    return officialCatalog.discardPrepared(stagePath);
  });

  ipcMain.handle("plugins:pickSource", async (_event, source: unknown) => {
    const parent = deps.getMainWindow();
    const isArchive = source === "archive";
    const opts = isArchive
      ? {
          title: "Select plugin archive (.zip / .plugin / .larryplugin)",
          properties: ["openFile" as const],
          filters: [
            { name: "Plugin Archive", extensions: ["zip", "plugin", "larryplugin"] },
          ],
        }
      : {
          title: "Select plugin folder",
          properties: ["openDirectory" as const],
        };
    const res =
      parent && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, opts)
        : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0] ?? null;
  });

  ipcMain.handle("plugins:previewInstall", (_event, req: unknown) => {
    if (!isRecord(req)) throw new Error("Invalid install preview request.");
    return pluginRuntime.previewInstall(req as PluginInstallPreviewRequest);
  });

  ipcMain.handle("plugins:commitInstall", (_event, req: unknown) => {
    if (!isRecord(req)) throw new Error("Invalid install commit request.");
    return pluginRuntime.commitInstall(req as PluginInstallCommitRequest);
  });

  ipcMain.handle("plugins:commitUpgrade", (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string" || !req.dir.trim()) {
      throw new Error("Invalid upgrade commit request.");
    }
    return pluginRuntime.commitUpgrade(req as PluginUpgradeCommitRequest);
  });

  ipcMain.handle("plugins:uninstall", async (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string") {
      throw new Error("Invalid plugin uninstall request.");
    }
    await pluginRuntime.uninstall(req.dir, req.purgeData === true);
    return true;
  });

  ipcMain.handle("plugins:setEnabled", (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string" || typeof req.enabled !== "boolean") {
      throw new Error("Invalid plugin setEnabled request.");
    }
    return pluginRuntime.setEnabled(req.dir, req.enabled);
  });

  ipcMain.handle("plugins:start", (_event, dir: unknown) => {
    if (typeof dir !== "string" || !dir.trim()) throw new Error("Invalid plugin dir.");
    return pluginRuntime.startPlugin(dir.trim());
  });

  ipcMain.handle("plugins:stop", (_event, dir: unknown) => {
    if (typeof dir !== "string" || !dir.trim()) throw new Error("Invalid plugin dir.");
    return pluginRuntime.stopPlugin(dir.trim());
  });

  ipcMain.handle("plugins:restart", (_event, dir: unknown) => {
    if (typeof dir !== "string" || !dir.trim()) throw new Error("Invalid plugin dir.");
    return pluginRuntime.restartPlugin(dir.trim());
  });

  ipcMain.handle("plugins:setPermission", (_event, req: unknown) => {
    if (
      !isRecord(req) ||
      typeof req.dir !== "string" ||
      typeof req.permission !== "string" ||
      typeof req.decision !== "string"
    ) {
      throw new Error("Invalid plugin setPermission request.");
    }
    return pluginRuntime.setPermission(
      req.dir,
      req.permission as PluginPermission,
      req.decision as PluginPermissionDecision,
    );
  });

  ipcMain.handle("plugins:setActivation", (_event, req: unknown) => {
    if (
      !isRecord(req) ||
      typeof req.dir !== "string" ||
      typeof req.activation !== "string"
    ) {
      throw new Error("Invalid plugin setActivation request.");
    }
    return pluginRuntime.setActivation(
      req.dir,
      req.activation as PluginActivationMode,
    );
  });

  ipcMain.handle("plugins:setLlmProvider", (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string") {
      throw new Error("Invalid plugin setLlmProvider request.");
    }
    const providerId =
      typeof req.providerId === "string" && req.providerId.trim()
        ? req.providerId.trim()
        : null;
    return pluginRuntime.setLlmProvider(req.dir, providerId);
  });

  ipcMain.handle("plugins:setHookAllowFailClosed", (_event, req: unknown) => {
    if (
      !isRecord(req) ||
      typeof req.dir !== "string" ||
      typeof req.allowFailClosed !== "boolean"
    ) {
      throw new Error("Invalid plugin setHookAllowFailClosed request.");
    }
    return pluginRuntime.setHookAllowFailClosed(req.dir, req.allowFailClosed);
  });

  ipcMain.handle("plugins:approveUpdate", (_event, dir: unknown) => {
    if (typeof dir !== "string" || !dir.trim()) throw new Error("Invalid plugin dir.");
    return pluginRuntime.approveUpdate(dir.trim());
  });

  ipcMain.handle("plugins:setSecret", (_event, req: unknown) => {
    if (
      !isRecord(req) ||
      typeof req.dir !== "string" ||
      typeof req.name !== "string" ||
      typeof req.value !== "string"
    ) {
      throw new Error("Invalid plugin setSecret request.");
    }
    return pluginRuntime.setSecret(req.dir, req.name, req.value);
  });

  ipcMain.handle("plugins:updateScope", (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string" || !Array.isArray(req.workspaceIds)) {
      throw new Error("Invalid plugin updateScope request.");
    }
    return pluginRuntime.updateScope(
      req.dir,
      req.workspaceIds.filter((w): w is string => typeof w === "string"),
    );
  });

  ipcMain.handle("plugins:resetHookCircuit", (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string") {
      throw new Error("Invalid plugin resetHookCircuit request.");
    }
    return pluginRuntime.resetHookCircuit(
      req.dir,
      typeof req.hookId === "string" ? req.hookId : undefined,
    );
  });

  ipcMain.handle("plugins:openSurface", async (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.dir !== "string") {
      throw new Error("Invalid plugin openSurface request.");
    }
    await pluginRuntime.openSurface(req as PluginOpenSurfaceRequest);
    return true;
  });

  ipcMain.handle("plugins:readAppResource", async (_event, req: unknown) => {
    if (
      !isRecord(req) ||
      typeof req.pluginDir !== "string" ||
      typeof req.serverId !== "string" ||
      typeof req.resourceUri !== "string"
    ) {
      throw new Error("Invalid plugin readAppResource request.");
    }
    const payload = await pluginRuntime.readAppResource({
      pluginDir: req.pluginDir,
      serverId: req.serverId,
      resourceUri: req.resourceUri,
    });
    const frameUrl = registerMcpAppDocument(payload.html, payload.cspHeader);
    return { ...payload, frameUrl };
  });

  ipcMain.handle("plugins:callAppTool", (_event, req: unknown) => {
    if (
      !isRecord(req) ||
      typeof req.pluginDir !== "string" ||
      typeof req.serverId !== "string" ||
      typeof req.toolName !== "string"
    ) {
      throw new Error("Invalid plugin callAppTool request.");
    }
    const args = isRecord(req.arguments) ? (req.arguments as JsonObject) : {};
    const meta: Record<string, unknown> = {};
    if (cachedActiveSessionId) {
      meta["online.larryagent/sessionId"] = cachedActiveSessionId;
    }
    if (cachedActiveWorkspaceId) {
      meta["online.larryagent/workspaceId"] = cachedActiveWorkspaceId;
    }
    return pluginRuntime.callAppTool({
      pluginDir: req.pluginDir,
      serverId: req.serverId,
      toolName: req.toolName,
      arguments: args,
      ...(Object.keys(meta).length > 0 ? { meta } : {}),
    });
  });

  ipcMain.handle("plugins:dispatchEvent", async (_event, req: unknown) => {
    if (!isRecord(req) || typeof req.topic !== "string") {
      throw new Error("Invalid plugin event.");
    }
    await pluginRuntime.dispatchEvent(req as PluginEvent);
    return true;
  });

  ipcMain.handle("plugins:notifyWorkspaceActivated", async (_event, workspaceId: unknown) => {
    const id = typeof workspaceId === "string" && workspaceId.trim() ? workspaceId.trim() : null;
    cachedActiveWorkspaceId = id;
    await pluginRuntime.onWorkspaceActivated(id);
    return true;
  });

  ipcMain.handle("plugins:notifySessionActivated", (_event, sessionId: unknown) => {
    const id = typeof sessionId === "string" && sessionId.trim() ? sessionId.trim() : null;
    cachedActiveSessionId = id;
    return true;
  });

  ipcMain.handle(
    "plugins:setDockBadge",
    (
      _event,
      raw: unknown,
    ): import("../plugins/types.js").PluginSetDockBadgeResult => {
      if (!isRecord(raw) || typeof raw.pluginDir !== "string" || !raw.pluginDir.trim()) {
        throw new Error("Invalid plugin dock badge request.");
      }
      const pluginDir = raw.pluginDir.trim();
      const rawCount = raw.count === null ? 0 : raw.count;
      if (typeof rawCount !== "number" || !Number.isFinite(rawCount)) {
        throw new Error("Dock badge count must be a finite number.");
      }
      const entrypointId =
        typeof raw.entrypointId === "string" && raw.entrypointId.trim()
          ? raw.entrypointId.trim().slice(0, 128)
          : undefined;
      return pluginRuntime.setDockBadge(pluginDir, {
        count: rawCount,
        ...(entrypointId ? { entrypointId } : {}),
      });
    },
  );

  ipcMain.handle(
    "plugins:setEmbeddedBrowserViewport",
    async (_event, raw: unknown): Promise<PluginEmbeddedBrowserViewportResult> => {
      if (!isRecord(raw) || typeof raw.pluginDir !== "string" || !raw.pluginDir.trim()) {
        return { ok: false, error: "Invalid embedded browser viewport request." };
      }
      const req = raw as PluginEmbeddedBrowserViewportRequest;
      const pluginDir = req.pluginDir.trim();
      const browser = deps.getBuiltInBrowser?.();
      if (!browser) {
        return { ok: false, error: "Built-in browser is unavailable." };
      }
      if (!pluginRuntime.hasAllowedPermission(pluginDir, "browser.inject")) {
        if (!req.visible) {
          browser.destroyPluginEmbeddedView(pluginDir);
        }
        return {
          ok: false,
          permissionRequired: "browser.inject",
          error: `Permission "browser.inject" is required for plugin "${pluginDir}".`,
        };
      }
      if (typeof req.url === "string" && req.url.trim()) {
        const declaredPatterns = pluginRuntime.getPluginUrlScope(pluginDir);
        if (
          declaredPatterns.length > 0 &&
          !urlMatchesAnyPattern(declaredPatterns, req.url.trim())
        ) {
          return {
            ok: false,
            error: `URL "${req.url}" is outside plugin "${pluginDir}" declared URL scope.`,
          };
        }
      }
      return browser.setPluginEmbeddedViewport({
        pluginDir,
        visible: req.visible === true,
        ...(typeof req.x === "number" ? { x: req.x } : {}),
        ...(typeof req.y === "number" ? { y: req.y } : {}),
        ...(typeof req.width === "number" ? { width: req.width } : {}),
        ...(typeof req.height === "number" ? { height: req.height } : {}),
        ...(typeof req.borderRadius === "number" ? { borderRadius: req.borderRadius } : {}),
        ...(typeof req.url === "string" ? { url: req.url } : {}),
        ...(Array.isArray(req.reuseHosts)
          ? {
              reuseHosts: req.reuseHosts.filter(
                (h): h is string => typeof h === "string" && h.trim().length > 0,
              ),
            }
          : {}),
        ...(req.action ? { action: req.action } : {}),
      });
    },
  );
}

export async function startPluginsRuntime(): Promise<void> {
  await pluginRuntime.start();
}

export async function shutdownPluginsRuntime(): Promise<void> {
  await activeOfficialCatalogService?.cleanupAll();
  activeOfficialCatalogService = null;
  await closeAllPluginWindows();
  await pluginRuntime.shutdown();
}
