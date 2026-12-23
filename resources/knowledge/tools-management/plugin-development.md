---
title: Developing Larry Agent plugins
category: tools-management
summary: "Bundle layout (plugin.json, la-plugin.json, mcp_config.json), activation lifecycle, env vars, local data/DB storage, bundled assets, dev-linking, .larryplugin packaging, and a starter scaffold."
keywords: [plugin, larry plugin, plugin.json, la-plugin.json, mcp_config.json, activation, plugin_data, plugin_root, larryplugin, 插件, 插件开发, 开发文档, 生命周期, 权限, 打包]
related_tools: [search_tools, tool_describe, tool_call, read_knowledge, search_knowledge]
version: 1
updated_at: 2026-12-21
---

## Architecture and compatibility

- A Larry Agent plugin is an **Antigravity-compatible bundle directory** (`plugin.json` + optional `mcp_config.json`, `hooks.json`, `skills/`, `rules/`, `knowledge/`, `agents/`, `assets/`) with an optional Larry-specific extension file **`la-plugin.json`** for activation mode, Host RPC permissions, event subscriptions, secret declarations, and standalone windows.
- An Antigravity plugin with no `la-plugin.json` runs out of the box (defaults: `activation: "on_demand"`, no Host RPC permissions).
- Plugin MCP tools are registered in Larry Agent under the namespace `plugin__<dir>__<serverKey>__<toolName>` (and server ID `plugin_<dir>_<serverKey>`). They are reached through the tool bridge (`search_tools` → `tool_describe` → `tool_call`).
- For Host RPC methods, permissions, `hooks.json`, MCP Apps (`SEP-1865`) UI surfaces, standalone windows, and icon guidelines, call `read_knowledge({ id: "tools-management/plugin-protocols-and-ui" })`.
- Before building any plugin UI (inline card, side pane, modal, or window), read the simplified Larry Agent visual & interaction spec via `read_knowledge({ id: "tools-management/plugin-ui-design" })`.

## Bundle directory layout

```text
my-plugin/
├── plugin.json             # Required: manifest metadata (JSONC supported)
├── la-plugin.json          # Optional: Larry extension (activation, permissions, events, secrets, windows)
├── mcp_config.json         # Optional: stdio / HTTP MCP server definitions (JSONC supported)
├── hooks.json              # Optional: event hook handlers (plugin_rpc / command)
├── assets/
│   ├── logo.svg            # Optional: square non-rounded identity logo (Tools & Plugins)
│   ├── dock-icon-glass.svg # Optional: Dock-only resting light-glass icon (auto-detected)
│   └── dock-icon-color.svg # Optional: Dock-only hover colorful icon (auto-detected)
├── skills/
│   └── <skill-name>/
│       └── SKILL.md        # Optional: bundled skills hot-mounted on enable
├── rules/
│   └── AGENTS.md           # Optional: any rules/*.md hot-mounted on enable
├── knowledge/
│   ├── guide.md            # Optional: top-level or knowledge/<category>/*.md docs
│   └── <category>/doc.md   # (frontmatter required; _category.md is skipped as a doc)
├── agents/
│   └── <agent-name>.md     # Optional: custom subagent profiles
└── src/                    # Plugin server code, UI HTML assets, etc.
```

- All four config files (`plugin.json`, `la-plugin.json`, `mcp_config.json`, `hooks.json`) support **JSONC** (`//` comments, `/* */` comments, trailing commas).
- Relative paths inside manifests (`logo`, `windows[].entry`, etc.) are strictly confined inside `${PLUGIN_ROOT}`; path traversal (`../`) or absolute paths are rejected.

## plugin.json schema

```jsonc
{
  "name": "my-plugin",               // Slug used to derive default install dir (lowercase/digits/-/_)
  "displayName": "My Plugin",        // Human-facing title in Tools & Plugins
  "version": "1.0.0",
  "description": "One-line summary of what this plugin does.", // REQUIRED (non-empty)
  "author": { "name": "Your Name", "url": "https://example.com" }, // or plain string
  "homepage": "https://example.com/my-plugin",
  "repository": { "type": "git", "url": "https://github.com/org/my-plugin" }, // or plain string
  "logo": "assets/logo.svg",         // Optional; falls back to assets/logo.svg then assets/logo.png
  "suggestedPrompts": [              // Optional, max 3 strings
    "Inspect current workspace with My Plugin"
  ],
  "disabled": false                  // Optional boolean
}
```

