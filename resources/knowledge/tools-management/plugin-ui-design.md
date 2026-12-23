---
title: Plugin UI and interaction design guide
category: tools-management
summary: "Simplified Larry Agent UI/UX design guide for plugins: surface choice, dual-theme tokens, 10% stroke, typography, buttons/inputs/tables/chips, interaction patterns, i18n, and icon rules."
keywords: [plugin ui, design system, ui guide, styling, dark theme, light theme, tokens, layout, button, card, side pane, icon, ux, 插件UI, 交互规范, 设计规范, 样式]
related_tools: [read_knowledge, search_knowledge]
version: 1
updated_at: 2026-12-21
---

## Core design principles

When designing any Larry Agent plugin UI (inline card, side pane, global view, or standalone window), follow these simplified rules derived from the Larry Agent Design System:

- **Feel native, not loud**: inherit Larry Agent's live theme tokens (`hostContext.styles.variables`) and neutral chrome so plugin UI blends seamlessly with the surrounding conversation and Third Pane. Avoid flashy gradients, heavy drop shadows, or custom brand themes that clash with dark/light mode.
- **Status + Data + Action only**: keep copy crisp and scannable. Never add verbose marketing paragraphs, redundant subtitles under headers, or duplicate counters for the same concept.
- **Dark & Light first-class parity**: always support both `data-theme="dark"` (default) and `data-theme="light"` live via `ui/notifications/host-context-changed`.
- **Product naming**: always say **`Larry Agent`** in user-facing copy — never `JellyBot`.
- **Human-readable copy**: never expose internal enum identifiers (`on_workspace`, `tools.invoke`, `pending_approval`) directly to users; always map them to clear natural-language labels.

## Choosing the right UI surface

Pick the lightest surface that fits the task (see `read_knowledge({ id: "tools-management/plugin-protocols-and-ui" })` for wire protocol):

| Surface | Best for | Sizing & layout guidance |
| --- | --- | --- |
| **No UI** (MCP tools / hooks / `notify`) | Background automation, CLI wrappers, triage, pure data tools | Zero UI needed — return clean Markdown or trigger `notify` / `plugin-pane://` deep links. |
| **Inline Card** (`_meta.ui.resourceUri` on tool) | Single-turn visualizations, structured previews, compact result tables, quick 1–2 action confirmations | Report content height via `ui/size-changed` (**120–720 px**). Avoid inner vertical scrollbars when content fits under ~420 px. Offer a "Open in Side Pane" entrypoint if deeper exploration is needed. |
| **Side Pane** (`aux_pane` in Third Pane) | Persistent inspectors, live dashboards, multi-item browsers, detail editors alongside chat | Full-height flex column (`height: 100vh; overflow: hidden`): sticky compact toolbar at top + single scrolling body below. Never use fixed pixel widths — adapt smoothly down to `300 px` pane width. |
| **Global Modal** (`global`) | Focused app-wide pickers, setup flows, cross-session utilities | Centered, single clear primary goal + explicit Close/Cancel action. |
| **Standalone Window** (`la-plugin.json` `windows[]`) | Independent detached monitors that stay open outside a conversation | Self-contained HTML (no Node/Electron APIs). Prefer `aux_pane` whenever interaction is tied to a chat session. |

## Dual-theme color tokens and surfaces

Larry Agent pushes live CSS tokens in `hostContext.styles.variables` (on `ui/initialize` and `ui/notifications/host-context-changed`). Apply every entry onto `document.documentElement.style` and keep Dark + Light fallbacks for standalone windows or first paint:

