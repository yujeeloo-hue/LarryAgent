---
title: CoCo commander tools reference
category: coco
summary: "Schemas, ID handoff, steering vs queuing, schedule actions, wake limits, and pitfalls for coco_work, coco_context, coco_teammate, coco_memory, coco_workspace, coco_balance, and network_send_message."
keywords: [coco, coco_work, coco_context, coco_teammate, coco_memory, coco_workspace, coco_balance, network_send_message, commander, steer, schedule, delegate, 团队, 派单, 调度]
related_tools: [coco_work, coco_context, coco_teammate, coco_memory, coco_workspace, coco_balance, network_send_message, read_project_memory, update_project_memory]
guide_for: [coco_work, coco_context, coco_teammate, coco_memory, coco_workspace, coco_balance, network_send_message]
version: 1
updated_at: 2026-12-04
---

## coco_work: submit, plan, and Reply-Before-Dispatch

- **Reply-Before-Dispatch (Team Chat only):** When calling `coco_work` with `action: "submit"` or `action: "plan"` in an interactive Team Chat turn, include a short plain-text reply to the user in the same assistant turn. A tool-only dispatch without written text is refused (`REPLY_BEFORE_DISPATCH`). Automatic wakes do not have this restriction.
- **Returned UUIDs:** `submit` returns `works: [{ id, title, status, workspaceId }]` alongside `saved` and `message`. Always use the returned work `id` (UUID) for any follow-up `coco_context` or `coco_work` `changes` call — never pass `plan.work[].key`.
- **Creating work (`plan.work[]`):**
  - Required fields per item: `key`, `title`, `objective`, `workspaceId` (project UUID from listed projects, or `"coco-home"` for app-global tasks), `steps` (`string[]`), and `acceptance` (`[{ id, description, kind: "review" }]`, at least 1 item).
  - Always set `assigneeMemberId` (exact teammate `id` from `[TEAMMATES]`, or `"coco"`) and `assigneeReason`.
  - `plan.reply` is optional; write your user-facing reply as normal message text.
  - Omit `plan.work` (or pass `[]`) when only submitting `changes`, `scheduleSuggestions`, or `activateScheduleIds`.
- **Large or ambiguous goals:** Use `action: "plan"` with `objective` (and optional `workspaceId`, `planOnly`) to hand decomposition to background planning instead of expanding a huge plan in Chat. Use `cancel_planning` with `requestId` only when the user asks.

## Steering active work vs queuing

- When supplementing context, sharing newly arrived info, or adjusting requirements for a **running** teammate or active session, always steer immediately instead of queuing a follow-up task:
  - Existing tracked work: `coco_work` `submit` with `plan.changes: [{ workId: "<UUID>", action: "steer", message: "..." }]` (or `action: "revise"` when updating `objective` / `steps` / `acceptance`).
  - Active session directly: set `executionSessionId` + `sessionStrategy: "steer"` on the work item.
- Use `sessionStrategy: "continue"` only for an **idle** session. Never silently resume a user-paused or user-cancelled session.
- `changes` `action: "resume"` with `answer` replies to a teammate `ask_user` decision prompt; it cannot answer a pending tool approval (only the human user can decide escalated tool approvals).

## Scheduled tasks

- **Create:** Include `scheduleSuggestions[]` in `coco_work` `submit` (`name`, `objective`, `mode`: `"fixed" | "inspection"`, `scope`: `{ all, workspaceIds, excludedWorkspaceIds? }`, `enabled`, `cadence`, optional `fullPermissions`, `providerId`, `acceptance`).
- **Cadence shapes:**
  - `{ "kind": "minute", "n": 30 }`
  - `{ "kind": "hour", "minute": 0 }`
  - `{ "kind": "day", "time": "09:00" }`
  - `{ "kind": "week", "weekdays": [5], "time": "16:00" }` (`0` = Sun .. `6` = Sat)
  - `{ "kind": "month", "day": 1, "time": "09:00" }`
  - `{ "kind": "year", "month": 1, "day": 1, "time": "09:00" }`
