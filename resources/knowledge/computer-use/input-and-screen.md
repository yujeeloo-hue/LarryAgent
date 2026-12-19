---
title: Computer Use input and screen tools
category: computer-use
summary: "Multi-step desktop planning, coordinates, locating targets (accessibility, OCR, inline screenshots), mouse/keyboard observe_after, and delivery modes."
keywords: [computer use, computer_mouse, computer_keyboard, computer_ui, computer_screen, computer_system, coordinates, click, ocr, accessibility, observe_after, multi-step, planning, 截图, 点击, 坐标, 多步规划]
related_tools: [computer_system, computer_mouse, computer_keyboard, computer_ui, computer_screen, computer_batch, computer_handoff, read_image]
guide_for: [computer_system, computer_mouse, computer_keyboard, computer_ui, computer_screen]
version: 4
updated_at: 2026-12-16
---

## Multi-step planning and reflection

Desktop UIs are partially observable and dynamic. Do not guess hidden menus or future button coordinates up front; split planning into two levels:

1. **Macro milestones (3–6 steps)** — inspect the current desktop/app once, then record outcome-based milestones with `create_plan` / `update_plan` (e.g., `1. Open target app and sign in → 2. Filter last month's report → 3. Export CSV and verify file`). Revise milestones immediately when unexpected dialogs, errors, or alternate layouts appear.
2. **Micro execution** — prefer CLI / shell / AppleScript when faster and cleaner than GUI. Inside an active app window, bundle 2–8 predictable steps into one `computer_batch` (read `read_knowledge("computer-use/batch-and-handoff")`), or use `computer_screen pursue` when a decision model is configured. On exploratory single clicks/keys/scrolls, pass `observe_after: true` so the updated window comes back in the same tool round.
3. **Autonomous progress & reflection** — keep advancing until the final goal is visually verified; pause only for `computer_handoff` (passwords, QR codes, confirmations, user-only steps). If **2 consecutive actions** leave the screen unchanged, stop repeating: decide whether it was a **grounding failure** (wrong coordinates, unfocused window, occluded element, `borrow_pointer: true` needed) or a **planning failure** (wrong path/entry point), and switch strategy.

> Setting → Computer Use → **Include Computer Use tools by default** (enabled by default) is the single switch controlling whether all 7 `computer_*` tools are eagerly included in every session (individual Include toggles are disabled in Tools).

## Core loop

1. **Look** — find the target with the cheapest reliable source: `computer_ui` (accessibility tree) → `computer_screen locate` / `find_text` (OCR) → `computer_screen capture` (attaches the screenshot directly in the tool result when multimodal tool images are enabled, or returns a vision description when configured — no extra `read_image` round needed unless `status` is `"saved"`).
2. **Act** — prefer `computer_batch` for 2–8 predictable steps in one window; for single exploratory actions (`computer_mouse`, `computer_keyboard`, `computer_ui click`), pass `observe_after: true` when you need to inspect the resulting screen right away.
3. **Verify** — `computer_batch` checkpoints, `observe_after: true`, `computer_screen wait_for`, or a click's `expect` (with a decision model) — never a shell sleep or repeated `capture` + `read_image` loops.

To keep long tasks focused and fast, the model wire context retains only the **latest 3 desktop screenshots** as image frames and only the **latest 1 single-window AX element table** (`#N` handles); older desktop captures and AX tables fold into short text notes.

## Single-window AX tables and `#N` native handles

- Single-window observations (`computer_batch` checkpoints, `observe_after: true`, and `computer_screen capture` with `app`) attach a compact **Single-Window AX Elements** table alongside the compressed screenshot (never attached for full-screen captures).
- Each visible actionable control gets a short `#N` handle (e.g. `#4 Button "Save" @(612,104)`) tied to the table's `table_id`.
- Pass `ref: { table_id, id }` to `computer_ui` (`click` / `type` / `focus`) or `computer_batch` (`click` / `type`) to act **natively first** (`AXPress` / `AXFocused` / `AXValue` on macOS; `Invoke` / `Toggle` / `SelectionItem` / `ExpandCollapse` / `ValuePattern` / `SetFocus` on Windows) with **zero tree walk** and automatic fallback to cursor/keyboard if the control lacks native action support.
- If a cached ref returns `stale_target` (window updated or expired after 30 s), inspect the latest table or re-observe.

## Coordinates

- Global coordinates everywhere: macOS screen points; Windows physical pixels. Secondary displays may have negative coordinates.
- `computer_system info` reports displays (origin / size / scale), permissions with fix hints, helper version and the frontmost pid — check it first when coordinates or permissions look wrong.
- `region` = `[x, y, width, height]` in the same global coordinates. Omitted region: macOS main display; Windows all displays.

## computer_system

- `action`: `info` (default) | `request_permissions` (macOS prompts) | `hide_jellybot` | `show_jellybot` (`focus` optional). Permission level 0.
- The app hides its own windows automatically when they cover a target or hold keyboard focus (`avoid_occlusion`, default true); they come back when the turn ends.
- Never drive the app's own UI through `computer_ui` (reading its own accessibility tree in-process traps the app); look at it with `computer_screen`.

## computer_ui (accessibility)

