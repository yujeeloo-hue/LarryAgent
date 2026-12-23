---
title: Plugin Host RPC, Hooks, MCP Apps and UI
category: tools-management
summary: "Host RPC (12 methods incl. log.write, env.get, llm.complete, session.callback), hooks.json & BrowserNotification, MCP Apps (SEP-1865) bridge & CSP, windows, deep links, icon guidelines."
keywords: [plugin rpc, host rpc, session.callback, llm.complete, llm.invoke, plugin hooks, hooks.json, BrowserNotification, browser.notification, mcp apps, sep-1865, csp, iframe, aux_pane, plugin icon, 插件协议, 浏览器通知, 回调, 钩子, 大模型]
related_tools: [search_tools, tool_describe, tool_call, read_knowledge, search_knowledge]
version: 1
updated_at: 2026-12-21
---

## Permissions model

Every privileged host capability must be declared in `la-plugin.json`'s `permissions[]`. Undeclared permissions always fail with `-32001`. Each declared permission has a per-plugin user decision (`allow` | `ask` | `deny`) editable in **Tools & Plugins → Plugins → Permissions**:

| Permission | UI label | Default | Purpose |
| --- | --- | --- | --- |
| `memory.read` | Read Memory | `allow` | `memory.read` Host RPC |
| `memory.write` | Write Memory | `ask` | `memory.write` Host RPC |
| `session.read` | Read Sessions | `allow` | `session.read` Host RPC |
| `session.wake` | Wake / Start Session | `ask` | `session.wake` & `session.callback` Host RPC |
| `coco.wake` | Wake CoCo | `deny` | `coco.emitEvent` Host RPC & CoCo conversational replies (`larry/coco.reply`) |
| `tools.invoke` | Invoke Built-in Tools | `ask` | `tools.list` and `tools.call` Host RPC |
| `llm.invoke` | Invoke Assigned LLM | `ask` | `llm.complete` Host RPC (opaque managed LLM; no API keys or provider info exposed) |
| `hooks.observe` | Observe Events (Hooks) | `allow` | Receive read-only hook events (`tool_response` redacted) |
| `hooks.intercept` | Intercept & Block (Hooks) | `deny` | Block/narrow tool calls, rewrite input, inject context, read `tool_response` |
| `notify` | Send Notifications | `allow` | `notify` Host RPC (toast / CoCo) |

- Scope enforcement: if the user restricts a plugin to specific `workspaceIds`, `memory.read` (project/all), `memory.write` (project), and `session.wake` outside those workspaces fail with `-32003`.

## Loopback Host RPC protocol

- **Endpoint**: `POST $LARRY_HOST_RPC_URL` (`http://127.0.0.1:<port>/rpc`), `GET /health` returns `{ "ok": true }`.
- **Auth**: `Authorization: Bearer $LARRY_PLUGIN_TOKEN` (verified with `timingSafeEqual`; missing/invalid/revoked returns HTTP `401` + JSON-RPC error `-32001`).
- **Framing**: Standard JSON-RPC 2.0 (`{ "jsonrpc": "2.0", "id": 1, "method": "...", "params": { ... } }`). Max request body: **512 KiB**.
- **Error codes** (exactly 3):
  - `-32001` (`PERMISSION_DENIED`): invalid token, undeclared/denied permission, blocked escalation tool, control-plane path, or cross-plugin `${PLUGIN_DATA}` access.
  - `-32002` (`USER_REJECTED`): permission is `ask` and the user declined (or no interactive prompt is available).
  - `-32003` (`INVALID_STATE`): missing/invalid params, out-of-scope workspace, unknown method, unavailable port, or `ui.open` in headless `agentd` mode.

### Supported Host RPC methods (14)

