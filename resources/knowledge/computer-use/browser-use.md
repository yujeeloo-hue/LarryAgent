---
title: Built-in Browser Use (CDP element tables, batches, handoff, and annotations)
category: computer-use
summary: "Operating webpages inside Larry's built-in third-pane Browser using fast OCR-free CDP snapshots (#N refs), multi-step browser_batch actions, Stop/handoff protocols, and user Page Annotations."
keywords: [browser_tabs, browser_navigate, browser_snapshot, browser_batch, browser_eval, browser, web, cdp, dom, shadow dom, iframe, annotation, handoff, stop, 浏览器, 网页, 内置浏览器, 标注, 元素]
related_tools: [browser_tabs, browser_navigate, browser_snapshot, browser_batch, browser_eval]
guide_for: [browser_tabs, browser_navigate, browser_snapshot, browser_batch, browser_eval]
version: 1
updated_at: 2026-12-19
---

## Built-in Browser vs Desktop Computer Use

Always choose the **built-in Browser (`browser_*`)** whenever the task is on a webpage, localhost dev server, web app, or SaaS admin console:

| Situation | Preferred Tool | Why |
| --- | --- | --- |
| Any `http://` / `https://` website, web app, dashboard, or `localhost` preview | `browser_*` (`browser_tabs`, `browser_navigate`, `browser_snapshot`, `browser_batch`, `browser_eval`) | Fast (~15–30 ms) DOM+ARIA element table via CDP; zero OCR; penetrates Shadow DOM & iframes; does not steal the user's physical OS mouse/keyboard; no macOS Screen Recording or Accessibility permissions required; persistent cookies/logins |
| Native desktop applications (Finder, Xcode, Unreal Editor, WeChat desktop, OS dialogs) | `computer_*` (`computer_batch`, `computer_ui`, `computer_screen`, etc.) | OS-level windows outside Chromium |

- **Per-conversation tabs, global login persistence**: Each conversation has its own browser tabs, while cookies and sessions persist globally across conversations and restarts (`persist:larry-browser`).
- **Default visibility**: When the user already opened a webpage in the third-pane Browser tab, the live environment context lists the open tab IDs, titles, and URLs. Call `browser_snapshot` right away instead of asking the user to copy-paste URLs or screenshots.

---

## Fast OCR-Free Observation (`browser_snapshot`)

`browser_snapshot` reads the active (or specified `tab_id`) page without locking user input and returns two structured blocks:

1. **Interactive Element Table** (`#N` handles with a `table_id`):
   ```text
   [Built-in Browser Snapshot | tab=btab_1a2b | table=br_3 | url="https://..." | viewport=920x780 | scroll=0/2400 | 38 interactive elements | use ref={table_id,id} in browser_batch]
   #1 link "Pull requests" -> /org/repo/pulls @(214,32)
   #2 textbox "Search" placeholder="Filter issues" @(410,32)
   #3 button "New issue" @(845,118)
   #4 checkbox "Only open" @(120,174) [checked]
   ```
2. **Visible Page Text Digest**: Headings, alerts, labels, and visible text in reading order.

Rules for efficient observation:
- **Skip screenshots by default** (`include_screenshot: false`). The element table + text digest already cover 85–90% of navigation, form filling, filtering, and verification.
- Pass `include_screenshot: true` only when you genuinely need visual judgment (CSS layout/alignment checks, charts, canvas, image verification, or custom unlabeled icon buttons).
- Earlier browser snapshots are automatically folded out of context, keeping token usage lean across multi-step flows.

---

## Multi-Step Execution (`browser_batch`)

Fold 2–10 predictable actions into a single `browser_batch` call to save model turns.