- **Modify existing schedules:** Use `action: "update_schedule" | "pause_schedule" | "resume_schedule" | "delete_schedule"` with the schedule's **UUID** in top-level `scheduleId` (never inside `schedule`, never the schedule name). `update_schedule` takes only the fields to change in `schedule`.
- User-paused schedules are resumed only on explicit request; user-created schedules are deleted only on request or confirmation.

## Automatic wake restrictions

- Automatic wakes offer `coco_work` `action: "submit"` only.
- `plan.changes` and `plan.activateScheduleIds` are not accepted during a wake. To rerun or correct an existing task, submit a new work item whose `objective` references the prior work UUID and explains what must change.
- New work items submitted in a wake start immediately; new scheduled tasks are saved as drafts waiting for the user. Never attempt to approve or deny an escalated tool confirmation from a wake.

## coco_context

- Omit all arguments for a compact overview of projects, teammates (including `busy` state), active sessions, works, and schedules.
- Pass `workspaceId` (project UUID; exact workspace folder path or unique project name also resolves) plus:
  - `workId` — full work record (must be the work **UUID** from overview or `coco_work` `submit`'s `works[]`, not the plan `key`).
  - `sessionId` — newest turns of that session (clipped).
  - `path` / `query` — scoped file read, directory listing, or search inside that workspace.

## coco_teammate

- Actions: `list` | `get` | `create` | `update`.
- Field limits:
  - `name`: 1–64 chars, unique, cannot be `"CoCo"`.
  - `duty`: 1–1200 chars describing responsibilities and assignment scope.
  - `memory` (`MEMORY.md`): ≤ 6000 chars.
  - `agentPrompt` (`AGENT.md`): ≤ 32000 chars.
- Always call `action: "get"` with `id` before updating `memory` or `agentPrompt` so existing instructions are not overwritten.
- `update` is partial: pass only fields to change (`providerId: null` or `""` resets to CoCo's default model; `presetAvatarId: null` clears avatar; `memory: ""` clears memory; `agentPrompt: ""` resets to default instructions).
- A teammate currently executing a task (`busy: true`) cannot be modified until the task finishes.

## coco_memory, coco_workspace, coco_balance, and network_send_message

- **`coco_memory`**: `action: "read" | "update" | "search_archive"`. Sections: `projects`, `focus`, `open_items`, `work_log`. Write one `- ` bullet per line (`mode: "merge"` appends; `"replace"` rewrites the section). Open items use `- [open|decide|handoff|done] id: text` — reusing an `id` replaces and archives the previous line. Use `read_project_memory` / `update_project_memory` with `workspace_id` for project-specific `PROJECT.md` files.
- **`coco_workspace`**: `list` or `create` (`name` + absolute `path`). Missing folders are created; existing empty folders or git repositories register as-is; existing non-empty non-git folders are refused. Idempotent on already-registered paths (`existing: true`).
- **`coco_balance`**: Read-only token budget (hour / day used vs limit, cooldown), provider balances, and subscription usage bars. Cached 60 s (`refresh: true` forces refresh). `balance: null` means unknown (no balance API, no key, or query failed) — not zero.
- **`network_send_message`** (and `@DeviceName(shortId)`): Pass `peer` as the short device id (e.g. `"K7M2Q"`) or exact device name from `networkDevices` (never a long device id), `kind: "chat" | "task"`, and `text`. Delivery is asynchronous — do not wait for a reply in the same turn, and avoid sending empty acknowledgements back to replies.

## Common pitfalls

- Calling `coco_work` `submit` / `plan` in Chat without a plain-text reply in the same turn → rejected (`REPLY_BEFORE_DISPATCH`).
- Passing `plan.work[].key` to `coco_context` `workId` or `coco_work` `changes[].workId` → not found; always use the UUID returned in `submit`'s `works[]` or `coco_context` overview.
- Passing `changes` or `activateScheduleIds` during an automatic wake → rejected; submit a new work item instead.
- Passing a schedule name instead of top-level `scheduleId` UUID to `*_schedule` actions → invalid / not found.
- Editing a project's files or running Shell in a project that has an active session → busy-guard refusal; steer that session instead.
- Modifying a teammate with `coco_teammate` `update` while `busy: true` → refused until their active turn finishes.