| Method | Required permission | Params | Notes |
| --- | --- | --- | --- |
| `memory.read` | `memory.read` | `{ scope?: "user" \| "project" \| "all", workspaceId? }` | Default `scope: "all"`. Respects workspace scope for `project`/`all`. |
| `memory.write` | `memory.write` | `{ scope?: "user" \| "project", content: string, section?, workspaceId? }` | Default `scope: "project"`. Non-empty `content` required. |
| `session.read` | `session.read` | `{ sessionId?, query?, limit? (1..100) }` | Reads session history or searches messages. |
| `session.wake` | `session.wake` | `{ text: string, sessionId?, workspaceId? }` | Sends a message to an existing session or starts a new one. **Always runs with `fullPermissions: false`** (never inherits Bypass). |
| `session.callback` | `session.wake` | `{ sessionId, event?, toolName?, callbackId?, toolCallId?, payload?, text?, isError?, trigger? }` | Injects an async tool/event callback into the target session (`<turn_context source="plugin_callback">` + quiet inline UI notice) and triggers the LLM's next step (`fullPermissions: false`). |
| `coco.emitEvent` | `coco.wake` | `{ event?, eventId?, urgency?, title?, text?, payload?, reply?, contextHints? }` | Pushes an external event to CoCo's event manager. Subject to per-plugin toggle & security mode in **Settings → CoCo → Automatic wake-up events** (`strict` manual confirmation or `high_risk` AI inbound screening). |
| `tools.list` | `tools.invoke` | `{}` | Lists available built-in tools (excludes blocked escalation tools and `plugin__*`). |
| `tools.call` | `tools.invoke` | `{ name: string, arguments?: object }` | Invokes a built-in tool. Hard-blocks (`-32001`): `request_full_permissions`, `create_mcp_server`, `update_mcp_server`, `delete_mcp_server`, any `plugin__*` tool, any path/shell command touching `<appData>/plugins.json` or managed `<appData>/plugins/`, and any path inside another plugin's `${PLUGIN_DATA}`. |
| `llm.complete` | `llm.invoke` | `{ prompt? \| messages?, system?, responseFormat?, tools?, temperature?, maxTokens?, timeoutMs? }` | Calls the opaque LLM assigned to this plugin (desktop & headless `agentd`). Never exposes API keys, endpoints, provider IDs, or model names. |
| `notify` | `notify` | `{ channel?: "toast" \| "coco", title?, body: string, sessionId? }` | Default `channel: "toast"`. Non-empty `body` required. |
| `env.get` | *(none)* | `{}` | Returns live host environment `{ language, locale, platform, arch, theme, accent, onAccent }`. |
| `log.write` | *(none)* | `{ level?: "debug" \| "info" \| "warn" \| "error", message: string, event?, data? }` | Writes a structured log (`plugin.<dir>[.<event>]`) to Larry Agent's Log Drawer and `<appData>/logs/` (default `level: "info"`, `message` ≤ 4 KiB, `data` object ≤ 16 KiB with nested sensitive keys redacted). |
| `ui.open` | *(none)* | `{ surfaceType?: "aux_pane" \| "window" \| "global", entrypointId?, toolArgs? }` | Default `surfaceType: "aux_pane"`. Returns `-32003` in headless `agentd` mode. |
| `ui.setBadge` | *(none)* | `{ count: number \| null, entrypointId? }` | Sets the numeric corner badge on this plugin's right-hand Dock icon (`0` or `null` hides it; values `> 99` display as `99+`; optional `entrypointId` targets a specific `aux_pane` entrypoint; resets to `0` when the plugin stops). |

## Asynchronous session callbacks (session.callback)

Use `session.callback` when the LLM registers an event/watch/subscription via a plugin tool and you want the plugin to call back into that exact session (or a different session) later to trigger the LLM's next step — **without pretending to be typed by the local user** and **without breaking strict `tool_call_id` / Responses API replay**.

1. **How the plugin obtains `sessionId`**:
   - **Automatic MCP `_meta` (preferred default)**: on every plugin MCP `tools/call`, Larry Agent automatically attaches `_meta`:
     `{ "online.larryagent/sessionId": "...", "online.larryagent/workspaceId": "...", "online.larryagent/toolCallId": "..." }`.
   - **Explicit `session_id` tool arg**: Larry Agent exposes `- Session id: <id>` in live environment context (when workspace context is enabled), so your plugin tool may also accept an optional `session_id` parameter (allowing cross-session registration) and fall back to `req.params._meta?.["online.larryagent/sessionId"]`.
2. **Persist the registration** in `${PLUGIN_DATA}` (e.g., `subscriptions.json` or SQLite) keyed by `(event / resource, sessionId, callbackId, toolCallId)` so subscriptions survive plugin idle reclaim or restart.
3. **Fire the callback via Host RPC `session.callback`** (requires permission `"session.wake"`, enforces `workspaceIds` scope, always runs with `fullPermissions: false`):

