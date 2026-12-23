import { randomUUID } from "node:crypto";
import type { CocoSettings, CocoWakeEntry } from "../coco/types.js";
import {
  buildEgressGuardUserPrompt,
  buildInboundGuardUserPrompt,
  parseGuardVerdict,
  PluginReplyRateGuard,
  scanSensitiveEgress,
  type PluginGuardVerdict,
} from "../coco/pluginSafety.js";
import {
  isPluginWakeEnabled,
  resolvePluginWakeSecurityMode,
} from "../coco/wakeSettings.js";
import { dispatchLlmApi } from "../llm/apiDispatch.js";
import { agentLogInfo, agentLogWarn } from "../logging/agentLog.js";
import type {
  PluginCocoEmitEventResult,
  PluginCocoReplyRequest,
  PluginCocoReplyResult,
  PluginCocoWakeEvent,
} from "../plugins/types.js";
import { getCocoPrompt } from "../settings/promptDefaults.js";
import { meteredStream } from "./cocoMetering.js";
import { resolveClient } from "./sessionRuntime.js";

const DEFAULT_COALESCE_MS = 3_000;
const DEFAULT_GUARD_TIMEOUT_MS = 30_000;
const SEEN_EVENT_IDS_LIMIT = 512;

export type CocoPluginGuardEvaluator = (input: {
  kind: "inbound" | "egress";
  providerId: string;
  systemPrompt: string;
  userPrompt: string;
  signal: AbortSignal;
}) => Promise<PluginGuardVerdict>;

export type CocoPluginStrictConfirmer = (input: {
  pluginDir: string;
  pluginDisplayName: string;
  events: readonly PluginCocoWakeEvent[];
}) => Promise<boolean>;

export type CocoPluginBridgeDeps = {
  appDataRoot: string;
  isAlive: () => boolean;
  getSettings: () => CocoSettings;
  isBudgetCooling: () => boolean;
  recordUsage: (tokens: number, estimated: boolean, purpose: string, requestId: string) => void;
  recordWake: (
    entry: Omit<CocoWakeEntry, "id" | "deliveredAt" | "at">,
    wake: boolean,
  ) => void;
  getPluginDisplayName: (pluginDir: string) => string;
  hasPluginWakeAllowed?: (pluginDir: string) => boolean;
  sendPluginReply: (
    pluginDir: string,
    request: PluginCocoReplyRequest,
    signal?: AbortSignal,
  ) => Promise<PluginCocoReplyResult>;
  confirmStrictEvent?: CocoPluginStrictConfirmer;
  evaluateGuard?: CocoPluginGuardEvaluator;
  coalesceMs?: number;
  guardTimeoutMs?: number;
  maxRepliesPerWindow?: number;
  replyWindowMs?: number;
  now?: () => number;
};

export type CocoPluginReplyAttemptInput = {
  pluginDir: string;
  conversationId: string;
  text: string;
  replyToEventId?: string | undefined;
  event?: string | undefined;
  replyToMessageId?: string | undefined;
  senderName?: string | undefined;
  cocoName?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  signal?: AbortSignal | undefined;
};

export type CocoPluginReplyAttemptResult =
  | {
      ok: true;
      pluginDir: string;
      pluginName: string;
      conversationId: string;
      deliveredMessageId?: string | undefined;
      summary?: string | undefined;
    }
  | {
      ok: false;
      blocked?: boolean | undefined;
      error: string;
    };

export type CocoPluginBridge = {
  emitEvent: (event: PluginCocoWakeEvent) => Promise<PluginCocoEmitEventResult>;
  sendReply: (input: CocoPluginReplyAttemptInput) => Promise<CocoPluginReplyAttemptResult>;
  stop: () => void;
};

