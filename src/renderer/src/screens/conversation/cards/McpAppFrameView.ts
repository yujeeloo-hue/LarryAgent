import { AppWindowMac, RefreshCw } from "lucide";
import { createLucideIcon } from "../../../ui/originalIcons.js";
import { onCardDispose } from "./cardResources.js";
import {
  dispatchPluginModelContext,
  dispatchPluginOpenSurface,
  dispatchPluginSendMessage,
} from "../../../state/pluginUiRegistry.js";
import { normalizePluginDockBadgeCount } from "../../../../../plugins/types.js";
import { t } from "../../../../../i18n/t.js";
import "./mcp-app-frame.css";

const SEP_1865_PROTOCOL_VERSION = "2025-06-18";
const MIN_INLINE_HEIGHT_PX = 120;
const MAX_INLINE_HEIGHT_PX = 720;
const MAX_CONCURRENT_APP_TOOL_CALLS = 24;

export type McpAppFrameOptions = {
  mode: "inline" | "pane";
  pluginDir: string;
  pluginDisplayName: string;
  serverId: string;
  resourceUri: string;
  toolName?: string;
  toolInput?: Record<string, unknown>;
  toolResult?: unknown;
  auxPaneEntrypointId?: string;
  registerCardCleanup?: boolean;
};

export type McpAppFrameHandle = {
  root: HTMLElement;
  pushToolUpdate: (update: {
    toolInput?: Record<string, unknown>;
    toolResult?: unknown;
  }) => void;
  setVisible: (visible: boolean) => void;
  reload: () => void;
  dispose: () => void;
};

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

function readHostContext(): Record<string, unknown> {
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  const theme = docEl?.getAttribute("data-theme") === "light" ? "light" : "dark";
  const locale = docEl?.lang || "en";
  const language = locale.toLowerCase().startsWith("zh") ? "zh" : "en";
  const platform =
    typeof window !== "undefined" && typeof window.jellybot?.platform === "string"
      ? window.jellybot.platform
      : "unknown";
  const styles: Record<string, string> = {};
  if (docEl && typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const cs = window.getComputedStyle(docEl);
    for (const token of [
      "--bg",
      "--bg-elevated",
      "--surface-2",
      "--fg",
      "--fg-muted",
      "--fg-dim",
      "--border",
      "--border-solid",
      "--tint-rgb",
      "--hover",
      "--active",
      "--row-hover",
      "--accent",
      "--accent-rgb",
      "--on-accent",
      "--button-primary-bg",
      "--button-primary-bg-hover",
      "--button-primary-fg",
      "--button-danger-bg",
      "--button-danger-fg",
      "--button-danger-border",
      "--button-ghost-hover-bg",
      "--button-ghost-danger-hover-bg",
      "--danger",
      "--danger-text",
      "--danger-bg",
      "--success",
      "--success-text",
      "--success-bg",
      "--warn",
      "--warn-text",
      "--warn-bg",
      "--link",
      "--code-surface",
      "--code-border",
      "--font-ui",
      "--font-mono",
    ]) {
      const value = cs.getPropertyValue(token).trim();
      if (value) styles[token] = value;
    }
  }
  return {
    theme,
    language,
    locale,
    platform,
    ...(styles["--accent"] ? { accent: styles["--accent"] } : {}),
    ...(styles["--on-accent"] ? { onAccent: styles["--on-accent"] } : {}),
    styles: { variables: styles },
  };
}

function extractContextText(params: Record<string, unknown>): {
  label: string;
  content: string;
} {
  const rawLabel =
    typeof params.label === "string" && params.label.trim()
      ? params.label.trim()
      : "";
  const contentBlocks = Array.isArray(params.content) ? params.content : [];
  const textParts: string[] = [];
  for (const block of contentBlocks) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      textParts.push((block as { text: string }).text);
    }
  }
  let content = textParts.join("\n").trim();
  if (!content && params.structuredContent !== undefined) {
    try {
      content = JSON.stringify(params.structuredContent);
    } catch {
      content = String(params.structuredContent);
    }
  }
  if (!content && typeof params.text === "string") {
    content = params.text.trim();
  }
  const label = rawLabel || (content.length > 36 ? `${content.slice(0, 35)}…` : content);
  return { label, content };
}