```js
const result = await hostRpc("session.callback", {
  sessionId: sub.sessionId,         // Required target session ID
  event: "build.finished",          // Optional event name
  toolName: "watch_build",          // Optional registering tool name
  callbackId: `build-${build.id}`,  // Optional idempotency key (dedups retries)
  toolCallId: sub.toolCallId,       // Optional originating tool_call_id
  text: `Build #${build.id} failed on staging.`,
  payload: { buildId: build.id, status: "failed", url: build.url }, // Max 64 KiB JSON
  isError: false,
  trigger: true,                    // Default true: wake/advance LLM automatically
});
// result: { ok: true, sessionId, callbackId, delivery: "started" | "injected_pending" | "recorded" | "duplicate" }
```

- **Delivery semantics**:
  - `"started"`: target session was idle and has no pending ask/approval → immediately starts a continuation turn (`suppressUserMessage: true`, `fullPermissions: false`).
  - `"injected_pending"`: target session is currently running, compacting, or waiting on a user ask/approval → queued and injected cleanly at the next iteration / post-tool boundary without aborting active tools.
  - `"recorded"`: when `trigger: false`, saved into the transcript as a quiet notice + `turn_context` without waking the LLM.
  - `"duplicate"`: same `(pluginDir, callbackId)` was already queued or recorded in that session.
- **Wire format**: wrapped in `<turn_context source="plugin_callback">` + `<plugin_callback plugin="..." callback_id="..." status="ok|error" event="..." tool="..." tool_call_id="...">...</plugin_callback>` and displayed as a compact inline notice in the chat transcript. Works across Chat Completions, Responses API, Anthropic, and Gemini with zero provider pairing errors.

## CoCo event push & conversational reply (coco.emitEvent / larry/coco.reply)

Use `coco.emitEvent` when your plugin wants **CoCo** (rather than a single ordinary chat session) to react to external events, optionally pull richer context through your MCP tools, and send conversational replies back to your plugin:

1. **Declare capability**: add `"coco.wake"` to `la-plugin.json` `permissions[]` (defaults to `deny` until granted in **Tools & Plugins**). Once installed and enabled, the plugin automatically appears in **Settings → CoCo → Automatic wake-up events** with its own toggle and security mode (`strict` by default, or `high_risk`).
2. **Push events via Host RPC `coco.emitEvent`**:
   ```js
   const res = await hostRpc("coco.emitEvent", {
     event: "message.received",
     eventId: `msg-${msg.id}`,           // Optional idempotency key
     urgency: "immediate",               // "immediate" (3 s coalesce) | "heartbeat"
     title: `New message from ${msg.sender}`,
     text: msg.body,                     // Max 64 KiB
     payload: { channelId: msg.channelId, sender: msg.sender }, // Max 64 KiB
     reply: {
       supported: true,
       mode: "optional",                 // "optional" | "expected"
       conversationId: msg.channelId,    // Opaque channel/thread ID echoed back on reply
       replyToMessageId: msg.id,
       senderName: msg.sender,
       hints: "Keep replies concise plain text.",
     },
     contextHints: {
       tools: ["get_recent_messages"],   // Short names of your plugin's MCP tools
       args: { channelId: msg.channelId },
     },
   });
   // res: { ok: true, eventId, delivery: "accepted" | "duplicate" | "ignored_disabled" }
   ```
   - If `delivery === "ignored_disabled"`, CoCo is disabled or the user has not enabled this plugin's wake toggle in CoCo settings (your plugin can fall back to `session.callback` or local notifications).
   - Accepted events are coalesced per `(plugin, conversationId)` for 3 seconds, then passed through the configured inbound safety gate (`strict`: manual Execute/Discard confirmation dialog; `high_risk`: fail-closed AI risk screening — blocked events are discarded silently without notifying CoCo).
3. **Pulling extra context**: before waking CoCo, Larry automatically ensures your plugin is started and lists your registered `plugin__<dir>__<serverKey>__<tool>` tools in the wake briefing. Every MCP `tools/call` from CoCo includes `_meta["online.larryagent/caller"] = "coco"` alongside `sessionId` / `workspaceId`.
4. **Receiving conversational replies (`larry/coco.reply`)**:
   - When CoCo calls `coco_plugin_reply`, Larry runs mandatory outbound safety checks (conversation allowlist, loop rate-limit, sensitive credential regex scan, and fail-closed AI privacy/credential/finance review) in **both** `strict` and `high_risk` modes.
   - If approved, Larry sends a JSON-RPC custom request over your existing MCP connection:
     - **Method**: `larry/coco.reply`
     - **Params**: `{ conversationId, text, eventId?, event?, replyToMessageId?, sender: { role: "coco", name }, metadata? }`
     - **Expected response**: `{ ok: true, deliveredMessageId?: string, summary?: string }` or `{ ok: false, error: string }`.
   - Alternatively, declare `"coco": { "replyTool": "<mcpToolName>" }` in `la-plugin.json` to have Larry fall back to invoking that MCP tool if `larry/coco.reply` is not implemented.

## Opaque LLM invocation (llm.complete)

Plugins that need AI reasoning, extraction, classification, summarization, or structured JSON generation should **NEVER** ask users for LLM API keys or provider URLs. Instead, declare `"llm.invoke"` in `la-plugin.json` and call `llm.complete` over Host RPC:

- **Transparent host-managed routing**: Larry Agent routes `llm.complete` to the LLM provider assigned to that plugin in **Tools & Plugins → Plugin Detail → Overview → Assigned LLM** (defaults to following Larry Agent's active model). Works in both desktop Electron and headless `agentd`.
- **Zero credential / provider exposure**: the plugin cannot specify `model`, `provider`, `baseUrl`, or `apiKey` (any such fields are ignored), and neither the response nor sanitized error messages ever leak API keys, endpoint URLs, provider names, or model identifiers.
- **Request parameters**:
  - **Input** (at least one non-system message required):
    - Convenience mode: `{ prompt: "Classify this issue...", system?: "Return JSON only." }`
    - Multi-turn / multimodal mode: `{ messages: [{ role: "system" | "user" | "assistant" | "tool", content: string | [{ type: "text", text } | { type: "image_url", image_url: { url, detail? } }], tool_call_id?, tool_calls? }], system? }` (max 128 messages).
  - **Structured output** (when `tools` is omitted): `responseFormat: { type: "json_object" }` or `{ type: "json_schema", json_schema: { name: "Result", strict: true, schema: { ... } } }`.
  - **Plugin-local tool calling**: `tools: [{ type: "function", function: { name, description?, parameters?, strict? } }]` (max 64 tools). The host returns requested `toolCalls`; the plugin executes its own local functions and passes `role: "assistant"` (`tool_calls`) + `role: "tool"` (`tool_call_id`) messages on the next round.
  - **Optional tuning**: `temperature` (`0..2`), `maxTokens` (`1..32768`), `timeoutMs` (`5000..180000`, default `60000`).
- **Response shape**:

```json
{
  "content": "{\"severity\":\"high\",\"summary\":\"Null dereference in tick loop\"}",
  "toolCalls": [
    { "id": "call_1", "name": "lookup_symbol", "arguments": { "name": "Tick" }, "argumentsRaw": "{\"name\":\"Tick\"}" }
  ],
  "usage": { "promptTokens": 180, "completionTokens": 42, "totalTokens": 222 }
}
```

- `toolCalls` is omitted when empty; `usage` is included when reported by the stream adapter.
- Example call using the `hostRpc()` helper from `tools-management/plugin-development`:

```js
const { content } = await hostRpc("llm.complete", {
  system: "Extract action items as JSON: { \"items\": string[] }.",
  prompt: rawMeetingNotes,
  responseFormat: { type: "json_object" },
  temperature: 0.2,
  maxTokens: 1024,
});
const parsed = JSON.parse(content);
```

## Host-to-plugin event push

- Declare subscribed topic names in `la-plugin.json` under `"events": ["workspace.activated", "browser.notification", "browser.page.opened", ...]`.
- Larry Agent pushes matching events to every connected MCP server in the plugin as a JSON-RPC notification:
  - **Method**: `notifications/larry/event`
  - **Params**: `{ topic: string, payload?: object, workspaceId?: string, sessionId?: string }`
- Plugins with `activation: "on_event"` are automatically started before delivery when a matching topic fires (respecting `workspaceIds`).
- Built-in topics:
  - `workspace.activated` — `{ topic: "workspace.activated", workspaceId }` whenever the active workspace changes.
  - `browser.notification` — emitted whenever a webpage inside Larry Agent's built-in browser creates, clicks, or closes a Web Notification (`new Notification(...)` or `ServiceWorkerRegistration.showNotification(...)`). Payload includes `{ notificationId, action: "show" | "click" | "close", source: "notification" | "service_worker", origin, host, url, pageTitle, tabId, isPopup, title, body, tag?, icon?, silent?, requireInteraction?, lang?, dir?, data?, timestamp, suppressed? }`.
  - `browser.page.opened` — desktop-only (not emitted in headless `agentd`); emitted when a built-in browser tab navigates to an `http:`/`https:` page in the main frame (`did-navigate` / `did-navigate-in-page`, consecutive identical URLs per tab deduplicated). Payload: `{ url, origin, host, title, tabId, isInPage, timestamp }`, plus `sessionId` and `workspaceId`. Does **not** auto-open UI or wake the LLM; it only starts `activation: "on_event"` plugins and pushes the notification (reclaimed after the standard 5-min idle timer). If `la-plugin.json` sets `"activationUrls": ["https://*.feishu.cn/*", "https://github.com/*"]`, only matching URLs trigger start & delivery (`*` wildcard supported in scheme `*://`, host `*.example.com` [also matches bare `example.com`], and path; omit `activationUrls` to match all `http:`/`https:` pages).
  - `app.environment_changed` — emitted when UI language, theme mode (`dark`/`light`), or accent color (`accent`/`onAccent`) changes at runtime (suppressed during initial startup hydration). Payload: `{ language, locale, platform, arch, theme, accent, onAccent }`.