| Role | CSS variable | Dark fallback | Light fallback |
| --- | --- | --- | --- |
| Canvas / surface | `--bg` / `--bg-elevated` | `#141414` | `#f8fafc` / `#ffffff` |
| Nested recessed surface | `--surface-2` | `#1b1b1b` | `#eef4fa` |
| Primary / muted / dim text | `--fg` / `--fg-muted` / `--fg-dim` | `#e8e8e8` / `#9a9a9a` / `#6a6a6a` | `#17202b` / `#536171` / `#5f6e7f` |
| Neutral tint base RGB | `--tint-rgb` | `255, 255, 255` | `0, 0, 0` |
| Accent & on-accent | `--accent` / `--on-accent` | `#00e5ff` / `#111111` | `#006bd6` / `#ffffff` |
| Primary button | `--button-primary-bg` / `--button-primary-fg` | `#00e5ff` / `#111111` | `#006bd6` / `#ffffff` |
| Danger button / tint | `--button-danger-bg` / `--button-danger-fg` / `--button-danger-border` | `rgba(248,81,73,.14)` / `#ff8580` / `rgba(248,81,73,.25)` | `rgba(198,40,40,.10)` / `#c62828` / `rgba(198,40,40,.22)` |
| Ghost hover / danger hover | `--button-ghost-hover-bg` / `--button-ghost-danger-hover-bg` | `rgba(106,168,255,.14)` / `rgba(248,81,73,.14)` | `rgba(0,107,214,.08)` / `rgba(198,40,40,.10)` |
| Semantic status | `--success-text`/`--success-bg`, `--warn-text`/`--warn-bg`, `--danger-text`/`--danger-bg` | `#6dca8c` / `#e0a33a` / `#f85149` | `#1e7a3c` / `#986400` / `#b91c1c` |
| Code block / link | `--code-surface` / `--code-border` / `--link` | `#0d0d0d` / `rgba(255,255,255,.08)` / `#58a6ff` | `#f1f5f9` / `rgba(0,0,0,.08)` / `#006bd6` |

- **10% Neutral Stroke Rule**: use `1px solid rgba(var(--tint-rgb), 0.1)` for card borders, table dividers, inputs, and outlined buttons (`0.2` on hover, `0.04` for subtle resting fills). Never hardcode dark-only `rgba(255,255,255,...)` borders.
- **Crisp Light Surfaces**: in `[data-theme="light"]`, elevated cards, inputs, and tables MUST use `#ffffff` (`var(--bg-elevated)`) so they stay crisp instead of turning muddy gray.

## Typography, spacing, and radii

- **Fonts**: always use `var(--font-ui)` for prose/controls and `var(--font-mono)` for IDs, paths, code, JSON, and metrics.
- **Type scale**:
  - Panel / card section title: `14px`–`15px`, weight `600`, `letter-spacing: -0.01em`
  - Body text & controls: `13px`, line-height `1.45`
  - Table cells & secondary copy: `12px`, `color: var(--fg-muted)` for metadata
  - Micro labels, table headers, badges, inline code: `11px`
  - Numeric columns, counts, timestamps, metrics: always set `font-variant-numeric: tabular-nums`
- **Spacing grid (4 px rhythm)**:
  - Compact gaps between icon/text or inline controls: `6px`–`8px`
  - Section/card internal padding: `12px`–`14px` (inline cards) or `14px`–`16px` (side panes / windows)
  - Vertical gap between sections: `12px`–`16px`
- **Corner radii**:
  - Buttons, inputs, small controls: `6px`–`7px`
  - Nested rows / key-value cards / icon frames: `8px`
  - Outer containers / tables / panels: `10px`
  - Status chips / capsules: `999px`

## Components: buttons, inputs, tables, and chips

- **Button hierarchy** (uniform `28px` height; `24px` inside compact toolbars; `font-size: 12px; font-weight: 500; border-radius: 6px`):
  1. **Primary** (at most **one** per view/dialog): `background: var(--button-primary-bg); color: var(--button-primary-fg); border: 1px solid transparent;`
  2. **Outlined (default secondary)**: `background: transparent; color: var(--fg); border: 1px solid rgba(var(--tint-rgb), 0.1);` — hover fills with `var(--hover)`.
  3. **Ghost (borderless icon/toolbar action)**: `background: transparent; border: 0;` — hover fills with `var(--button-ghost-hover-bg)` (or `var(--button-ghost-danger-hover-bg)` + `var(--button-danger-fg)` for destructive icons).
  4. **Danger (delete/reset)**: soft tinted fill `var(--button-danger-bg)` + `var(--button-danger-fg)` + `1px solid var(--button-danger-border)` (or outlined 10% stroke turning danger-tinted on hover). Never use glaring full-saturation red blocks in list rows.
  5. **Disabled**: `opacity: 0.45; cursor: not-allowed;` — never change fill on hover when disabled.