export function createMcpAppFrame(options: McpAppFrameOptions): McpAppFrameHandle {
  const root = document.createElement("div");
  root.className = `mcp-app-shell ${options.mode === "pane" ? "is-pane" : "is-inline"}`;
  root.dataset.pluginDir = options.pluginDir;
  root.dataset.resourceUri = options.resourceUri;

  if (options.mode === "inline") {
    const head = document.createElement("div");
    head.className = "mcp-app-head";

    const left = document.createElement("div");
    left.className = "mcp-app-head-left";
    const strong = document.createElement("strong");
    strong.textContent = options.pluginDisplayName;
    left.append(strong);
    if (options.toolName) {
      const sep = document.createTextNode(" · ");
      const code = document.createElement("code");
      code.textContent = options.toolName;
      left.append(sep, code);
    }

    const actions = document.createElement("div");
    actions.className = "mcp-app-head-actions";

    if (options.auxPaneEntrypointId) {
      const openPaneBtn = document.createElement("button");
      openPaneBtn.type = "button";
      openPaneBtn.className = "mcp-app-head-btn";
      openPaneBtn.append(
        createLucideIcon(AppWindowMac, { size: 12 }),
        document.createTextNode(t("Open in Side Pane")),
      );
      openPaneBtn.addEventListener("click", () => {
        dispatchPluginOpenSurface({
          dir: options.pluginDir,
          surfaceType: "aux_pane",
          entrypointId: options.auxPaneEntrypointId!,
        });
      });
      actions.append(openPaneBtn);
    }

    const reloadBtn = document.createElement("button");
    reloadBtn.type = "button";
    reloadBtn.className = "mcp-app-head-btn";
    reloadBtn.title = t("Reload");
    reloadBtn.setAttribute("aria-label", t("Reload"));
    reloadBtn.append(createLucideIcon(RefreshCw, { size: 12 }));
    reloadBtn.addEventListener("click", () => void loadResource());
    actions.append(reloadBtn);

    head.append(left, actions);
    root.append(head);
  }

  const body = document.createElement("div");
  body.className = "mcp-app-body";

  const statusEl = document.createElement("div");
  statusEl.className = "mcp-app-status";
  statusEl.textContent = t("Loading plugin view…");

  const iframe = document.createElement("iframe");
  iframe.className = "mcp-app-iframe";
  // Opaque sandboxed origin: scripts allowed, no same-origin / top-navigation / forms / popups.
  iframe.setAttribute("sandbox", "allow-scripts");
  iframe.setAttribute("referrerpolicy", "no-referrer");
  iframe.setAttribute("title", options.pluginDisplayName);
  iframe.hidden = true;

  body.append(statusEl, iframe);
  root.append(body);

  let disposed = false;
  let initialized = false;
  let inFlightCalls = 0;
  let loadSeq = 0;
  let latestToolInput = options.toolInput;
  let latestToolResult = options.toolResult;
  let frameVisible = true;
  let embedUsed = false;
  let lastEmbedSig = "";
  let embedRaf: number | null = null;
  let embedState: {
    wantedVisible: boolean;
    rect: { x: number; y: number; width: number; height: number };
    borderRadius: number;
    url?: string;
    reuseHosts?: string[];
  } | null = null;

  const hasBlockingOverlay = (): boolean => {
    if (typeof document === "undefined" || !document.body) return false;
    return Boolean(
      document.body.querySelector(
        ".demo-anno-lightbox, .modal-backdrop, .confirm-modal-backdrop, .dialog-backdrop, .settings-overlay, .mcp-dialog-overlay, dialog[open], [data-blocks-native-views='1']",
      ),
    );
  };

  const pushEmbeddedViewport = async (
    action?: "sync" | "reload" | "back" | "forward" | "devtools",
    forceSend = false,
  ): Promise<import("../../../../../plugins/types.js").PluginEmbeddedBrowserViewportResult> => {
    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    if (typeof bridge?.setPluginEmbeddedBrowserViewport !== "function") {
      return { ok: false, error: "Embedded browser viewport bridge unavailable." };
    }
    if (!embedState) {
      if (!embedUsed && !forceSend) return { ok: true, visible: false };
      lastEmbedSig = "hidden";
      return bridge.setPluginEmbeddedBrowserViewport({
        pluginDir: options.pluginDir,
        visible: false,
      });
    }

    const iframeRect = iframe.getBoundingClientRect();
    const hostVisible =
      !disposed &&
      frameVisible &&
      !iframe.hidden &&
      iframe.isConnected &&
      iframeRect.width >= 20 &&
      iframeRect.height >= 20 &&
      !hasBlockingOverlay();

    const wantVisible = embedState.wantedVisible && hostVisible;
    if (!wantVisible && !action) {
      if (!embedUsed && !forceSend && !embedState.url) {
        return { ok: true, visible: false };
      }
      const sig = `hidden|${embedState.url ?? ""}`;
      if (!forceSend && sig === lastEmbedSig) {
        return { ok: true, visible: false };
      }
      lastEmbedSig = sig;
      embedUsed = true;
      return bridge.setPluginEmbeddedBrowserViewport({
        pluginDir: options.pluginDir,
        visible: false,
        ...(embedState.url ? { url: embedState.url } : {}),
        ...(embedState.reuseHosts ? { reuseHosts: embedState.reuseHosts } : {}),
      });
    }

    const rx = Math.max(0, embedState.rect.x);
    const ry = Math.max(0, embedState.rect.y);
    const maxW = Math.max(0, iframeRect.width - rx);
    const maxH = Math.max(0, iframeRect.height - ry);
    const absX = Math.ceil(iframeRect.left + rx);
    const absY = Math.ceil(iframeRect.top + ry);
    const absW = Math.max(0, Math.floor(Math.min(embedState.rect.width, maxW)));
    const absH = Math.max(0, Math.floor(Math.min(embedState.rect.height, maxH)));
    const effectiveVisible = wantVisible && absW >= 20 && absH >= 20;

    const sig = `${effectiveVisible ? 1 : 0}|${absX},${absY},${absW},${absH}|${embedState.borderRadius}|${embedState.url ?? ""}`;
    if (!forceSend && !action && sig === lastEmbedSig) {
      return { ok: true, visible: effectiveVisible };
    }
    lastEmbedSig = sig;
    embedUsed = true;
    return bridge.setPluginEmbeddedBrowserViewport({
      pluginDir: options.pluginDir,
      visible: effectiveVisible,
      x: absX,
      y: absY,
      width: absW,
      height: absH,
      borderRadius: embedState.borderRadius,
      ...(embedState.url ? { url: embedState.url } : {}),
      ...(embedState.reuseHosts ? { reuseHosts: embedState.reuseHosts } : {}),
      ...(action ? { action } : {}),
    });
  };

  const scheduleEmbedSync = (): void => {
    if (disposed || !embedState) return;
    if (embedRaf !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      void pushEmbeddedViewport(undefined, false);
      return;
    }
    embedRaf = requestAnimationFrame(() => {
      embedRaf = null;
      void pushEmbeddedViewport(undefined, false);
    });
  };

  const postToFrame = (payload: Record<string, unknown>): void => {
    if (disposed || !iframe.contentWindow) return;
    try {
      iframe.contentWindow.postMessage(payload, "*");
    } catch {
      // Ignore postMessage failures on detached frames.
    }
  };

  const replySuccess = (id: string | number | null | undefined, result: unknown): void => {
    if (id === undefined) return;
    postToFrame({ jsonrpc: "2.0", id, result });
  };

  const replyError = (
    id: string | number | null | undefined,
    code: number,
    message: string,
  ): void => {
    if (id === undefined) return;
    postToFrame({ jsonrpc: "2.0", id, error: { code, message } });
  };

  const pushLatestToolNotifications = (): void => {
    if (!initialized || disposed) return;
    if (latestToolInput !== undefined) {
      postToFrame({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-input",
        params: { arguments: latestToolInput },
      });
    }
    if (latestToolResult !== undefined) {
      postToFrame({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params: latestToolResult as Record<string, unknown>,
      });
    }
  };

  const handleMessage = (event: MessageEvent): void => {
    if (disposed || !iframe.contentWindow || event.source !== iframe.contentWindow) return;
    const msg = event.data as JsonRpcRequest | null;
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return;
    }

    const params =
      msg.params && typeof msg.params === "object" ? msg.params : {};

    switch (msg.method) {
      case "ui/initialize": {
        const supportsEmbed =
          options.mode === "pane" &&
          typeof window !== "undefined" &&
          typeof window.jellybot?.setPluginEmbeddedBrowserViewport === "function";
        const supportsDockBadge =
          typeof window !== "undefined" &&
          typeof window.jellybot?.setPluginDockBadge === "function";
        replySuccess(msg.id, {
          protocolVersion: SEP_1865_PROTOCOL_VERSION,
          hostInfo: { name: "Larry Agent", version: "1.0.0" },
          hostCapabilities: {
            openLinks: {},
            modelContext: {},
            message: {},
            toolCalls: {},
            ...(supportsEmbed ? { embeddedBrowser: {} } : {}),
            ...(supportsDockBadge ? { dockBadge: {} } : {}),
          },
          hostContext: readHostContext(),
        });
        return;
      }

      case "ui/notifications/initialized": {
        initialized = true;
        pushLatestToolNotifications();
        return;
      }

      case "ui/size-changed": {
        if (options.mode === "inline") {
          const height = Number(params.height);
          if (Number.isFinite(height) && height > 0) {
            const clamped = Math.max(
              MIN_INLINE_HEIGHT_PX,
              Math.min(MAX_INLINE_HEIGHT_PX, Math.round(height)),
            );
            iframe.style.height = `${clamped}px`;
          }
        }
        return;
      }

      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name.trim() : "";
        const toolArgs =
          params.arguments && typeof params.arguments === "object"
            ? (params.arguments as Record<string, unknown>)
            : {};
        if (!toolName) {
          replyError(msg.id, -32602, "tools/call requires a tool name");
          return;
        }
        if (inFlightCalls >= MAX_CONCURRENT_APP_TOOL_CALLS) {
          replyError(msg.id, -32003, "Too many concurrent tools/call requests");
          return;
        }
        const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
        if (typeof bridge?.callPluginAppTool !== "function") {
          replyError(msg.id, -32003, "Plugin app tool bridge unavailable");
          return;
        }
        inFlightCalls += 1;
        void bridge
          .callPluginAppTool({
            pluginDir: options.pluginDir,
            serverId: options.serverId,
            toolName,
            arguments: toolArgs,
          })
          .then((result) => {
            if (!disposed) replySuccess(msg.id, result);
          })
          .catch((err) => {
            if (!disposed) {
              replyError(
                msg.id,
                -32003,
                err instanceof Error ? err.message : String(err),
              );
            }
          })
          .finally(() => {
            inFlightCalls = Math.max(0, inFlightCalls - 1);
          });
        return;
      }

      case "ui/update-model-context": {
        const { label, content } = extractContextText(params);
        if (content) {
          dispatchPluginModelContext({
            id: `${options.pluginDir}:${options.resourceUri}`,
            pluginDir: options.pluginDir,
            label: label || options.pluginDisplayName,
            content,
          });
        }
        replySuccess(msg.id, {});
        return;
      }

      case "ui/message": {
        const { content } = extractContextText(params);
        if (content) {
          dispatchPluginSendMessage({
            pluginDir: options.pluginDir,
            text: content,
          });
        }
        replySuccess(msg.id, {});
        return;
      }

      case "ui/open-link": {
        const rawUrl = typeof params.url === "string" ? params.url.trim() : "";
        try {
          const parsed = new URL(rawUrl);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            void window.jellybot?.openExternal?.(parsed.toString());
            replySuccess(msg.id, {});
            return;
          }
        } catch {
          // Fall through to error.
        }
        replyError(msg.id, -32602, "Only http/https links are permitted");
        return;
      }

      case "ui/set-badge": {
        const count = normalizePluginDockBadgeCount(params.count);
        if (count === null) {
          replyError(
            msg.id,
            -32602,
            "ui/set-badge requires a finite numeric count (0 or null to hide)",
          );
          return;
        }
        const rawEntrypointId =
          typeof params.entrypointId === "string" ? params.entrypointId.trim() : "";
        const entrypointId = rawEntrypointId ? rawEntrypointId.slice(0, 128) : undefined;
        const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
        if (typeof bridge?.setPluginDockBadge !== "function") {
          replyError(msg.id, -32003, "Dock badge bridge unavailable");
          return;
        }
        void bridge
          .setPluginDockBadge({
            pluginDir: options.pluginDir,
            count,
            ...(entrypointId ? { entrypointId } : {}),
          })
          .then((result) => {
            if (!disposed) replySuccess(msg.id, result);
          })
          .catch((err) => {
            if (!disposed) {
              replyError(
                msg.id,
                -32003,
                err instanceof Error ? err.message : String(err),
              );
            }
          });
        return;
      }

      case "ui/browser-viewport": {
        if (options.mode !== "pane") {
          replyError(msg.id, -32003, "Embedded browser viewport is only available in side pane mode");
          return;
        }
        const visible = params.visible === true;
        const rectObj =
          params.rect && typeof params.rect === "object"
            ? (params.rect as Record<string, unknown>)
            : null;
        const prevRect = embedState?.rect ?? { x: 0, y: 0, width: 0, height: 0 };
        const rect = rectObj
          ? {
              x: Number.isFinite(Number(rectObj.x)) ? Number(rectObj.x) : prevRect.x,
              y: Number.isFinite(Number(rectObj.y)) ? Number(rectObj.y) : prevRect.y,
              width: Number.isFinite(Number(rectObj.width)) ? Number(rectObj.width) : prevRect.width,
              height: Number.isFinite(Number(rectObj.height)) ? Number(rectObj.height) : prevRect.height,
            }
          : prevRect;
        const borderRadius = Number.isFinite(Number(params.borderRadius))
          ? Math.max(0, Math.round(Number(params.borderRadius)))
          : embedState?.borderRadius ?? 6;
        const url =
          typeof params.url === "string" && params.url.trim()
            ? params.url.trim()
            : embedState?.url;
        const reuseHosts = Array.isArray(params.reuseHosts)
          ? params.reuseHosts
              .filter((h): h is string => typeof h === "string" && h.trim().length > 0)
              .map((h) => h.trim().toLowerCase())
          : embedState?.reuseHosts;
        const rawAction = typeof params.action === "string" ? params.action : undefined;
        const action =
          rawAction === "sync" ||
          rawAction === "reload" ||
          rawAction === "back" ||
          rawAction === "forward" ||
          rawAction === "devtools"
            ? rawAction
            : undefined;

        embedState = {
          wantedVisible: visible,
          rect,
          borderRadius,
          ...(url ? { url } : {}),
          ...(reuseHosts && reuseHosts.length > 0 ? { reuseHosts } : {}),
        };

        void pushEmbeddedViewport(action, true)
          .then((res) => {
            if (!disposed) replySuccess(msg.id, res);
          })
          .catch((err) => {
            if (!disposed) {
              replyError(
                msg.id,
                -32003,
                err instanceof Error ? err.message : String(err),
              );
            }
          });
        return;
      }

      default:
        if (msg.id !== undefined) {
          replyError(msg.id, -32601, `Unsupported MCP App method: ${msg.method}`);
        }
    }
  };

  window.addEventListener("message", handleMessage);

  const pushHostContextChanged = (): void => {
    if (disposed || !initialized) return;
    postToFrame({
      jsonrpc: "2.0",
      method: "ui/notifications/host-context-changed",
      params: readHostContext(),
    });
  };
  window.addEventListener("larry:theme-changed", pushHostContextChanged);

  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== "undefined" && document.documentElement) {
    themeObserver = new MutationObserver(pushHostContextChanged);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "style", "lang"],
    });
  }

  let embedResizeObserver: ResizeObserver | null = null;
  let bodyOverlayObserver: MutationObserver | null = null;
  const onWindowResize = (): void => scheduleEmbedSync();
  const onTransitionEnd = (ev: Event): void => {
    if (ev.target instanceof Element && ev.target.classList.contains("app-shell-third")) {
      scheduleEmbedSync();
    }
  };
  if (options.mode === "pane") {
    if (typeof ResizeObserver !== "undefined") {
      embedResizeObserver = new ResizeObserver(() => scheduleEmbedSync());
      embedResizeObserver.observe(iframe);
      embedResizeObserver.observe(root);
    }
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("transitionend", onTransitionEnd);
    if (typeof MutationObserver !== "undefined" && document.body) {
      bodyOverlayObserver = new MutationObserver(() => scheduleEmbedSync());
      bodyOverlayObserver.observe(document.body, {
        childList: true,
        subtree: false,
      });
    }
  }

  const loadResource = async (): Promise<void> => {
    const seq = ++loadSeq;
    initialized = false;
    statusEl.className = "mcp-app-status";
    statusEl.textContent = t("Loading plugin view…");
    statusEl.hidden = false;
    iframe.hidden = true;

    const bridge = typeof window !== "undefined" ? window.jellybot : undefined;
    if (typeof bridge?.readPluginAppResource !== "function") {
      statusEl.className = "mcp-app-status is-error";
      statusEl.textContent = t("Plugin view bridge is unavailable.");
      return;
    }

    try {
      const payload = await bridge.readPluginAppResource({
        pluginDir: options.pluginDir,
        serverId: options.serverId,
        resourceUri: options.resourceUri,
      });
      if (disposed || seq !== loadSeq) return;
      if (payload.frameUrl) {
        iframe.removeAttribute("srcdoc");
        iframe.src = payload.frameUrl;
      } else {
        iframe.removeAttribute("src");
        iframe.srcdoc = payload.html;
      }
      iframe.hidden = false;
      statusEl.hidden = true;
    } catch (err) {
      if (disposed || seq !== loadSeq) return;
      statusEl.className = "mcp-app-status is-error";
      statusEl.textContent =
        err instanceof Error ? err.message : t("Failed to load plugin view.");
      statusEl.hidden = false;
      iframe.hidden = true;
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    if (embedRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(embedRaf);
      embedRaf = null;
    }
    if (embedUsed) {
      embedUsed = false;
      void window.jellybot?.setPluginEmbeddedBrowserViewport?.({
        pluginDir: options.pluginDir,
        visible: false,
      });
    }
    window.removeEventListener("message", handleMessage);
    window.removeEventListener("larry:theme-changed", pushHostContextChanged);
    window.removeEventListener("resize", onWindowResize);
    window.removeEventListener("transitionend", onTransitionEnd);
    themeObserver?.disconnect();
    themeObserver = null;
    embedResizeObserver?.disconnect();
    embedResizeObserver = null;
    bodyOverlayObserver?.disconnect();
    bodyOverlayObserver = null;
    iframe.removeAttribute("srcdoc");
    iframe.removeAttribute("src");
  };

  if (options.registerCardCleanup !== false) {
    onCardDispose(root, dispose);
  }

  void loadResource();

  return {
    root,
    pushToolUpdate(update) {
      if (update.toolInput !== undefined) latestToolInput = update.toolInput;
      if (update.toolResult !== undefined) latestToolResult = update.toolResult;
      pushLatestToolNotifications();
    },
    setVisible(visible) {
      if (frameVisible === visible) return;
      frameVisible = visible;
      if (!embedState) return;
      if (!visible) {
        void pushEmbeddedViewport(undefined, true);
      } else {
        scheduleEmbedSync();
      }
    },
    reload() {
      void loadResource();
    },
    dispose,
  };
}