- `description` is the only required field; missing or empty `description` fails bundle loading.
- `logo` supports `.svg`, `.png`, `.jpg`, `.jpeg`, `.webp` up to **512 KiB**. Provide a **non-rounded square** image; Larry Agent applies uniform rounded clipping automatically (see `plugin-protocols-and-ui`).

## la-plugin.json schema

```jsonc
{
  // Single lifecycle field; default is "on_demand"
  "activation": "on_demand", // "resident" | "on_workspace" | "on_demand" | "on_event" | "manual"

  // Flat list of requested Host RPC & hook capabilities (11 defined permissions, incl. "coco.wake", "llm.invoke")
  "permissions": [
    "memory.read",
    "coco.wake",
    "llm.invoke",
    "notify"
  ],

  // Optional CoCo wake & reply integration hints (used when "coco.wake" is declared)
  "coco": {
    "description": "One-line summary shown under Settings -> CoCo -> Automatic wake-up events.",
    "contextTools": ["get_recent_context"], // Optional: MCP tool short names recommended for fetching extra context
    "replyTool": "send_reply",              // Optional: MCP tool fallback if the server does not handle custom request "larry/coco.reply"
    "serverKey": "main"                     // Optional: target MCP server key (defaults to first connected server)
  },

  // Host-to-plugin event topics to subscribe to (delivered as MCP notifications)
  "events": [
    "workspace.activated",
    "browser.notification",
    "browser.page.opened",
    "app.environment_changed"
  ],

  // Optional URL wildcard filter for browser.page.opened (desktop built-in browser only)
  // Supports "*" wildcard in scheme (*://), host (*.example.com), and path (/*).
  "activationUrls": [
    "https://*.feishu.cn/*",
    "https://github.com/*"
  ],

  // Explicit secret env var names (UPPER_SNAKE_CASE); also auto-extracted from mcp_config.json
  "secrets": [
    "MY_API_TOKEN"
  ],

  // Optional right-hand Dock-only icon (never shown in Tools & Plugins; light-glass at rest, colorful on hover).
  // Supports dual-layer `{ glass, color }` (each string or `{ dark, light }`) or single-file shorthand `"assets/dock-icon.svg"`.
  // If omitted, auto-detects `assets/dock-icon-glass(-dark|-light).(svg|png|webp)` & `assets/dock-icon-color(-dark|-light).(svg|png|webp)` / `assets/dock-icon.(svg|png|webp)`.
  "dockIcon": {
    "glass": "assets/dock-icon-glass.svg", // SVG `currentColor` auto-themes to #ffffff (dark) / #1c2430 (light)
    "color": "assets/dock-icon-color.svg"
  },

  // Optional standalone Electron BrowserWindow entrypoints (local relative HTML inside bundle)
  "windows": [
    {
      "id": "inspector",
      "title": "My Plugin Inspector",
      "entry": "ui/inspector.html",
      "width": 720,
      "height": 540
    }
  ]
}
```