### Targeting priority (fastest & most reliable first)
1. **`ref: { table_id, id }`** from the latest `browser_snapshot` / `browser_navigate` / `browser_batch` result — resolves the live DOM node inside an isolated CDP world (including Shadow DOM and child iframes), automatically scrolls it into view, and computes fresh coordinates right before clicking.
2. **`selector`** (CSS selector, e.g., `[data-testid="submit"]` or a selector provided by the user's **Page Annotations**).
3. **`x`, `y`** viewport coordinates — only as a last resort for `<canvas>` or custom hit areas.

### Step catalog
- `click`: `ref` | `selector` | `x, y`; optional `button` (`left|right|middle`), `clicks` (`1|2|3`).
- `type`: `text`, optional `ref` | `selector`, `clear: true` (select-all + delete first), `submit: true` (press Enter after inserting). Uses CDP `Input.insertText` so CJK/IME text and React/Vue controlled inputs work reliably. **Never types into `<input type="password">` — use `fill_login` when a saved login exists, or `handoff` otherwise.**
- `press`: `key` (`Enter`, `Tab`, `Escape`, `Backspace`, `Delete`, `ArrowDown`, `PageDown`, etc.) + optional `modifiers` (`["cmd"|"ctrl"|"alt"|"shift"|"meta"]`).
- `select`: `<select>` dropdown via `ref`/`selector` + `value` or visible `label`.
- `hover`: trigger hover menus/tooltips via `ref`/`selector`/`x, y`.
- `scroll`: scroll a `ref`/`selector` into view, OR `direction: "up" | "down" | "top" | "bottom"`, OR `delta_x` / `delta_y`.
- `wait_for`: `until: "text" | "selector" | "url_includes" | "network_idle" | "ms"`, with `timeout_s` (default 5). Always place `wait_for` after clicks/submits that trigger async loads or route transitions so follow-up steps do not race the DOM.
- `upload_file`: attach workspace-allowed local `paths` directly to `<input type="file">` via CDP without opening an OS file dialog.
- `fill_login`: automatically fills saved account & password for the current page origin directly inside the main process (OS-encrypted vault via CDP `Input.insertText` — **password plaintext never enters LLM context, logs, or snapshots**) and submits by default (`submit: true`). Optional `account` (auto-selected when only one account is saved for the origin), `account_ref`/`account_selector`, `password_ref`/`password_selector`. Handles both single-step and two-step login pages (if only the email step is visible, fills the email and submits so you can call `fill_login` again on the password step).
- `handoff`: temporarily unlocks the browser and shows a banner (`Continue` / `Stop`) so the user can perform sensitive or human-only steps directly on the page. When the user signs in during or outside a handoff, successful credentials are automatically saved for future `fill_login` calls (unless disabled in Settings → Computer Use).

### Example: Search, filter, and open result in one turn
```json
{
  "steps": [
    { "action": "type", "ref": { "table_id": "br_3", "id": 2 }, "text": "is:open label:bug", "clear": true, "submit": true },
    { "action": "wait_for", "until": "network_idle", "timeout_s": 6 },
    { "action": "wait_for", "until": "text", "text": "bug", "timeout_s": 5 }
  ]
}
```

---

## Control Lock, Stop Button, and Handoff Discipline

While `browser_navigate` or `browser_batch` is running:
- The built-in Browser locks user pointer/keyboard input with a glowing frame, live virtual cursor, and a prominent **Stop** button so user clicks cannot race your actions.
- **If the user clicks Stop**: the tool immediately aborts and returns `stopped_by_user: true` with the current URL and snapshot. **Respect it immediately — do NOT silently retry or re-lock the browser.** Summarize what was completed and ask the user what they want to do next (or wait for them to finish manual edits).
- **Automatic login (`fill_login`) before `handoff`**:
  - Whenever `browser_snapshot` includes `[Saved logins for this origin: ...]` on a sign-in page, prefer `browser_batch` with `{ "action": "fill_login", "submit": true }` + `wait_for` so you can sign in autonomously without bothering the user.
  - If multiple accounts are listed and the user did not specify one, ask which account to use rather than guessing.
  - If `fill_login` fails, credentials are rejected, or 2FA/CAPTCHA appears, do NOT loop blindly — use `handoff` immediately.
- **When to use `handoff` (mandatory)**:
  - Sign-in forms where **no saved login** exists for the current origin (or saved login was rejected)
  - 2FA / SMS / email OTP codes / QR code logins
  - CAPTCHAs / bot verification challenges (**never attempt to solve or bypass a CAPTCHA**)
  - Payments, checkout submissions, or irreversible destructive actions (deleting accounts/resources, sending external messages/emails on the user's behalf)
- Put `handoff` as a clear step with an actionable `message` matching the active UI language (English by default, e.g., `"Please complete sign-in and verification in the browser, then click Continue."`).

---

## Working with User Page Annotations

Users can annotate elements or regions directly on any webpage inside the Browser tab. Those messages arrive with `Page annotations [web:...]` containing:
- Annotated screenshot attachment(s) with numbered pins (`①`, `②`, …)
- Exact `tabId`, `url`, `title`
- Per-pin `selector`, `label`, `text`, `rect`, computed `styles`, `outerHtml`, and user `comment`.

Use them directly:
- To **operate on the pinned elements**: pass `tab_id` from the payload and target the exact `selector` (or confirm via `browser_snapshot`) inside `browser_batch`.
- To **edit code for a `localhost` dev preview**: match the pin's `selector`, `text`, `outerHtml`, and `styles` against workspace source files, edit the code, reload or wait for HMR, and verify via `browser_snapshot` (`include_screenshot: true` if visual polish was requested).

---

## Extracting Large Structured Data (`browser_eval`)

When the user wants data from a long table, list, or page state (e.g., extracting 50 rows of metrics or checking DOM/Redux state), prefer a single read-only `browser_eval` IIFE returning compact JSON over scrolling and screenshotting repeatedly:

```json
{
  "expression": "(() => Array.from(document.querySelectorAll('table tbody tr')).slice(0, 50).map(tr => Array.from(tr.cells).map(td => td.innerText.trim())))()"
}
```

---

## Troubleshooting

- **Stale element ref (`Element ref is stale`)**: A SPA re-render or navigation replaced the DOM node. Call `browser_snapshot` to obtain fresh `table_id` and `#N` refs; never reuse old `table_id`s after navigation.
- **Element not listed in snapshot**: Only elements near the current viewport are indexed (capped by `max_elements`). Scroll down with `browser_batch` (`scroll` step) to inspect content further down the page, or check if the control is inside a closed dropdown/modal that must be opened first.
- **New page opened in another tab**: Links with `target="_blank"` open as a new sub-tab in the same conversation. Call `browser_tabs` (`action: "list"`) to see the newly opened `tab_id`, then target it directly.
- **Site failed to load / blank page**: Check `url` and `lastError` from `browser_tabs(list)` or retry `browser_navigate` after confirming a local dev server is running (e.g. via `background_task`).