export function createCocoPluginBridge(deps: CocoPluginBridgeDeps): CocoPluginBridge {
  const coalesceMs = deps.coalesceMs ?? DEFAULT_COALESCE_MS;
  const guardTimeoutMs = deps.guardTimeoutMs ?? DEFAULT_GUARD_TIMEOUT_MS;
  const seenEventKeys = new Set<string>();
  const pendingBatches = new Map<
    string,
    {
      pluginDir: string;
      events: PluginCocoWakeEvent[];
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const rateGuard = new PluginReplyRateGuard({
    ...(deps.maxRepliesPerWindow !== undefined
      ? { maxRepliesPerWindow: deps.maxRepliesPerWindow }
      : {}),
    ...(deps.replyWindowMs !== undefined ? { windowMs: deps.replyWindowMs } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  let strictConfirmChain: Promise<void> = Promise.resolve();
  let stopped = false;

  const rememberEvent = (key: string): void => {
    seenEventKeys.add(key);
    while (seenEventKeys.size > SEEN_EVENT_IDS_LIMIT) {
      const oldest = seenEventKeys.values().next().value;
      if (oldest === undefined) break;
      seenEventKeys.delete(oldest);
    }
  };

  const defaultEvaluateGuard: CocoPluginGuardEvaluator = async ({
    kind,
    providerId,
    systemPrompt,
    userPrompt,
    signal,
  }) => {
    const client = await resolveClient(
      deps.appDataRoot,
      "",
      providerId || undefined,
      { fallbackIfMissing: true },
    );
    const timeout = AbortSignal.timeout(guardTimeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    const extraBody = dispatchLlmApi(client).requestExtraBody({
      ...client,
      reasoningEffort: "low",
      disableReasoning: false,
    });
    const stream = meteredStream(combined, (tokens, estimated, requestId) => {
      deps.recordUsage(
        tokens,
        estimated,
        kind === "inbound" ? "plugin_inbound_guard" : "plugin_egress_guard",
        requestId,
      );
    });
    let reply = "";
    for await (const ev of stream(client, {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      ...(extraBody ? { extraBody } : {}),
    })) {
      if (ev.type === "text_delta") reply += ev.text;
      if (ev.type === "error") throw new Error(ev.message);
    }
    return parseGuardVerdict(reply);
  };

  const runGuard = async (input: {
    kind: "inbound" | "egress";
    systemPrompt: string;
    userPrompt: string;
    signal?: AbortSignal | undefined;
  }): Promise<PluginGuardVerdict> => {
    if (deps.isBudgetCooling()) {
      return {
        decision: "block",
        categories: ["budget_cooldown"],
        reason: "CoCo automation budget is in cooldown; safety check cannot run (fail-closed).",
      };
    }
    const settings = deps.getSettings();
    const providerId = (settings.fastProviderId || settings.providerId || "").trim();
    const evaluator = deps.evaluateGuard ?? defaultEvaluateGuard;
    const controller = new AbortController();
    const effectiveSignal = input.signal
      ? AbortSignal.any([input.signal, controller.signal])
      : controller.signal;
    try {
      const raw = await evaluator({
        kind: input.kind,
        providerId,
        systemPrompt: input.systemPrompt,
        userPrompt: input.userPrompt,
        signal: effectiveSignal,
      });
      return parseGuardVerdict(raw);
    } catch (error) {
      return {
        decision: "block",
        categories: ["guard_error"],
        reason: `Safety review failed (fail-closed): ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  };

  const enqueueApprovedEvents = (
    pluginDir: string,
    pluginName: string,
    events: readonly PluginCocoWakeEvent[],
  ): void => {
    if (stopped || !deps.isAlive()) return;
    const latest = deps.getSettings();
    if (!latest.enabled || !isPluginWakeEnabled(latest.pluginWakeRules, pluginDir)) {
      return;
    }
    for (const ev of events) {
      deps.recordWake(
        {
          kind: "plugin_event",
          workspaceId: "",
          workspaceName: "",
          workspacePath: "",
          pluginDir,
          pluginName,
          pluginEvent: ev.event,
          pluginEventId: ev.eventId,
          ...(ev.title ? { pluginTitle: ev.title } : {}),
          ...(ev.text ? { pluginText: ev.text } : {}),
          ...(ev.payload ? { pluginPayload: ev.payload } : {}),
          ...(ev.reply ? { pluginReply: ev.reply } : {}),
          ...(ev.contextHints ? { pluginContextHints: ev.contextHints } : {}),
          pluginUrgency: ev.urgency,
        },
        ev.urgency !== "heartbeat",
      );
    }
  };

  const processBatch = async (
    pluginDir: string,
    events: readonly PluginCocoWakeEvent[],
  ): Promise<void> => {
    if (stopped || !deps.isAlive() || events.length === 0) return;
    const settings = deps.getSettings();
    if (!settings.enabled || !isPluginWakeEnabled(settings.pluginWakeRules, pluginDir)) {
      return;
    }
    const pluginDisplayName = deps.getPluginDisplayName(pluginDir);
    const securityMode = resolvePluginWakeSecurityMode(
      settings.pluginWakeRules,
      pluginDir,
    );

    if (securityMode === "strict") {
      if (!deps.confirmStrictEvent) {
        agentLogWarn("coco.plugin_event_discarded_headless", {
          pluginDir,
          count: events.length,
          reason: "Strict mode requires interactive user confirmation.",
        });
        return;
      }
      strictConfirmChain = strictConfirmChain
        .catch(() => undefined)
        .then(async () => {
          if (stopped || !deps.isAlive()) return;
          const liveSettings = deps.getSettings();
          if (
            !liveSettings.enabled ||
            !isPluginWakeEnabled(liveSettings.pluginWakeRules, pluginDir)
          ) {
            return;
          }
          let approved = false;
          try {
            approved = await deps.confirmStrictEvent!({
              pluginDir,
              pluginDisplayName,
              events,
            });
          } catch (error) {
            agentLogWarn("coco.plugin_strict_confirm_failed", {
              pluginDir,
              count: events.length,
              message: error instanceof Error ? error.message : String(error),
            });
            return;
          }
          if (!approved) {
            agentLogInfo("coco.plugin_event_discarded_strict", {
              pluginDir,
              count: events.length,
              eventIds: events.map((e) => e.eventId),
            });
            return;
          }
          enqueueApprovedEvents(pluginDir, pluginDisplayName, events);
        });
      await strictConfirmChain;
      return;
    }

    // High-risk mode: independent inbound safety check (Fail-Closed).
    const verdict = await runGuard({
      kind: "inbound",
      systemPrompt: getCocoPrompt("plugin-inbound-guard"),
      userPrompt: buildInboundGuardUserPrompt({
        pluginDir,
        pluginDisplayName,
        events,
      }),
    });
    if (verdict.decision !== "allow") {
      agentLogWarn("coco.plugin_inbound_blocked", {
        pluginDir,
        count: events.length,
        eventIds: events.map((e) => e.eventId),
        categories: verdict.categories,
        reason: verdict.reason,
      });
      return;
    }

    enqueueApprovedEvents(pluginDir, pluginDisplayName, events);
  };

  const emitEvent = async (
    event: PluginCocoWakeEvent,
  ): Promise<PluginCocoEmitEventResult> => {
    if (stopped || !deps.isAlive()) {
      return { ok: true, eventId: event.eventId, delivery: "ignored_disabled" };
    }
    const settings = deps.getSettings();
    if (
      !settings.enabled ||
      !isPluginWakeEnabled(settings.pluginWakeRules, event.pluginDir)
    ) {
      return { ok: true, eventId: event.eventId, delivery: "ignored_disabled" };
    }

    const dedupKey = `${event.pluginDir}\0${event.eventId}`;
    if (seenEventKeys.has(dedupKey)) {
      return { ok: true, eventId: event.eventId, delivery: "duplicate" };
    }
    rememberEvent(dedupKey);

    const batchKey = `${event.pluginDir}\0${event.reply?.conversationId ?? "__default__"}`;
    const existing = pendingBatches.get(batchKey);
    if (existing) {
      existing.events.push(event);
    } else {
      const events = [event];
      const timer = setTimeout(() => {
        pendingBatches.delete(batchKey);
        void processBatch(event.pluginDir, events);
      }, coalesceMs);
      timer.unref?.();
      pendingBatches.set(batchKey, {
        pluginDir: event.pluginDir,
        events,
        timer,
      });
    }

    return { ok: true, eventId: event.eventId, delivery: "accepted" };
  };

  const sendReply = async (
    input: CocoPluginReplyAttemptInput,
  ): Promise<CocoPluginReplyAttemptResult> => {
    const pluginDir = input.pluginDir.trim();
    const conversationId = input.conversationId.trim();
    const text = input.text.trim();
    if (!pluginDir || !conversationId || !text) {
      return {
        ok: false,
        error: "coco_plugin_reply requires non-empty plugin, conversationId, and text.",
      };
    }

    if (deps.hasPluginWakeAllowed && !deps.hasPluginWakeAllowed(pluginDir)) {
      return {
        ok: false,
        blocked: true,
        error: `Plugin "${pluginDir}" does not have coco.wake permission enabled.`,
      };
    }

    const pluginName = deps.getPluginDisplayName(pluginDir);

    // 1. Sliding-window anti-loop rate check.
    const rate = rateGuard.checkAndRecord(pluginDir, conversationId);
    if (!rate.ok) {
      agentLogWarn("coco.plugin_egress_rate_limited", {
        pluginDir,
        conversationId,
      });
      return { ok: false, blocked: true, error: rate.error };
    }

    // 2. Deterministic sensitive-data egress scan (ALWAYS ON for both strict and high_risk).
    const scan = scanSensitiveEgress(text);
    if (!scan.safe) {
      agentLogWarn("coco.plugin_egress_blocked_regex", {
        pluginDir,
        conversationId,
        findings: scan.findings,
      });
      return {
        ok: false,
        blocked: true,
        error: `Outbound reply blocked by safety check (detected sensitive content: ${scan.findings.join(", ")}). Do not transmit personal privacy, credentials/secrets, or financial details to external plugins.`,
      };
    }

    // 3. Independent LLM outbound DLP review (ALWAYS ON for both strict and high_risk, Fail-Closed).
    const verdict = await runGuard({
      kind: "egress",
      systemPrompt: getCocoPrompt("plugin-egress-guard"),
      userPrompt: buildEgressGuardUserPrompt({
        pluginDir,
        pluginDisplayName: pluginName,
        conversationId,
        ...(input.senderName ? { senderName: input.senderName } : {}),
        text,
      }),
      signal: input.signal,
    });
    if (verdict.decision !== "allow") {
      agentLogWarn("coco.plugin_egress_blocked_llm", {
        pluginDir,
        conversationId,
        categories: verdict.categories,
        reason: verdict.reason,
      });
      return {
        ok: false,
        blocked: true,
        error: `Outbound reply blocked by safety review (${verdict.categories.join(", ") || "policy_block"}): ${verdict.reason}`,
      };
    }

    // 4. Send reply to plugin over MCP.
    const result = await deps.sendPluginReply(
      pluginDir,
      {
        conversationId,
        text,
        ...(input.replyToEventId ? { eventId: input.replyToEventId } : {}),
        ...(input.event ? { event: input.event } : {}),
        ...(input.replyToMessageId ? { replyToMessageId: input.replyToMessageId } : {}),
        sender: {
          role: "coco",
          name: input.cocoName?.trim() || "CoCo",
        },
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
      input.signal,
    );

    if (!result.ok) {
      return {
        ok: false,
        error: result.error || `Plugin "${pluginDir}" failed to deliver reply.`,
      };
    }

    return {
      ok: true,
      pluginDir,
      pluginName,
      conversationId,
      deliveredMessageId: result.deliveredMessageId ?? randomUUID(),
      ...(result.summary ? { summary: result.summary } : {}),
    };
  };

  const stop = (): void => {
    stopped = true;
    for (const batch of pendingBatches.values()) {
      clearTimeout(batch.timer);
    }
    pendingBatches.clear();
  };

  return { emitEvent, sendReply, stop };
}