## Plugin hooks (hooks.json)

Plugins can ship a `hooks.json` following Larry Agent's hook format (events: `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`, `Stop`, `StopFailure`, `Notification`, `BrowserNotification`, `CwdChanged`, `ConfigChange`):

```jsonc
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "write_file|patch",
        "hooks": [
          {
            "type": "plugin_rpc",
            "method": "larry/hook.invoke", // default if omitted
            "serverKey": "main",           // optional; defaults to first connected MCP server
            "timeout": 10                  // seconds (default 10)
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "*",
        "hooks": [
          { "type": "command", "command": "node \"${PLUGIN_ROOT}/hooks/log.mjs\"", "async": true }
        ]
      }
    ]
  }
}
```

- **`plugin_rpc` request shape**: Larry sends a custom MCP JSON-RPC request (`method`, default `"larry/hook.invoke"`) with params `{ event: HookEventName, payload: HookPayload }`. Return a standard Hook JSON output object (e.g. `{}` or `{ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "force_ask", permissionDecisionReason: "..." } }`).
- **Hard security invariants** (enforced by host — design around them):
  - **Requires permission**: plugin hooks do not run unless the plugin declares and has `allow` for `hooks.observe` or `hooks.intercept`.
  - **Strict priority**: User and Project hooks ALWAYS run before Plugin hooks.
  - **Monotonic narrowing**: a plugin hook returning `permissionDecision: "allow"` (or `PermissionRequest` `behavior: "allow"`) is treated as a **no-op** and **never** grants `hookApproved` or bypasses tool approval. With `hooks.intercept`, a plugin can only narrow down (`ask`, `force_ask`, `deny`, `decision: "block"`, `updatedInput`, `additionalContext`).
  - **Observe-only sandboxing**: if a plugin only has `hooks.observe` (not `hooks.intercept`), `PostToolUse` strips `tool_response` before delivery, and any returned block / `updatedInput` / `additionalContext` / `continue: false` is ignored.
  - **Anti-recursion**: tool calls originating from plugin `X` carry `originPluginDir = "X"`, so plugin `X`'s own hooks are skipped to prevent infinite loops.
  - **Default `fail-open` & circuit breaker**: hook errors/timeouts never block execution unless the user explicitly enables `hookAllowFailClosed` for that plugin AND the handler sets `"failClosed": true`. After **5 consecutive failures**, the host opens the circuit breaker for that hook until reset in **Tools & Plugins**.