- `windows` — an app's on-screen windows and whether it is frontmost (a listed window means the app is running; click it to activate).
- `find` — elements by `role` and/or `name` (exact > prefix > substring, case-insensitive) in `app` (pid, macOS bundle id or app name, Windows process name or window title); optional `window_title`, `timeout` (default 5 s). Returns frames, centers, and cached `table_id` + `ref_id`.
- `click` — act on either a cached `ref: { table_id, id }` (fastest, native-first, zero tree walk) OR find then click match `index` (default 0); `observe_after: true` attaches a post-click screenshot + single-window AX table; `dry_run` returns the target only.
- `type` / `focus` — act directly on a cached `ref: { table_id, id }` (non-password text insertion via native AX with automatic keyboard fallback, plus optional `submit: true`).
- `dock` — Dock / taskbar icons (click to launch or activate). `menubar` — menu items of the frontmost app (`menu` filter, e.g. `File` / `文件`). `hit_test` — element at (`x`, `y`).
- Roles accept either vocabulary: `AXButton` / `ButtonControl` / `Button`.

## computer_screen (screenshots and OCR)

| action | Use |
| --- | --- |
| `capture` | Save compressed JPEG by default (or `.png` if explicit `path` ends in `.png`; optional `app` for single-window capture + compact `#N` AX table, or `region`) and attach directly in the tool result; only call `read_image` if `status` is `"saved"` |
| `find_text` | OCR for `text` (substring, case-insensitive), returns a center ready to click; `index` for later matches |
| `read_text` | Every recognized line with centers |
| `wait_for` | Poll every 0.7 s until `text` shows (up to `timeout_s`, default 10) |
| `locate` | Element matching a description (`target`); one center with a decision model, otherwise OCR lines to choose from |
| `pursue` | Decision model only: reach a short `goal` with up to `max_steps` (default 6) local clicks / scrolls |

- `lang`: `zh-Hans` (default, also reads English) | `en`.
- `wait_for`, `locate`, `pursue` read the front window (or `app`'s window), else the whole screen.
- `pursue` stops before typing, before any step with a material effect the goal does not clearly authorize, and whenever unsure; it returns steps done and the current screen text.

## computer_mouse

- `action`: `position` | `move` | `click` | `drag` | `scroll` | `hold` | `release`.
- `click`: optional `x` / `y` (omit to click in place), `button` left|right|middle, `clicks` 1–3, `modifiers` (e.g. `["cmd","shift"]`; `cmd` = Ctrl on Windows), `hold` seconds (default 0.05), `duration` glide.
- `drag`: `from_x`, `from_y`, `to_x`, `to_y`. `scroll`: at the pointer, `delta_y` > 0 up / < 0 down, `delta_x` > 0 right, `unit` line (default) | pixel.
- `observe_after`: optional boolean (default false) on `click` / `drag` / `scroll` — settles briefly and attaches a fresh front-window observation/screenshot in the same tool result.
- `expect`: visible text you expect after a click; with a decision model `result.verification` says yes / no / unclear plus dialog / error flags. Not for keyboard focus or window order (`not_checkable`).
- Delivery (`result.delivery.mode`): `borrowed` (default for click, drag, and hold/release — briefly moves the physical cursor to the target, settles hover and mouseUp, then restores it), `accessibility` (sliders, title-bar moves / edge resizes, macOS menu bar / Dock / Control Center, Windows taskbar / Start / tray), or `background` (hover glides and scroll when supported).
- If an `accessibility` or `background` action had no visible effect, retry ONCE with `borrow_pointer: true`.

## computer_keyboard

- Input goes to the focused app — make sure the right window is frontmost first.
- `press` — one `key` (`return`, `tab`, `esc`, `space`, `backspace`, `delete`, arrows, `home`, `end`, `pageup`, `pagedown`, `f1`–`f12`, or one character of any script) with optional `modifiers` (`cmd` / `ctrl` / `shift` / `alt` (option) / `win` / `fn`).
- `combo` — `keys`: modifiers then the main key, e.g. `["cmd","c"]`.
- `type` — `text` char by char (newlines press Return here — unlike `computer_batch` `type`, which rejects newlines). `speed` auto (default: URLs and text ≥ 24 chars fast, short text human-paced) | fast | human; `interval_ms` / `jitter_ms` for human pacing when a site watches typing rhythm.
- `observe_after`: optional boolean (default false) — settles briefly and attaches a fresh front-window observation/screenshot in the same tool result.
- Never type passwords; use `computer_handoff kind=password` (`read_knowledge("computer-use/batch-and-handoff")`).

## Permissions and dry runs

- `computer_system` and `computer_handoff` are level 0; mouse, keyboard, ui, screen and batch are level 1 (Bypass permissions). Read-only calls (`computer_mouse position`, `computer_ui` actions other than `click`, and `dry_run: true`) are auto-allowed even without Bypass permissions.
- `dry_run: true` returns the plan without acting (mouse, keyboard, ui click).
- Platform specifics: `read_knowledge("computer-use/windows-notes")` / `read_knowledge("computer-use/macos-notes")`. Failures: `read_knowledge("computer-use/troubleshooting")`.