- Unknown fields and invalid permission / activation values are silently ignored so newer bundles stay forward-compatible.
- `windows[].width` and `height` must be finite numbers `> 120` (defaults: `680 × 520`).
- Never declare permissions you do not need — undeclared permissions are hard-denied (`-32001`), and declared permissions are shown to the user in the install review dialog.
- If your plugin needs AI assistance (summarizing, classifying, extracting JSON, running local tool loops), declare `"llm.invoke"` and call Host RPC `llm.complete` rather than asking the user for LLM API keys. Users can assign a dedicated model (or follow Larry Agent's default) per plugin in **Tools & Plugins → Plugin Detail → Overview → Assigned LLM**.
- If your plugin registers async events/watches during a tool call and needs to call back into that session (or another session) later, read `_meta["online.larryagent/sessionId"]` (or an explicit `session_id` arg) and invoke Host RPC `session.callback` (requires `"session.wake"` permission; see `plugin-protocols-and-ui`).
- If your plugin wants to push external events to **CoCo's event manager** so CoCo can wake up, fetch extra context via your MCP tools, and reply conversationally, declare `"coco.wake"` in `la-plugin.json`, call Host RPC `coco.emitEvent`, and implement MCP custom request `larry/coco.reply` (or configure `coco.replyTool`; see `plugin-protocols-and-ui`).

## mcp_config.json and tool naming

```jsonc
{
  "mcpServers": {
    "main": {
      "command": "node",
      "args": ["${PLUGIN_ROOT}/dist/server.mjs"],
      "env": {
        "DATA_DIR": "${PLUGIN_DATA}",
        "API_KEY": "${MY_API_TOKEN}"
      }
    },
    "remote": {
      "url": "https://api.example.com/mcp",
      "headers": {
        "Authorization": "Bearer ${REMOTE_TOKEN}"
      }
    }
  }
}
```

- `mcpServers` (or a top-level server map) defines one or more `stdio` (`command`, `args`, `env`) or `http` (`url`, `headers`) MCP servers.
- **Built-in Node.js runtime (`"command": "node"`)**: Plugin stdio servers (and plugin command hooks) specifying `"command": "node"` automatically execute on Larry Agent's embedded Node.js runtime (`ELECTRON_RUN_AS_NODE=1` under Electron), so end users do **not** need to install Node.js separately. On macOS/Linux, Larry Agent also augments `PATH` with common toolchain locations (Homebrew, `/usr/local/bin`, Volta, fnm, nvm, asdf, mise, `~/.local/bin`) for plugins that invoke external CLIs.
- **Template placeholders**:
  - `${PLUGIN_ROOT}`: absolute path to the plugin bundle directory (read-only).
  - `${PLUGIN_DATA}`: absolute path to the plugin's private persistent data directory `<appData>/plugin-data/<dir>/`.
  - `${UPPER_SNAKE_VAR}` (any other uppercase placeholder in `args`, `env`, `url`, `headers`): automatically extracted into `requiredSecrets`. Missing secrets put the plugin in `needs_setup` until configured in **Tools & Plugins** (stored encrypted via OS keychain / safeStorage, never written in plaintext to `plugins.json`).
- **Automatically injected runtime env vars** (present in every stdio MCP server process without needing manual mapping):
  - `LARRY_HOST_RPC_URL` — Loopback JSON-RPC 2.0 endpoint (`http://127.0.0.1:<port>/rpc`).
  - `LARRY_PLUGIN_TOKEN` — Per-plugin ephemeral Bearer token (rotated/revoked on stop).
  - `LARRY_PLUGIN_DIR` — The plugin's registered `dir` identifier.
  - `PLUGIN_ROOT` and `PLUGIN_DATA` — Same resolved paths as above.
  - **Host environment snapshot** (read-only at spawn; use Host RPC `env.get` or subscribe to `app.environment_changed` for live updates):
    - `LARRY_LANGUAGE` (`"en"` | `"zh"`) and `LARRY_LOCALE` (`"en"` | `"zh-CN"`)
    - `LARRY_PLATFORM` (`process.platform`, e.g. `"darwin"`, `"win32"`, `"linux"`) and `LARRY_ARCH` (e.g. `"arm64"`, `"x64"`)
    - `LARRY_THEME` (`"dark"` | `"light"`), `LARRY_ACCENT_COLOR` (hex, e.g. `"#00e5ff"`), and `LARRY_ON_ACCENT_COLOR` (hex, e.g. `"#111111"`)
- **Tool & server naming**:
  - Server ID: `plugin_<dir>_<serverKey>`
  - Tool registry name: `plugin__<dir>__<serverKey>__<toolName>` (default permission level 0; user-adjustable per tool in **Tools & Plugins**).

## Activation lifecycle and idle reclaim

Larry Agent uses a single `activation` mode (configurable by the plugin in `la-plugin.json` and overridable by the user in **Tools & Plugins**):

| `activation` value | Human label in UI | When the plugin starts / stops |
| --- | --- | --- |
| `resident` | Always running with Larry Agent | Starts on app boot; stays running until disabled or app exit. |
| `on_workspace` | Starts when matching workspace opens | Starts when the active workspace matches the plugin's configured `workspaceIds` (or any workspace if unscoped); stops when switching away. |
| `on_demand` *(default)* | Starts when tools or UI are opened | Lazy-starts when a tool, hook RPC, or UI surface is opened; reclaimed after **5 minutes** of inactivity. |
| `on_event` | Starts when subscribed events fire | Lazy-starts when a subscribed `events[]` topic (incl. `browser.page.opened` filtered by optional `activationUrls`) or `plugin_rpc` hook fires; reclaimed after **5 minutes** of inactivity. |
| `manual` | Manual start only | Never auto-starts; only runs when explicitly started by the user in **Tools & Plugins**. |

- Idle reclaim (`5 min`) and graceful shutdown timeout (`5 s`) are host constants.
- There is **no artificial rate limiting** on plugin RPC calls, notifications, or events.

## Local filesystem and database storage

- **Plugins CAN have their own local filesystem files and embedded databases** (SQLite, DuckDB, LevelDB, JSON/JSONL, binary indexes, caches) inside **`${PLUGIN_DATA}`** (`<appData>/plugin-data/<dir>/`).
- Always ensure the directory exists at startup (`mkdir(process.env.PLUGIN_DATA, { recursive: true })`) before creating files or opening a DB.
- **Storage rules**:
  - **DO** store all mutable state, databases, caches, and logs inside `${PLUGIN_DATA}`. Data in `${PLUGIN_DATA}` survives plugin upgrades and is only removed if the user checks "Delete plugin data" on uninstall.
  - **DO NOT** write mutable files inside `${PLUGIN_ROOT}` — modifying `plugin.json`, `la-plugin.json`, `mcp_config.json`, or `hooks.json` changes `bundleHash` and disables the plugin into `pending_approval`.
  - **DO NOT** access `<appData>/plugins.json`, `<appData>/plugins/` (other plugins), or `<appData>/plugin-data/<other-plugin>/` — Host RPC `tools.call` hard-blocks (`-32001`) all control-plane and cross-plugin data paths.

## Bundled skills, rules, knowledge, and agents

When a plugin is enabled and approved, Larry Agent automatically hot-mounts its static assets (and cleanly unmounts them when disabled or uninstalled):

- **Skills (`skills/<skill-name>/SKILL.md`)**: standard skill packages (`name`, `description` YAML frontmatter + body). Read-only while mounted.
- **Rules (`rules/*.md`, e.g. `rules/AGENTS.md`)**: injected into the active agent rules layer.
- **Knowledge (`knowledge/*.md` or `knowledge/<category>/*.md`)**: indexed into Larry Agent's knowledge base (`search_knowledge` / `read_knowledge`). Each doc should include standard frontmatter (`title`, `summary`, `keywords` [3–20]).
- **Subagents (`agents/<agent-name>.md`)**: registered as selectable subagent profiles.

## Installing, dev-linking, and packaging

Users manage plugins in **Tools & Plugins → Extensions → Plugins** via three install sources:

1. **Local folder copy (`local`)**: copies the folder into `<appData>/plugins/<dir>/`.
2. **Developer link (`linked`)**: registers the developer's source directory in place without copying. Uninstalling a linked plugin **never deletes the developer's source directory** (it only removes the registry entry). Recommended during active development.
3. **Archive (`.larryplugin` / `.zip`)**: a standard ZIP containing `plugin.json` either at the archive root or inside a single top-level folder (max **100 MiB**; zip-slip traversal entries are rejected).

- **Bundle integrity (`bundleHash`)**: Larry Agent hashes `plugin.json`, `la-plugin.json`, `mcp_config.json`, and `hooks.json` (SHA-256). Whenever any of those four files changes on disk, the plugin enters `pending_approval` and stops until the user clicks **Review & Approve** in **Tools & Plugins** (showing the diff of changed activation/permissions/secrets/servers/hooks).
- **Control-plane `force_ask`**: If an LLM agent attempts to edit `<appData>/plugins.json` or managed `<appData>/plugins/*`, Larry Agent enforces `force_ask` (manual user confirmation bypassing Bypass and Auto-Decide). Dev-linked plugin source directories outside managed storage are exempted so you can iterate with Larry Agent smoothly.

## Minimal runnable starter scaffold

A minimal Node.js ESM plugin (`my-hello-plugin/`) with one MCP tool, private `${PLUGIN_DATA}` storage, and a Host RPC `notify` call:

**`plugin.json`**:
```json
{
  "name": "my-hello-plugin",
  "displayName": "Hello Plugin",
  "version": "0.1.0",
  "description": "Minimal starter plugin demonstrating MCP tools, private storage, and Host RPC.",
  "logo": "assets/logo.svg"
}
```

**`la-plugin.json`**:
```json
{
  "activation": "on_demand",
  "permissions": ["notify"],
  "events": ["workspace.activated"]
}
```

**`mcp_config.json`**:
```json
{
  "mcpServers": {
    "main": {
      "command": "node",
      "args": ["${PLUGIN_ROOT}/server.mjs"]
    }
  }
}
```

**`server.mjs`** (requires `@modelcontextprotocol/sdk` installed in the plugin's `package.json`):
```js
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const DATA_DIR = process.env.PLUGIN_DATA || join(process.cwd(), ".data");
const RPC_URL = process.env.LARRY_HOST_RPC_URL;
const RPC_TOKEN = process.env.LARRY_PLUGIN_TOKEN;

async function hostRpc(method, params = {}) {
  if (!RPC_URL || !RPC_TOKEN) throw new Error("Host RPC env vars missing");
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${RPC_TOKEN}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
  });
  const data = await res.json();
  if (data.error) throw new Error(`Host RPC ${data.error.code}: ${data.error.message}`);
  return data.result;
}

const server = new Server(
  { name: "my-hello-plugin", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "save_note",
      description: "Save a note in private plugin storage and notify the user.",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== "save_note") throw new Error("Unknown tool");
  const text = String(req.params.arguments?.text ?? "").trim();
  await mkdir(DATA_DIR, { recursive: true });
  const file = join(DATA_DIR, "notes.json");
  let notes = [];
  try { notes = JSON.parse(await readFile(file, "utf8")); } catch {}
  notes.push({ text, at: new Date().toISOString() });
  await writeFile(file, JSON.stringify(notes, null, 2));

  await hostRpc("notify", { channel: "toast", title: "Hello Plugin", body: `Saved note #${notes.length}` }).catch(() => {});
  return { content: [{ type: "text", text: `Saved note #${notes.length} to ${file}` }] };
});