## Built-in browser notification hooks (BrowserNotification)

Larry Agent's built-in browser intercepts webpage Web Notifications (`new Notification(title, options)` and `ServiceWorkerRegistration.prototype.showNotification(title, options)`) in tabs and popups, and exposes them to plugins through **two complementary mechanisms**:

1. **Event push (`la-plugin.json` `"events": ["browser.notification"]`)** — easiest for reactive plugins (auto-wakes `activation: "on_event"` plugins, no `hooks.json` required; receives `action: "show" | "click" | "close"`).
2. **Hook event (`hooks.json` `"BrowserNotification"`)** — supports regex `matcher` filtering and optional **suppression** of native OS notifications:
   - **`matcher` candidates**: `[origin, host, url, title, tag]` (e.g. `"matcher": "feishu\\.cn|slack\\.com|mail\\.google\\.com"` or `"*"`).
   - **Hook payload** (passed in `larry/hook.invoke` as `{ event: "BrowserNotification", payload }`):
     `{ notification_id, action: "show", source: "notification" | "service_worker", origin, host, url, page_title, tab_id, is_popup, title, body, tag?, icon?, silent?, require_interaction?, lang?, dir?, data?, timestamp, session_id, cwd }`.
   - **Observe vs Intercept**:
     - With `hooks.observe` (`allow` by default): runs asynchronously with zero delay to the webpage's OS notification; receives full `{ title, body, origin, host, url, ... }` read-only.
     - With `hooks.intercept` (`deny` by default, user opt-in): runs synchronously before showing the OS popup (1.5 s fail-open timeout). Returning `{ "decision": "block", "reason": "Muted by plugin" }` suppresses the native OS desktop notification cleanly while still allowing the plugin to route it via `llm.complete`, `notify` (CoCo/Toast), or `session.wake`.

