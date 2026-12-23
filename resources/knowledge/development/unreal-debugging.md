---
title: Debugging Unreal projects (debug_* tools)
category: development
summary: "Starting, attaching, setting breakpoints, stepping, inspecting locals, callbacks, and auto-skipping asserts when debugging Unreal (plus .NET/Electron/Web) projects in Dev Mode."
keywords: [unreal, debug, debug_run, debug_breakpoints, debug_step, debug_inspect, debug_skip_asserts, lldb-dap, assert, ensure, check, live coding, breakpoint, callback, pdb, 调试, 虚幻, 断言, 跳过断言, 断点]
related_tools: [debug_run, debug_breakpoints, debug_step, debug_inspect, debug_skip_asserts, dev_tasks, run_dev_task, unreal_editor_find_references, unreal_editor_open]
guide_for: [debug_run, debug_breakpoints, debug_step, debug_inspect, debug_skip_asserts]
version: 1
updated_at: 2026-12-11
---

## Overview

- All five debug tools (`debug_run`, `debug_breakpoints`, `debug_step`, `debug_inspect`, `debug_skip_asserts`) are desktop-only (unavailable in headless builds), permission level 1, and disabled in the Plan-mode analyser.
- They drive the same `DebugSessionManager` as the Dev Mode Debug panel and stay live-synced with its toolbar, breakpoints, call stack, and console.
- Project recipe is auto-detected from the workspace: Unreal (`.uproject` — native `lldb-dap`, or `coreclr` when a build defines `managedAdapter`), Electron, or Node web app.
- For Blueprint reference lookups against a running Unreal Editor, use read_knowledge("unreal-editor/editor-tools").

## Unreal launch and symbols

- For Editor targets, `debug_run action=start` attaches to an already-running matching Unreal Editor once its main window is ready, or launches it with `-skipcompile -WaitForAttachNoBreak` and attaches immediately.
- When `devMode.precompile` is enabled (default `true`) and the build does not skip compilation, stale sources trigger a build before attaching unless `auto_build: false` is passed.
- On Windows, Larry Agent ships a custom `lldb-dap` (`23.1.1-larry.5`) with `pdbModuleAllowlist` (loads game editor DLL symbols upfront, skips engine PDBs until requested) and disables LLDB's GDB JIT loader so GPU shader JIT compilation does not stall execution.
- Benign Windows debug exceptions — `0x406d1388` (thread name) and `0x40010006` / `0x4001000a` (debug output) — are always resumed automatically.
- Setting → Dev Mode → **Build** holds three persisted debug/build toggles: `Precompile` (default on), `Live Coding` (default off; shows the patch button in the Debug toolbar for matching running Unreal Editors), and `Skip asserts` (default off).

## debug_run

```json
{"action": "start", "build_id": "MyGameEditor-Win64-DebugGame", "auto_build": true, "callback": true, "wait_ms": 120000}
```

- `action`: `start` (default) | `stop` | `status`.
- `start` automatically stops any previous in-flight start, active debug session (even in another workspace), or active Unreal `run` task for the target workspace before launching, then plants enabled workspace breakpoints.
- `wait_ms`: default `120000`, max `600000`. Timing out only ends the wait; the build or attach keeps running. Follow up with `action=status`.
- `callback` (`start` only): `true` resumes the calling session when the build finishes, when the app is up, or if the start fails; `false` releases the binding. The binding clears when the session ends.
- `action=status` returns session status, targets/threads, stack and locals (when paused), console tail, start-callback state, and `skip_asserts: on|off (skipped N)`.
- Cross-workspace targeting: pass `workspace_id` (CoCo only) or `workspace_path` (outside the current workspace requires full permissions); omit both for the session workspace.

## debug_breakpoints

```json
{"action": "add", "path": "Source/MyGame/WeaponComponent.cpp", "line": 214, "condition": "Ammo <= 0", "callback": true}
```

- `action`: `list` (default) | `add` | `remove` | `enable` | `disable` | `set_condition` | `clear`.
- `line` is 1-based and must exist in the file; `path` may be absolute or workspace-relative.
- Edits persist per workspace, reflect in the editor gutter and Debug panel, and push to an active debug session for that workspace.
- `callback` (`add` only): `true` resumes the calling session on each entering-`stopped` hit at `path:line` (disarms automatically after 50 hits per binding); `false` releases it. `remove` and `clear` also clear matching bindings for the session.

## debug_step

```json
{"action": "continue", "wait_ms": 20000}
```

- `action`: `continue` | `pause` | `next` | `step_in` | `step_out` (matching `F5` / Pause / `F10` / `F11` / `Shift+F11`).
- `pause` requires `status=running`; all other actions require `status=stopped`.
- Waits up to `wait_ms` (default `20000`, max `300000`) and returns the stop reason, top frame, stack (up to 10 frames), and locals without polling. If still running when the wait expires, check later with `debug_run action=status`.
- Manually executing `continue` or any step clears the assert-skip circuit breaker counters for the session.

## debug_inspect

```json
{"action": "evaluate", "expression": "GetOwner()->GetName()", "frame_id": 1001}
```