await server.connect(new StdioServerTransport());
```

## Verification checklist

Before telling the user a newly authored plugin is ready:

1. **Manifest sanity**: `plugin.json` parses cleanly and has a non-empty `description`; `la-plugin.json` only declares permissions actually used; all referenced relative paths (`logo`, `windows[].entry`, `mcp_config.json` scripts) exist inside the bundle.
2. **Icon check**: `assets/logo.svg` (or `manifest.logo`) is a square `1:1` non-rounded graphic (≤ 512 KiB). If the plugin exposes an `aux_pane` entrypoint on the right-hand Dock, optionally provide a Dock-only light-glass + color pair via `la-plugin.json` `dockIcon` (or `assets/dock-icon-glass.svg` + `assets/dock-icon-color.svg`; see `plugin-ui-design`).
3. **Server smoke test**: run `node server.mjs` (or configured stdio command) locally with `PLUGIN_ROOT` and `PLUGIN_DATA` set to a temp dir, send an MCP `initialize` + `tools/list` JSON-RPC line on stdin, and verify clean JSON output without stderr pollution on stdout (never use `console.log` in stdio MCP servers — log only to `console.error` or call Host RPC `log.write` so logs appear in Larry Agent's Log Drawer and `<appData>/logs/`).
4. **Protocol & UI check**: if using Host RPC, `hooks.json`, MCP Apps (`ui://`), or standalone windows, cross-check against `read_knowledge({ id: "tools-management/plugin-protocols-and-ui" })`.
5. **Install instructions**: tell the user to open **Tools & Plugins → Plugins → Install → Link Local Folder (Dev)** and select the plugin directory (or zip as `<name>.larryplugin` for distribution).