Example `hooks.json` + `la-plugin.json` for a browser notification triage plugin:
```jsonc
// la-plugin.json
{
  "activation": "on_event",
  "permissions": ["hooks.observe", "llm.invoke", "notify", "session.wake"],
  "events": ["browser.notification"]
}

// hooks.json (optional: needed for regex matcher filtering or hooks.intercept suppression)
{
  "hooks": {
    "BrowserNotification": [
      {
        "matcher": "feishu\\.cn|slack\\.com|github\\.com",
        "hooks": [{ "type": "plugin_rpc", "method": "larry/hook.invoke", "timeout": 1 }]
      }
    ]
  }
}
```

## MCP Apps (SEP-1865) UI surfaces

Larry Agent implements **MCP Apps (`SEP-1865`)** so plugins can render rich HTML/JS UI inside chat cards, the conversation right-hand **Third Pane (`aux_pane`)**, or a global modal/drawer (`global`).

### 1. Declare persistent entrypoints (`aux_pane` / `global`) in MCP `initialize`

In the MCP server's `initialize` response `capabilities.extensions`, declare **`online.larryagent/ui`** (preferred; Larry also falls back to **`com.google.antigravity/ui`** for Antigravity compatibility):

```json
{
  "capabilities": {
    "tools": {},
    "resources": {},
    "extensions": {
      "online.larryagent/ui": {
        "entrypoints": [
          {
            "id": "dashboard",
            "title": "Asset Inspector",
            "surface": "aux_pane",
            "toolName": "get_dashboard_state",
            "resourceUri": "ui://my-plugin/dashboard.html",
            "scrollable": true,
            "hideFloatingComposer": false
          }
        ]
      }
    }
  }
}
```

- When opened in `aux_pane`, Larry mounts a closable plugin tab in the conversation's right-hand Third Pane, loads `resourceUri`, and if `toolName` is set, invokes it automatically to push initial data — and live-refreshes the pane whenever the agent calls that plugin's tools.

### 2. Declare inline chat cards on MCP tools (`tools/list`)

Attach `_meta.ui` (or legacy `_meta["ui/resourceUri"]`) to a tool definition:

```json
{
  "name": "show_chart",
  "description": "Render an interactive chart inline in chat.",
  "inputSchema": { "type": "object", "properties": { "query": { "type": "string" } } },
  "_meta": {
    "ui": {
      "resourceUri": "ui://my-plugin/chart.html",
      "visibility": ["model", "app"]
    }
  }
}
```

- Any `plugin__*` tool with a `ui://` `resourceUri` is automatically promoted into a visible conversation card embedding the sandboxed MCP App view (with an "Open in Side Pane" button if the plugin also has an `aux_pane` entrypoint).
- `visibility`: `"model"` exposes the tool to the LLM; `"app"` allows the iframe UI to invoke it via `tools/call`.

### 3. Serve HTML & CSP from `resources/read`

Respond to `resources/read` for `ui://...` with `mimeType: "text/html;profile=mcp-app"` (max **10 MiB**) and optional `_meta.ui.csp`:

