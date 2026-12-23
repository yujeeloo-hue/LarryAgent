---
title: Computer Use batches and user handoff
category: computer-use
summary: "Running 2–8 predictable steps in one computer_batch call (AX/OCR/coords click, scroll, type, screen_shows wait), and handing user-only steps via computer_handoff."
keywords: [computer_batch, computer_handoff, batch, handoff, password, qr code, sign in, confirm, scroll, screen_shows, 批量, 登录, 密码, 扫码]
related_tools: [computer_batch, computer_handoff, computer_ui, computer_screen, computer_keyboard]
guide_for: [computer_batch, computer_handoff]
version: 4
updated_at: 2026-12-16
---

## When to batch vs when to stop and observe

| Situation | Use |
| --- | --- |
| 2–8 predictable steps in ONE active window (focus → type → submit → wait → click/scroll) | `computer_batch` (returns a fresh screenshot checkpoint automatically) |
| Navigating visible labels with clicks/scrolls (decision model configured) | `computer_screen pursue` |
| Switching apps/windows, handling unknown popups/dialogs, or clicking a target whose outcome is unpredictable | Single tool (`computer_mouse` / `computer_ui click` / `computer_keyboard`) with `observe_after: true` |
| Passwords, QR codes, CAPTCHAs, destructive confirmations, or choices only the user can make | `computer_handoff` |

- Every step folded into `computer_batch` saves a full model round.
- Send `computer_batch` as the **only** Computer Use call in that assistant response.

## computer_batch examples

**Accessibility-backed search + click:**
```json
{"app": "Google Chrome", "window_title": "Inbox", "steps": [
  {"action": "press", "keys": ["cmd", "l"]},
  {"action": "type", "text": "https://example.com/reports", "submit": true},
  {"action": "wait_for", "until": "screen_shows", "text": "Monthly report", "timeout_s": 6},
  {"action": "click", "text": "Monthly report"}
]}
```

**Web / Electron / custom UI (coordinate click + type + scroll + OCR wait):**
```json
{"app": "Notion", "steps": [
  {"action": "click", "x": 420, "y": 140},
  {"action": "type", "text": "Q4 summary", "submit": true},
  {"action": "wait_for", "until": "screen_shows", "text": "Results", "timeout_s": 5},
  {"action": "scroll", "delta_y": -6},
  {"action": "click", "text": "Export CSV"}
]}
```

## computer_batch arguments

- `app` (required): frontmost app name, bundle id or pid. `window_title`: optional title substring verified at the start.
- `steps`: 1–8 items, each one of:
  - `click` — pass **exactly one** targeting mode (plus optional `button` `left|right|middle`, `clicks` `1–3`):
    - `ref`: `{ table_id, id }` from the latest Single-Window AX Elements table — fastest, native-first, zero tree walk.
    - `target`: exact accessibility `name` or `automation_id` (optional `role`; `role` alone is rejected).
    - `text`: visible OCR text inside the front window (optional `index` default 0, `lang` `zh-Hans|en`).
    - `x` and `y`: global coordinates inside the front window (verified non-occluded before clicking).
  - `press` — `keys` (1–5, main key last); optional `target` (`name`, `automation_id`, or `role`) = focused element to verify first.
  - `type` — `text` (≤ 240 chars, single-line **without newlines** — newlines are rejected; set `submit: true` or add a `press` `["return"]` step to submit). Pass optional `ref: { table_id, id }` for native-first field insertion with automatic keyboard fallback, pass `target` to verify a specific focused field first, or omit both to type into the currently focused field (blocks protected password fields and non-editable buttons/checkboxes/menus). Never passwords.
  - `scroll` — non-zero `delta_x` and/or `delta_y` (`delta_y > 0` up, `< 0` down), optional `x` / `y` inside the window (defaults to window center), optional `unit` `line` (default) | `pixel`.
  - `wait_for` — timeout `0.25–8` s (default `2`):
    - `until`: `appears` | `disappears` | `focused` with accessibility `target` (`name`, `automation_id`, or `role`).
    - `until`: `screen_shows` with `text` (visible OCR text, or a description when a decision model is configured) inside the front window.
  - `handoff` — checkpoint: `kind` `user_action` (default) | `confirmation` | `password` | `qr_code`, `reason` ≤ 200 (`password` and `qr_code` checkpoints omit the screenshot).
- Include `wait_for` between navigation/submission and follow-up clicks so the batch does not race page loads.

## Stop rules and results

- The batch verifies the window before and after input and stops on a failure, changed window, modal dialog, occluded target, user takeover, or handoff checkpoint.
- Returns completed and skipped steps, the stopping reason, and a fresh checkpoint screenshot plus (when available) a Single-Window AX Elements table (`#N` handles) attached directly in the tool result.
- Treat any possibly applied step as unknown until verified.
- Put a `handoff` checkpoint before any step that needs user confirmation.

## computer_handoff kinds

| kind | Use |
| --- | --- |
| `action` (default) | A step only the user can do, then Done. Add `wait_for` to finish automatically when the screen changes |
| `choice` | Pick one of 2–6 `options` (`label` ≤ 40, `detail` ≤ 60); `allow_custom` for typed answers |
| `confirm` | Before a destructive or irreversible step (default timeout 5 minutes) |
| `password` | Sign-in password (never in chat or arguments) |
| `qr_code` | Scan a login QR code |

- `title` (required): short imperative or question in the user's language (< ~60 chars). `message`: one sentence. `confirm_label` / `cancel_label`.
- `target`: `region` or an element (`app`, `role`, `name`, `window_title`, `index`) to point at; omitted → corner tip. On macOS a tip appears beside the target plus a conversation card; whichever answers first wins.
- `wait_for`: `until` `appears` | `disappears` (element) | `title_contains` (`app` window title contains `text`) | `screen_shows` (OCR text; with a decision model also a description), checked every 1.5 s. `app` required except for `screen_shows`.
- `timeout_s`: 10–3600; default none (confirm 300).
- Returns outcome, optional choice, `password_present` / `password_filled`, answer channel and wait time. After `skipped`, `declined` or `timeout`, do NOT perform that step.

## Browser sign-in procedure

1. Check for autofill: `password_present=true` (from `computer_ui`) or visible masked characters means the password is already there.
2. If present: click the enabled Sign in button ONCE, then verify the outcome. While sign-in is pending, wait for its result.
3. If it fails and a new password is needed: `computer_handoff kind=password sign_in_failed=true`.
4. If the field is genuinely empty and autofill cannot supply it: `kind=password` without `sign_in_failed`.
5. For password handoffs set `target.app` and focus the real password field, or set `target.region` tightly around it. The desktop card fills a verified field directly.
6. QR login: `kind=qr_code` with `target.region` tightly around the whole code and its blank border.
- Never reveal or request a password in chat, options or tool arguments. Saved logins (Setting → Computer Use → Saved logins) may fill a password without asking.