- `action`: `stack` (default) | `threads` | `targets` | `locals` | `variables` | `evaluate` | `select_frame` | `select_thread`.
- `targets` and `threads` work while running; all other actions require `status=stopped`. Frame ids and `[ref N]` variable handles become invalid as soon as execution resumes.
- On Windows Unreal sessions with `pdbModuleAllowlist`, call `select_frame` on an engine or module frame missing source/line info to hydrate that module's PDB on demand before reading its locals.
- `variables` expands a positive `variables_reference` (`[ref N]` returned by `locals` or `evaluate`). `evaluate` expressions are capped at 1000 characters and default to the selected frame (then frame `#0`).

## debug_skip_asserts

Read or toggle Dev Mode's global automatic assert-skipping switch. The state is persisted in `devMode.skipAsserts` (default `false`) and mirrors the warning-triangle icon beside Live Coding in the Debug toolbar (plain background when off, amber background when on, inline count badge when `skippedAssertCount > 0`) as well as Setting → Dev Mode → Build → **Skip asserts**.

```json
{"enabled": true}
```

```json
{"action": "set", "enabled": true, "resume_if_paused": false}
```

```json
{}
```

- Does **not** switch into Dev Mode first — safe to query or enable before calling `debug_run action=start`.
- `action` (optional): `status` | `set` (inferred automatically from whether `enabled` is supplied).
- `enabled` (`boolean`): required for `set`; invalid with `action=status`.
- `resume_if_paused` (`boolean`, default `true`, valid only when `enabled=true`): immediately continues if the active session is currently paused on a matched assert stop (never resumes user breakpoints, manual pauses, or crashes).
- Matching rules when enabled:
  - Unowned debug-break traps (`0x80000003`, `EXC_BREAKPOINT`, `SIGTRAP`, `trace/breakpoint trap`, or `reason=breakpoint` not matching any planted breakpoint id, excluding numbered `breakpoint N.M` descriptions with no `hitBreakpointIds`).
  - CDP `reason=assert` and assertion exception text (`Assertion failed`, `AssertionError`, `Debug.Assert`, `Trace.Assert`, `DebugAssertException`, `AssertionException`, `ContractException`, `_wassert`, `__assert_fail`, `CheckVerifyFailed*`, `EnsureFailed*`, `AssertFailed*`, `VerifyFailed*`).
  - When `reason` is `exception` or `signal` and not already matched, inspects the top 8 stack frames for Unreal (`OptionallyLogFormattedEnsure*`, `EnsureFailed*`, `EnsureNotFalse*`, `CheckVerifyFailed*`, `AssertFailed*`, `VerifyFailed*`, `DispatchCheckVerify*`, `LowLevelFatalError*`), CRT (`_wassert`, `_assert`, `__assert_fail`, `__assert_rtn`, `_CrtDbgReport*`), debug break (`DebugBreak`, `DbgBreakPoint`, `__debugbreak`, `PlatformBreak`), or .NET (`System.Diagnostics.Debug/Trace/DebugProvider.Assert|Fail|WriteAssert`) helpers.
- Never skipped: planted user breakpoints, `step` / `pause` / `entry` / `attach` / `goto` / data / function / instruction breakpoint stops, and fatal hardware crashes (`0xc0000005`, `0xc00000fd`, `0xc0000094`, `0xc0000095`, `0xc000001d`, `0xc0000006`, `SIGSEGV`, `SIGBUS`, `SIGFPE`, `SIGILL`, `EXC_BAD_ACCESS`, `EXC_BAD_INSTRUCTION`, `EXC_ARITHMETIC`).
- Each skipped stop increments the active session's skipped count and logs a line in the Debug console without stealing window focus or waking breakpoint callbacks.
- Tight-loop guard: if the same stop signature repeats 12 times within 2 seconds, or total auto-skips reach 30 within 2 seconds, auto-skip yields for that stop, logs an error line to the Debug console, and leaves the target paused for inspection.
- Unreal limitation: non-fatal `ensure` / `ensureMsgf` and stray `__debugbreak()` resume normally; fatal `check` / `verify` macros release the debugger trap itself, but the engine process may still exit immediately if its fatal handler terminates the process.

## Workflows and pitfalls

- **Bypass noisy Unreal `ensure()` spikes during a run**: call `debug_skip_asserts {"enabled": true}` before `debug_run action=start` (or while already paused on an assert to enable and continue in one call), then turn it back off with `debug_skip_asserts {"enabled": false}` when investigating assertions directly.
- **Standard breakpoint capture**: `debug_breakpoints action=add` (with `callback=true` if waiting asynchronously on user reproduction) → `debug_run action=start` (with `callback=true` when a slow UBT compile is expected) → inspect via `debug_inspect` → resume via `debug_step`.
- **Dev Mode `ensure` timeout (`8000ms`)**: wait 8 seconds and retry the same call; the debug operation has not started and any existing session is unchanged.
- **Unbound breakpoint in Unreal**: if the console reports a breakpoint did not bind, verify the `.cpp` belongs to a loaded game module in the active build target (engine PDBs are excluded from `pdbModuleAllowlist` initially) and rebuild if sources changed after the last compile.