```json
{
  "contents": [
    {
      "uri": "ui://my-plugin/chart.html",
      "mimeType": "text/html;profile=mcp-app",
      "text": "<!doctype html><html><head><meta charset=\"utf-8\"></head><body>...</body></html>",
      "_meta": {
        "ui": {
          "csp": {
            "connectDomains": ["https://api.example.com"],
            "resourceDomains": ["https://cdn.example.com"],
            "frameDomains": []
          }
        }
      }
    }
  ]
}
```

- **Strict CSP**: Larry automatically injects `<meta http-equiv="Content-Security-Policy">` with `default-src 'none'; script-src 'self' 'unsafe-inline' <resourceDomains>; style-src 'self' 'unsafe-inline' <resourceDomains>; img-src 'self' data: blob: <resourceDomains>; font-src 'self' data: <resourceDomains>; connect-src <connectDomains|'none'>; frame-src <frameDomains|'none'>; object-src 'none'; base-uri 'none'; form-action 'none'`.
- **Pure origins only**: every CSP domain must be `scheme://host[:port]` (`http`, `https`, `ws`, `wss`) with **no paths, wildcards (`*`), queries, or quotes** — anything else is stripped.
- **Sandbox**: rendered inside `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="...">` (opaque origin, no `allow-same-origin`, no popups, no forms, no `bypassCSP`). Bundle JS/CSS inline into the HTML or serve from declared `resourceDomains`.

## MCP App iframe postMessage bridge

Inside the iframe, speak JSON-RPC 2.0 over `window.parent.postMessage(msg, "*")` (`protocolVersion: "2025-06-18"`):

| Direction | Method | Params / Result |
| --- | --- | --- |
| App → Host (request) | `ui/initialize` | Returns `{ protocolVersion: "2025-06-18", hostInfo, hostCapabilities, hostContext: { theme: "dark"\|"light", language: "en"\|"zh", locale, platform, accent, onAccent, styles: { variables } } }`. |
| App → Host (notify) | `ui/notifications/initialized` | Signals ready; host immediately pushes cached `tool-input` & `tool-result`. |
| Host → App (notify) | `ui/notifications/tool-input` | `{ arguments: object }` |
| Host → App (notify) | `ui/notifications/tool-result` | Tool call result payload. |
| Host → App (notify) | `ui/notifications/host-context-changed` | Updated `{ theme, language, locale, platform, accent, onAccent, styles: { variables } }` whenever theme, accent color, or language changes. |
| App → Host (notify) | `ui/size-changed` | `{ height: number }` — inline cards clamp height to **120–720 px**. |
| App → Host (request) | `tools/call` | `{ name: string, arguments?: object }` — calls a tool on the **same plugin MCP server** (max 24 concurrent calls). |
| App → Host (request) | `ui/update-model-context` | `{ label?, content?: [{ type: "text", text }], structuredContent?, text? }` — attaches a removable soft-context pill in the chat composer for the user's next turn. |
| App → Host (request) | `ui/message` | `{ content?: [{ type: "text", text }], text? }` — sends a follow-up user message into the active conversation. |
| App → Host (request) | `ui/open-link` | `{ url: "https://..." }` — opens an `http:`/`https:` link externally. |
| App → Host (request/notify) | `ui/set-badge` | `{ count: number \| null, entrypointId? }` — updates the numeric corner badge on this plugin's right-hand Dock icon (`0` or `null` hides it; `> 99` shows `99+`). Returns `{ ok: true, count, entrypointId? }`. |

**CSS theme variables provided in `hostContext.styles.variables`**: `--bg`, `--bg-elevated`, `--surface-2`, `--fg`, `--fg-muted`, `--fg-dim`, `--border`, `--border-solid`, `--tint-rgb`, `--hover`, `--active`, `--row-hover`, `--accent`, `--accent-rgb`, `--on-accent`, `--button-primary-bg`, `--button-primary-bg-hover`, `--button-primary-fg`, `--button-danger-bg`, `--button-danger-fg`, `--button-danger-border`, `--button-ghost-hover-bg`, `--button-ghost-danger-hover-bg`, `--danger`, `--danger-text`, `--danger-bg`, `--success`, `--success-text`, `--success-bg`, `--warn`, `--warn-text`, `--warn-bg`, `--link`, `--code-surface`, `--code-border`, `--font-ui`, `--font-mono`. For visual styling, button/table/chip grammar, spacing, and UX rules, call `read_knowledge({ id: "tools-management/plugin-ui-design" })`.