- **Inputs & search boxes**: `height: 30px`, `padding: 0 10px`, `border-radius: 6px`, `border: 1px solid rgba(var(--tint-rgb), 0.1)`, `background: var(--bg-elevated)` in light / `rgba(var(--tint-rgb), 0.04)` in dark. Focus ring: `outline: 2px solid var(--accent); outline-offset: 1px;`.
- **Tables & lists**:
  - Prefer a **single unified table** (`border-collapse: collapse`, `1px solid rgba(var(--tint-rgb), 0.08)` row dividers, `11px` muted header, comfortable `10–14px` vertical row padding) over fragmented stacked cards.
  - Center-align narrow status/toggle columns with their headers; align row action buttons cleanly on the right; hover highlight with `var(--row-hover)`.
- **Status chips**: compact capsules (`height: 20px; padding: 0 8px; border-radius: 999px; font-size: 11px; font-weight: 500`) using tinted semantic pairs (`--success-bg`/`--success-text`, `--warn-bg`/`--warn-text`, `--danger-bg`/`--danger-text`, or neutral `rgba(var(--tint-rgb), 0.07)`/`--fg-muted`).
- **Hover & focus discipline**: always wrap `:hover` rules inside `@media (hover: hover)` so touch devices never get sticky hover, add subtle `:active` feedback, and always style `:focus-visible`.

## Interaction and state patterns

- **Four mandatory states**: every async view should cleanly render **Loading** (concise status or subtle shimmer — never blank white flash), **Empty** (one clear sentence + optional primary CTA), **Error** (tinted inline banner with human message + **Retry** button), and **Populated**.
- **Inline card auto-sizing**: attach a `ResizeObserver` to `document.body` and post `{ jsonrpc: "2.0", method: "ui/size-changed", params: { height: document.body.scrollHeight } }` (debounced ~50 ms) so the inline card smoothly fits its content between `120 px` and `720 px` with zero clipped controls or double scrollbars.
- **Side pane layout**: keep filter/search/action controls pinned at the top, scroll only the data region (`flex: 1; min-height: 0; overflow-y: auto`), and preserve scroll/selection state when `ui/notifications/tool-result` refreshes data.
- **Interactive handoff to Larry Agent**:
  - When the user selects an item, row, or filter in your UI that should inform their *next* prompt, call `ui/update-model-context` (appears as a removable pill in the composer — non-intrusive).
  - Only call `ui/message` when the user clicks an explicit "Ask Larry…" / "Send to chat" button — **never** fire `ui/message` automatically on mount or selection.
  - For destructive actions (delete, purge, overwrite), require an explicit inline confirmation or confirm step.
- **Keyboard accessibility**: support `Enter` to submit forms, `Escape` to cancel inline edits/popovers, and real `<button type="button">` elements (never clickable `<div>`s without keyboard semantics).

## Icon, copy, and localization rules

- **Plugin identity icon (`assets/logo.svg` or `plugin.json` `logo`)**:
  - Provide a **square (`1:1`), non-rounded** SVG (preferred) or PNG/WebP ≤ 512 KiB (recommended `viewBox="0 0 256 256"`).
  - Fill the full square edge-to-edge with a clean background color/gradient and keep the foreground glyph inside **~14% safe padding** on all sides.
  - **Never** draw your own rounded rect border or outer shadow — Larry Agent clips every plugin icon uniformly (`36×36/r8` in tables, `40×40/r9` in install preview, `48×48/r11` in detail hero).
