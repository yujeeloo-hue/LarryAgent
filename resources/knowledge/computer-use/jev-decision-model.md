---
title: Computer Use decision model (Jev)
category: computer-use
summary: "What the optional System One decision model changes in Computer Use (verification, fuzzy OCR, locate, pursue, described waits) and how it behaves when unset."
keywords: [jev, decision model, system one, jevProvider, pursue, locate, verification, expect, 决策模型, auto approve, 自动审批, safe mode]
related_tools: [computer_screen, computer_mouse, computer_handoff]
version: 2
updated_at: 2026-11-30
---

## What it is

- An optional, app-global System One decision model (e.g. TypeSafe Jev, Liquid d1, Cloudflare Clef) configured in Setting → Models → Decision model (`jevProvider`: `{ id: "jev", name, baseUrl, modelId }`, key stored as `jev`). Default suggestion: base URL `https://openrouter.ai/api`, model `typesafe/jev-1.14`.
- It speeds up OCR-based Computer Use: picks click targets, checks results and drives short click sequences locally without a full model round per step.
- When it is not configured, Computer Use keeps its non-Jev paths; nothing breaks.

## Effects by tool

| Feature | With decision model | Without |
| --- | --- | --- |
| `computer_mouse click` `expect` | `result.verification` yes / no / unclear plus dialog and error flags — often lets you skip a screenshot | Verification skipped |
| `computer_screen find_text` | OCR misspellings also match | Literal substring match |
| `computer_screen wait_for` | `text` may be a description ("search results are listed") | Literal text only |
| `computer_screen locate` | Returns one center for the described target | Returns OCR lines for you to choose |
| `computer_screen pursue` | Available | Not available |
| `computer_handoff wait_for until=screen_shows` | Description allowed | Literal text only |

## Using pursue well

- Give a short goal reachable with clicks and scrolls only, e.g. "open Settings, then Account".
- It stops before typing, before steps with material effects the goal does not clearly authorize, and whenever unsure; read the returned steps and screen text and continue yourself.
- `max_steps` default 6.

## Safe Mode auto-approval (approval gate)

- Setting → Shell Safe Mode card (security) → "Let the decision model approve for me" (`autoDecideApprovals`, plus `autoDecideStrictness`: `cautious` / `standard` / `aggressive`) stored in workspace settings; it lives in the safety card but works **independently** of the Shell Safe Mode switch.
- It only takes effect when the composer is in Safe Mode (`!fullPermissionsEnabled`), the toggle is on, and a `jevProvider` is configured; sub-agent roles other than `commander` always keep their parent's `access.confirm`.
- The single interception point is the host confirmation closure (`sessionRuntime` wraps `gate.requestConfirmation`), so every confirmation that would show an approval card — level-2 `ask_level`, `shell_risk`, hook asks — can be settled automatically. `src/main/autoApprovalGate.ts` decides, `src/tools/decisionModel/assessApproval.ts` asks Jev.
- Jev is asked two `noul` questions (`safe`, `authorized`); the strictness tier maps to thresholds. Approve = auto-allow, clearly unsafe = auto-deny with a reason, and unsure / error / timeout always falls back to asking the user.
- `fatal` risk is never auto-approved at any tier; `fatalPolicy` hard-blocks still happen before any confirmation.
- Every automatic decision broadcasts `agent:autoApproval` and renders one transient line in the conversation (`Approved` / `Denied` + tool + reason). Nothing is persisted, so a reload clears it.

## Limits

- `expect` cannot check keyboard focus or which window is in front (`not_checkable`).
- Verification is based on visible text; confirm critical outcomes yourself.