Minimal iframe bootstrap snippet:
```html
<script>
let rpcId = 1;
const pending = new Map();
function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = rpcId++;
    pending.set(id, { resolve, reject });
    window.parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  });
}
function applyHostContext(ctx) {
  document.documentElement.dataset.theme = ctx?.theme || "dark";
  for (const [k, v] of Object.entries(ctx?.styles?.variables || {})) {
    document.documentElement.style.setProperty(k, v);
  }
}
window.addEventListener("message", (ev) => {
  const msg = ev.data;
  if (!msg || msg.jsonrpc !== "2.0") return;
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    return;
  }
  if (msg.method === "ui/notifications/host-context-changed") applyHostContext(msg.params);
  if (msg.method === "ui/notifications/tool-result") renderResult(msg.params);
});
rpc("ui/initialize").then((init) => {
  applyHostContext(init.hostContext);
  window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*");
  window.parent.postMessage({ jsonrpc: "2.0", method: "ui/size-changed", params: { height: 280 } }, "*");
});
</script>
```

## Deep links and standalone windows

- **Markdown deep links** (rendered as interactive plugin pills in chat replies):
  - `plugin-pane://<dir>/<entrypointId>` (or `plugin-pane://<dir>`) — opens that plugin's `aux_pane` tab in the conversation's Third Pane.
  - `plugin-manage://<dir>` — navigates directly to that plugin's detail page in **Tools & Plugins**.
- **Standalone Electron windows (`la-plugin.json` `windows[]`)**:
  - Opened via **Tools & Plugins** or Host RPC `ui.open({ surfaceType: "window", entrypointId })`.
  - Initial host environment is passed in URL query params (`?lang=&locale=&platform=&arch=&theme=&accent=&onAccent=`); live updates set `window.__LARRY_ENV__`, sync `document.documentElement.dataset.theme` / `lang`, and dispatch `window` event `larry:env-changed` (`event.detail` has the full environment object).
  - Runs in an isolated partition `plugin-<dir>` with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, strict CSP injected on headers (never `bypassCSP`), popups denied, and navigation locked strictly to the local bundle HTML entry (`entry` must be a safe relative path inside `${PLUGIN_ROOT}`).
  - Because standalone windows have no Node/Electron preload APIs, keep them self-contained HTML/JS or let them talk to a local/HTTP endpoint whose pure origin is declared in `mcp_config.json` (`http` server origin is added to `cspOrigins`). For interactive tool-backed UIs, prefer **MCP Apps (`aux_pane` / `inline`)** over standalone windows.

## Plugin icon and visual guidelines

- **Source artwork**: provide a **non-rounded, square (`1:1`)** graphic at `assets/logo.svg` (preferred) or `.png`/`.webp` (≤ 512 KiB; recommended `256×256` or `512×512` `viewBox="0 0 256 256"`).
- **Do NOT bake rounded corners or outer transparent drop-shadows into the icon**: Larry Agent wraps every plugin icon in a uniform `.plugin-icon-frame` with `overflow: hidden` and automatically clips corners at standard sizes:
  - Table row: `36 × 36` (`border-radius: 8px`)
  - Install preview / compact header: `40 × 40` (`border-radius: 9px`)
  - Plugin detail hero: `48 × 48` (`border-radius: 11px`)
- Fill the entire square canvas with a clean solid/gradient background and keep the foreground glyph inside ~14% safe padding on all four sides so nothing gets clipped by the rounded mask.
- **Dedicated Right Dock icon (`la-plugin.json` `dockIcon`, Dock-only)**: plugins with `aux_pane` entrypoints can declare `dockIcon: { glass, color }` (each accepting a path or `{ dark, light }`), a single-file `"dockIcon": "assets/dock-icon.svg"`, or drop convention files (`assets/dock-icon-glass.svg` + `assets/dock-icon-color.svg`). It is displayed **only** on the right-hand Dock — resting in light-glass monochrome (`currentColor` auto-themed to `#ffffff` dark / `#1c2430` light) and crossfading into full color only on hover/focus. See `plugin-ui-design` for the ready-to-paste light-glass SVG template.
- For MCP App UIs, always read `hostContext.styles.variables` and respect both `dark` and `light` themes; avoid hardcoded white backgrounds or fixed-height overflow that breaks `inline` cards.
