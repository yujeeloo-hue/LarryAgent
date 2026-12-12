import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AssertSkipGuard,
  MAX_BURST_ASSERT_SKIPS,
  MAX_CONSECUTIVE_SAME_ASSERT_SKIPS,
  SAME_ASSERT_WINDOW_MS,
  assertStopSignature,
  benignDebuggeeStop,
  matchAssertStopEvent,
  matchAssertStopFrames,
  shouldInspectFramesForAssert,
} from "./stopFilter.js";

describe("benignDebuggeeStop", () => {
  it("resumes the thread-naming exception Unreal raises under a debugger", () => {
    assert.deepEqual(
      benignDebuggeeStop({
        reason: "exception",
        description: "Exception 0x406d1388 encountered at address 0x7ffb12345678",
        threadId: 3,
      }),
      { code: "0x406d1388", label: "thread name" },
    );
    assert.equal(
      benignDebuggeeStop({ reason: "exception", text: "EXCEPTION 0x4001000A" })?.label,
      "debug output",
    );
  });

  it("surfaces steps, pauses and breakpoints", () => {
    for (const reason of ["step", "pause", "breakpoint", "entry", "goto"]) {
      assert.equal(
        benignDebuggeeStop({ reason, description: "0x406d1388" }),
        null,
        reason,
      );
    }
  });

  it("surfaces unknown exceptions", () => {
    assert.equal(
      benignDebuggeeStop({
        reason: "exception",
        description: "Exception 0xc0000005 encountered at address 0x0",
      }),
      null,
    );
    assert.equal(benignDebuggeeStop({ reason: "exception" }), null);
  });
});

describe("matchAssertStopEvent", () => {
  it("matches unowned debug break traps and assertion stop reasons/text", () => {
    assert.equal(
      matchAssertStopEvent(
        { reason: "exception", description: "Exception 0x80000003 encountered at address 0x7ff70001" },
        { isOwnBreakpoint: false },
      )?.code,
      "0x80000003",
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "signal", description: "signal SIGTRAP" },
        { isOwnBreakpoint: false },
      )?.code,
      "sigtrap",
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "breakpoint", threadId: 1 },
        { isOwnBreakpoint: false },
      )?.code,
      "unowned_breakpoint",
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "breakpoint", hitBreakpointIds: [99] },
        { isOwnBreakpoint: false },
      )?.code,
      "unowned_breakpoint",
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "assert", description: "console.assert failed" },
        { isOwnBreakpoint: false },
      )?.code,
      "assert",
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "exception", description: "AssertionError [ERR_ASSERTION]: expected true" },
        { isOwnBreakpoint: false },
      )?.code,
      "assert_text",
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "exception", text: "Debug.Assert failed: ptr != null" },
        { isOwnBreakpoint: false },
      )?.code,
      "assert_text",
    );
  });

  it("never skips own breakpoints, numbered breakpoint text without ids, steps, pauses, or hardware crashes", () => {
    assert.equal(
      matchAssertStopEvent(
        { reason: "breakpoint", hitBreakpointIds: [1], description: "Exception 0x80000003" },
        { isOwnBreakpoint: true },
      ),
      null,
    );
    assert.equal(
      matchAssertStopEvent(
        { reason: "breakpoint", description: "breakpoint 1.1" },
        { isOwnBreakpoint: false },
      ),
      null,
    );
    for (const reason of ["step", "pause", "entry", "attach", "goto", "data breakpoint"]) {
      assert.equal(
        matchAssertStopEvent({ reason, description: "Assertion failed" }, { isOwnBreakpoint: false }),
        null,
        reason,
      );
    }
    for (const crash of [
      "Exception 0xc0000005 encountered at address 0x0",
      "Exception 0xc00000fd stack overflow",
      "signal SIGSEGV",
      "EXC_BAD_ACCESS",
    ]) {
      assert.equal(
        matchAssertStopEvent({ reason: "exception", description: crash }, { isOwnBreakpoint: false }),
        null,
        crash,
      );
      assert.equal(
        shouldInspectFramesForAssert({ reason: "exception", description: crash }, { isOwnBreakpoint: false }),
        false,
        crash,
      );
    }
  });
});

describe("matchAssertStopFrames", () => {
  it("recognizes Unreal, CRT, debug break, and .NET assertion frames", () => {
    assert.equal(
      matchAssertStopFrames([
        { id: 1, name: "FDebug::OptionallyLogFormattedEnsureMessageReturningFalse", line: 512, column: 1, source: { path: "E:/UE/AssertionMacros.cpp" } },
      ])?.code,
      "ue_assert",
    );
    assert.equal(
      matchAssertStopFrames([
        { id: 1, name: "FDebug::CheckVerifyFailedImpl2", line: 700, column: 1 },
      ])?.code,
      "ue_assert",
    );
    assert.equal(
      matchAssertStopFrames([
        { id: 1, name: "ucrtbased.dll!_wassert", line: 444, column: 1 },
      ])?.code,
      "crt_assert",
    );
    assert.equal(
      matchAssertStopFrames([
        { id: 1, name: "KERNELBASE!DebugBreak", line: 0, column: 0 },
      ])?.code,
      "debug_break",
    );
    assert.equal(
      matchAssertStopFrames([
        { id: 1, name: "System.Diagnostics.Debug.Assert", line: 88, column: 1 },
      ])?.code,
      "dotnet_assert",
    );
  });

  it("ignores ordinary user frames and frames deeper than the inspected prefix", () => {
    assert.equal(
      matchAssertStopFrames([
        { id: 1, name: "assertUserLoggedIn", line: 12, column: 1, source: { path: "E:/app/AssertTests.ts" } },
      ]),
      null,
    );
    const deep = Array.from({ length: 8 }, (_, index) => ({
      id: index + 1,
      name: `Frame${index}`,
      line: index + 1,
      column: 1,
    }));
    deep.push({ id: 9, name: "FDebug::EnsureFailed", line: 10, column: 1 });
    assert.equal(matchAssertStopFrames(deep), null);
  });
});

describe("AssertSkipGuard", () => {
  it("trips on rapid repeated hits at the same signature and resets cleanly", () => {
    const guard = new AssertSkipGuard();
    const sig = assertStopSignature(
      { reason: "exception", threadId: 1 },
      { code: "0x80000003", label: "debug break trap" },
    );
    for (let i = 0; i < MAX_CONSECUTIVE_SAME_ASSERT_SKIPS; i += 1) {
      assert.deepEqual(guard.record(sig, 1_000 + i), { allow: true });
    }
    const tripped = guard.record(sig, 1_050);
    assert.equal(tripped.allow, false);

    assert.equal(guard.record(sig, 1_050 + SAME_ASSERT_WINDOW_MS).allow, true);
    guard.reset();
    assert.equal(guard.record(sig, 1_060).allow, true);
  });

  it("trips on excessive distinct skips within the burst window", () => {
    const guard = new AssertSkipGuard();
    for (let i = 0; i < MAX_BURST_ASSERT_SKIPS; i += 1) {
      assert.equal(guard.record(`sig-${i}`, 2_000 + i).allow, true);
    }
    assert.equal(guard.record("sig-overflow", 2_500).allow, false);
  });
});