- **Right Dock icon (`la-plugin.json` `dockIcon` or `assets/dock-icon-glass.svg` + `assets/dock-icon-color.svg`)** — **Dock-only** (never replaces `logo` in Tools & Plugins):
  - Matches Larry Agent's native Third Pane Dock style: **flat light-glass (frosted translucent monochrome) at rest, blooming into full color only on mouse over / focus** (`18×18` render slot, `viewBox="0 0 24 24"`, ~`2.1` unit outer breathing room, transparent canvas).
  - **Recommended dual-layer setup** (`dockIcon: { glass, color }`):
    - **Resting light-glass SVG (`glass`)**: use `currentColor` for fills, strokes, and gradient stops — Larry Agent automatically maps `currentColor` to `#ffffff` in Dark mode and `#1c2430` in Light mode (or supply `{ dark, light }` paths for hand-tuned per-theme glass SVGs). Follow the native glass opacity recipe: body fill gradient `0.16 → 0.12`, rim stroke gradient `0.48 → 0.32` (`stroke-width="1.2"`), inner glyph `0.64` (`stroke-width="1.75"`, rounded caps/joins).
    - **Hover color SVG (`color`)**: share the exact same outer silhouette (`viewBox="0 0 24 24"`) with vibrant diagonal gradient fill + crisp `#ffffff` inner glyph so the 150 ms crossfade feels seamless.
  - **Shorthand / fallback**: a single string (`"dockIcon": "assets/dock-icon.svg"`) or legacy `logo` without `dockIcon` is rendered colorless/frosted at rest (`grayscale(1)`) and turns colorful only on hover/focus.
  - **Numeric corner badge**: plugins can display a native corner count badge on their Dock icon via Host RPC `ui.setBadge({ count, entrypointId? })` or MCP App iframe `ui/set-badge` (`{ count, entrypointId? }`). Setting `count: 0` (or `null`) hides the badge; counts `> 99` format as `99+`.

```xml
<!-- assets/dock-icon-glass.svg — light-glass resting state (auto Dark & Light via currentColor) -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="g-body" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="currentColor" stop-opacity="0.16"/>
      <stop offset="1" stop-color="currentColor" stop-opacity="0.12"/>
    </linearGradient>
    <linearGradient id="g-rim" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="currentColor" stop-opacity="0.48"/>
      <stop offset="1" stop-color="currentColor" stop-opacity="0.32"/>
    </linearGradient>
  </defs>
  <rect x="2.1" y="2.1" width="19.8" height="19.8" rx="3.9" fill="url(#g-body)" stroke="url(#g-rim)" stroke-width="1.2"/>
  <path d="M7.5 12.2 10.6 15.2 16.6 8.8" fill="none" stroke="currentColor" stroke-opacity="0.64" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
</svg>

<!-- assets/dock-icon-color.svg — hover/focus colorful state (same silhouette) -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24">
  <defs>
    <linearGradient id="c-base" x2="1" y2="1">
      <stop stop-color="#38aaff"/><stop offset=".52" stop-color="#4e78f8"/><stop offset="1" stop-color="#6c4df0"/>
    </linearGradient>
    <clipPath id="c-clip"><rect x="2.1" y="2.1" width="19.8" height="19.8" rx="3.9"/></clipPath>
  </defs>
  <g clip-path="url(#c-clip)">
    <rect width="24" height="24" fill="url(#c-base)"/>
    <path d="M0 15.2 24 7.8V24H0Z" fill="#2c3bc6" opacity=".45"/>
  </g>
  <path d="M7.5 12.2 10.6 15.2 16.6 8.8" fill="none" stroke="#ffffff" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```
- **In-UI icons**: use crisp monochrome `14–16px` outline SVGs (`fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"`). Never mix filled and outline icon styles in the same toolbar or row.
- **Localization (`en` / `zh`)**: inspect `hostContext.locale` (e.g. `locale.toLowerCase().startsWith("zh")`) on `ui/initialize` and `ui/notifications/host-context-changed` so labels, empty states, and buttons follow the user's language seamlessly.

## Ready-to-paste base stylesheet

Drop this minimal stylesheet into any MCP App (`ui://...`) or standalone window HTML to match Larry Agent in both Dark and Light themes:

```css
:root {
  color-scheme: dark;
  --bg: #141414; --bg-elevated: #141414; --surface-2: #1b1b1b;
  --fg: #e8e8e8; --fg-muted: #9a9a9a; --fg-dim: #6a6a6a;
  --tint-rgb: 255, 255, 255; --hover: rgba(255, 255, 255, 0.06);
  --row-hover: rgba(255, 255, 255, 0.05); --accent: #00e5ff; --on-accent: #111111;
  --button-primary-bg: var(--accent); --button-primary-fg: var(--on-accent);
  --button-danger-bg: rgba(248, 81, 73, 0.14); --button-danger-fg: #ff8580;
  --button-danger-border: rgba(248, 81, 73, 0.25);
  --button-ghost-hover-bg: rgba(106, 168, 255, 0.14);
  --success-text: #6dca8c; --success-bg: rgba(63, 185, 80, 0.14);
  --warn-text: #e0a33a; --warn-bg: rgba(210, 153, 34, 0.12);
  --danger-text: #f85149; --danger-bg: rgba(248, 81, 73, 0.14);
  --code-surface: #0d0d0d; --code-border: rgba(255, 255, 255, 0.08);
  --font-ui: "SF Pro Text", "Inter Var", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "JetBrains Mono", Consolas, monospace;
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f8fafc; --bg-elevated: #ffffff; --surface-2: #eef4fa;
  --fg: #17202b; --fg-muted: #536171; --fg-dim: #5f6e7f;
  --tint-rgb: 0, 0, 0; --hover: rgba(0, 122, 255, 0.07);
  --row-hover: rgba(0, 122, 255, 0.05); --accent: #006bd6; --on-accent: #ffffff;
  --button-danger-bg: rgba(198, 40, 40, 0.1); --button-danger-fg: #c62828;
  --button-danger-border: rgba(198, 40, 40, 0.22);
  --button-ghost-hover-bg: rgba(0, 107, 214, 0.08);
  --success-text: #1e7a3c; --success-bg: rgba(30, 122, 60, 0.12);
  --warn-text: #986400; --warn-bg: rgba(245, 158, 11, 0.08);
  --danger-text: #b91c1c; --danger-bg: rgba(198, 40, 40, 0.1);
  --code-surface: #f1f5f9; --code-border: rgba(0, 0, 0, 0.08);
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0; padding: 0; background: transparent; color: var(--fg);
  font: 13px/1.45 var(--font-ui); -webkit-font-smoothing: antialiased;
}
.card {
  border: 1px solid rgba(var(--tint-rgb), 0.1); border-radius: 10px;
  background: var(--bg-elevated); padding: 12px 14px;
}
.btn {
  display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
  border-radius: 6px; font: 500 12px/1 var(--font-ui); cursor: pointer;
  border: 1px solid rgba(var(--tint-rgb), 0.1); background: transparent; color: var(--fg);
}
.btn-primary { background: var(--button-primary-bg); color: var(--button-primary-fg); border-color: transparent; }
.btn-danger { background: var(--button-danger-bg); color: var(--button-danger-fg); border-color: var(--button-danger-border); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn:focus-visible, .input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
@media (hover: hover) {
  .btn:hover:not(:disabled) { background: var(--hover); }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.06); }
}
.input {
  height: 30px; padding: 0 10px; border-radius: 6px; font: 13px var(--font-ui);
  border: 1px solid rgba(var(--tint-rgb), 0.1); background: var(--bg-elevated); color: var(--fg);
}
.chip {
  display: inline-flex; align-items: center; height: 20px; padding: 0 8px;
  border-radius: 999px; font-size: 11px; font-weight: 500; font-variant-numeric: tabular-nums;
  background: rgba(var(--tint-rgb), 0.07); color: var(--fg-muted);
}
.chip.ok { background: var(--success-bg); color: var(--success-text); }
.chip.warn { background: var(--warn-bg); color: var(--warn-text); }
.chip.err { background: var(--danger-bg); color: var(--danger-text); }
```
