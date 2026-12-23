import { SUBAGENT_TOOL_DENYLIST } from "../../subagents/constants.js";
import { getDefaultSkillReflectPrompt } from "../../../settings/promptDefaults.js";
import {
  NODE_END,
  NODE_SKILL_REFLECT_GATE,
  NODE_SKILL_REFLECTOR,
  NODE_EXECUTION_VALIDATOR,
  NODE_START,
} from "../constants.js";
import {
  EDG_REUSE_EVENT,
  ROUTE_TARGET_REFLECT,
  ROUTE_TARGET_REFLECT_DONE,
  ROUTE_TARGET_STEP_CLAIM,
} from "../routingConstants.js";
import {
  SKILL_REFLECT_FLAG_AUTO,
  SKILL_REFLECT_FLAG_NO_STEER,
  SKILL_REFLECT_FLAG_ENOUGH_ITERS,
  SKILL_REFLECT_FLAG_HAD_ERRORS,
  SKILL_REFLECT_FLAG_RECOVERED,
  SKILL_REFLECT_FLAG_USED_SKILL,
  SKILL_REFLECT_GATE_EXPR,
  SKILL_REFLECT_MIN_MODEL_ITERATIONS,
  SKILL_REFLECT_MIN_RECOVERIES,
  SKILL_REFLECT_MIN_SKILLS_READ,
  SKILL_REFLECT_MIN_TOOL_ERRORS,
  SKILL_REFLECT_TOOL_ALLOWLIST,
} from "../skillReflectConstants.js";
import { pinsFromNames } from "../pinRouting.js";
import {
  createFSMGraphConfig,
  type FSMGraphConfig,
  type FSMGraphNodeConfig,
  type NodeActionConfig,
} from "../graphTypes.js";
import { ASK_MODE_ALLOW_TOOL_PATTERNS, ASK_MODE_DENYLIST } from "../../policy/askMode.js";
import {
  ANALYSER_DENYLIST,
  FSM_ROUTE_TOOL_NAME,
  PLAN_DIRECT_DENYLIST,
} from "../../policy/planExecute.js";
import { SESSION_PHASE_BLACKBOARD_KEY } from "../../../session/sessionPhase.js";
import { DEMO_PRESENTED_ROUTE_EVENT } from "../../../session/demoConfirm.js";
import { presetPlanStepAction, rolePresetParams } from "./rolePresets.js";

function writeSessionPhase(phase: string | null): NodeActionConfig {
  return {
    type: "NodeActionWriteBlackboard",
    params: {
      key: SESSION_PHASE_BLACKBOARD_KEY,
      scope: "session",
      value: phase,
    },
  };
}

function phaseResumeCompareActions(phases: readonly string[]): NodeActionConfig[] {
  return phases.map((phase) => ({
    type: "NodeActionCompare",
    params: {
      source: "blackboard",
      key: SESSION_PHASE_BLACKBOARD_KEY,
      scope: "session",
      type: "string",
      operator: "==",
      value: phase,
      asKey: `resume.phase.${phase}`,
    },
  }));
}

export type SubagentGraphConfigOptions = {
  subagentRole?: "general" | "explore" | "worker";
};

type RoleKindName = string;

function routeAfterParams(
  stayPin: string,
  extra: Record<string, string> = {},
  options: { bareReplyMaxRetries?: number; bareReplyNudge?: string } = {},
): Record<string, unknown> {
  return {
    routes: [
      { event: "stay", to: stayPin },
      { event: "leave", to: ROUTE_TARGET_REFLECT },
      ...Object.entries(extra).map(([event, to]) => ({ event, to })),
    ],
    ...(options.bareReplyMaxRetries
      ? {
          bareReplyMaxRetries: options.bareReplyMaxRetries,
          ...(options.bareReplyNudge
            ? { bareReplyNudge: options.bareReplyNudge }
            : {}),
        }
      : {}),
  };
}

const V3_BARE_REPLY_MAX_RETRIES = 2;

const V3_STAGE_OVERLAY_NOTES: Readonly<Record<string, string>> = {
  plan_writer:
    'Current stage: plan_writer (drafting). Call write_plan_doc now to write the plan document under docs/plans/ (or ask_user to clarify, or fsm_route with route="back" to return to analysis). Do not finish with prose only.',
  plan_reviewer:
    'Current stage: plan_reviewer (review). Review the plan document, call ask_user to settle open decisions or write_plan_doc to update it, then call fsm_route with route="ready" (or route="rewrite" if the premise is wrong). Do not finish without calling fsm_route.',
  planner:
    "Current stage: planner (planning). Call create_plan now to create the execution checklist from the approved plan document. Do not finish with prose only.",
};

const V3_BARE_REPLY_NUDGES = {
  plan_writer:
    'Your previous reply ended without calling a tool. You are already in the plan_writer (drafting) stage — call write_plan_doc now to submit the plan document under docs/plans/, ask_user if clarification is required, or fsm_route with route="back" to return to analysis.',
  plan_reviewer:
    'Your previous reply ended without calling a tool. You are in the plan_reviewer (review) stage — call fsm_route with route="ready" once the document is ready for user approval, write_plan_doc to revise it, ask_user for open decisions, or fsm_route with route="rewrite" to redraft.',
  planner:
    "Your previous reply ended without calling a tool. You are in the planner (planning) stage — call create_plan now to create the execution checklist from the approved plan document.",
} as const;

function routeAfterActionForV3Role(roleId: string): NodeActionConfig {
  const stay = roleId;
  switch (roleId) {
    case "analyser":
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(stay, {
          direct: "agent",
          plan: "plan_writer",
          doc_adopted: "plan_reviewer",
          gather: stay,
        }),
      };
    case "plan_reviewer":
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(
          stay,
          {
            ready: ROUTE_TARGET_REFLECT_DONE,
            rewrite: "plan_writer",
            plan_approved: "planner",
          },
          {
            bareReplyMaxRetries: V3_BARE_REPLY_MAX_RETRIES,
            bareReplyNudge: V3_BARE_REPLY_NUDGES.plan_reviewer,
          },
        ),
      };
    case "plan_writer":
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(
          stay,
          {
            doc_written: "plan_reviewer",
            back: "analyser",
          },
          {
            bareReplyMaxRetries: V3_BARE_REPLY_MAX_RETRIES,
            bareReplyNudge: V3_BARE_REPLY_NUDGES.plan_writer,
          },
        ),
      };
    case "planner":
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(
          stay,
          {
            plan_resume: "executor",
          },
          {
            bareReplyMaxRetries: V3_BARE_REPLY_MAX_RETRIES,
            bareReplyNudge: V3_BARE_REPLY_NUDGES.planner,
          },
        ),
      };
    case "replanner":
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(stay, {
          plan_resume: "executor",
        }),
      };
    case "executor":
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(stay, {
          step_blocked: "replanner",
        }),
      };
    case "agent":
    default:
      return {
        type: "NodeActionRouteTo",
        params: routeAfterParams(stay),
      };
  }
}

function routeGuideForRole(
  roleId: string,
): Array<{ when: string; routeTo: string }> | undefined {
  switch (roleId) {
    case "analyser":
      return [
        {
          when: "the task is read-only Q&A or a lookup, with no implementation or data changes",
          routeTo: "direct",
        },
        {
          when: "the task requires implementation or data changes and no current-task plan document exists",
          routeTo: "plan",
        },
        {
          when: "more context is required; adopt an existing current-task plan with adopt_plan_doc when found",
          routeTo: "gather",
        },
      ];
    case "plan_reviewer":
      return [
        {
          when: "the plan document is ready for user Approve",
          routeTo: "ready",
        },
        {
          when: "the plan premise is wrong and must be rewritten",
          routeTo: "rewrite",
        },
      ];
    case "plan_writer":
      return [
        {
          when: "the user wants to step back, abandon drafting, or asks a read-only question instead",
          routeTo: "back",
        },
      ];
    case "executor":
      return undefined;
    default:
      return undefined;
  }
}

function promptInjectActionsForRole(roleId: string): NodeActionConfig[] {
  const actions: NodeActionConfig[] = [];
  const routeGuide = routeGuideForRole(roleId);
  if (routeGuide) {
    actions.push({
      type: "NodeActionPromptInject",
      params: { source: "routeGuide", placement: "system", routeGuide },
    });
  }
  const liveSources: string[] = [];
  let includePhase = false;
  switch (roleId) {
    case "planner":
    case "plan_reviewer":
    case "replanner":
      liveSources.push("planDoc");
      includePhase = true;
      break;
    case "executor":
      liveSources.push("plan", "planDoc");
      includePhase = true;
      break;
    case "plan_writer":
      liveSources.push("pendingPlanDraft");
      includePhase = true;
      break;
    case "analyser":
      includePhase = true;
      break;
    default:
      break;
  }
  if (includePhase) {
    actions.push({
      type: "NodeActionPromptInject",
      params: { source: "phase", placement: "system" },
    });
  }
  for (const source of liveSources) {
    actions.push({ type: "NodeActionPromptInject", params: { source } });
  }
  const stageNote = V3_STAGE_OVERLAY_NOTES[roleId];
  if (stageNote) {
    actions.push({
      type: "NodeActionPromptInject",
      params: { source: "note", placement: "overlay", note: stageNote },
    });
  }
  return actions;
}

function roleEntryActions(roleId: string): NodeActionConfig[] {
  switch (roleId) {
    case "analyser":
      return [writeSessionPhase("gathering")];
    case "plan_writer":
      return [
        writeSessionPhase("drafting"),
        { type: "NodeActionCompleteActivePlan", params: {} },
        {
          type: "NodeActionSetPlanApprovalPending",
          params: { pending: false },
        },
      ];
    case "plan_reviewer":
      return [
        writeSessionPhase("review"),
        { type: "NodeActionClearPlanDraft", params: {} },
      ];
    case "planner":
      return [
        writeSessionPhase("planning"),
        {
          type: "NodeActionSetPlanApprovalPending",
          params: { pending: false },
        },
      ];
    case "executor":
      return [writeSessionPhase("executing")];
    case "replanner":
      return [
        {
          type: "NodeActionWriteBlackboard",
          params: { key: "replanCount", mode: "increment" },
        },
      ];
    case "agent":
      return [writeSessionPhase(null)];
    default:
      return [];
  }
}

const SKILL_REFLECT_ALLOW_TOOLS = [
  ...SKILL_REFLECT_TOOL_ALLOWLIST,
  FSM_ROUTE_TOOL_NAME,
];

export function skillReflectGateActions(): NodeActionConfig[] {
  return [
    {
      type: "NodeActionCompare",
      params: {
        source: "autoSkillSummarize",
        operator: "==",
        value: "true",
        asKey: SKILL_REFLECT_FLAG_AUTO,
      },
    },
    {
      type: "NodeActionCompare",
      params: {
        source: "pendingSteer",
        operator: "==",
        value: "false",
        asKey: SKILL_REFLECT_FLAG_NO_STEER,
      },
    },
    {
      type: "NodeActionCompare",
      params: {
        source: "turnModelIterations",
        type: "int",
        operator: ">=",
        value: SKILL_REFLECT_MIN_MODEL_ITERATIONS,
        asKey: SKILL_REFLECT_FLAG_ENOUGH_ITERS,
      },
    },
    {
      type: "NodeActionCompare",
      params: {
        source: "toolRecoveryCount",
        type: "int",
        operator: ">=",
        value: SKILL_REFLECT_MIN_RECOVERIES,
        asKey: SKILL_REFLECT_FLAG_RECOVERED,
      },
    },
    {
      type: "NodeActionCompare",
      params: {
        source: "skillsReadCount",
        type: "int",
        operator: ">=",
        value: SKILL_REFLECT_MIN_SKILLS_READ,
        asKey: SKILL_REFLECT_FLAG_USED_SKILL,
      },
    },
    {
      type: "NodeActionCompare",
      params: {
        source: "toolErrorCount",
        type: "int",
        operator: ">=",
        value: SKILL_REFLECT_MIN_TOOL_ERRORS,
        asKey: SKILL_REFLECT_FLAG_HAD_ERRORS,
      },
    },
    {
      type: "NodeActionRouteTo",
      params: {
        when: [
          {
            expr: SKILL_REFLECT_GATE_EXPR,
            to: NODE_SKILL_REFLECTOR,
          },
        ],
        defaultPin: ROUTE_TARGET_REFLECT_DONE,
      },
    },
  ];
}

function skillReflectRouteAfterParams(): Record<string, unknown> {
  return {
    routes: [
      { event: "stay", to: NODE_SKILL_REFLECTOR },
      { event: "leave", to: ROUTE_TARGET_REFLECT_DONE },
      { event: "done", to: ROUTE_TARGET_REFLECT_DONE },
      { event: "continue", to: NODE_SKILL_REFLECTOR },
    ],
    steerEvent: "done",
  };
}

export function skillReflectorActions(): NodeActionConfig[] {
  const reflectBody =
    getDefaultSkillReflectPrompt().trim() ||
    "Review the turn and decide whether to save a reusable skill.";
  return [
    { type: "NodeActionRoundGate", params: { drainSteer: false } },
    {
      type: "NodeActionPrepareRole",
      params: rolePresetParams("custom", {
        roleKind: NODE_SKILL_REFLECTOR,
        rolePromptInline: reflectBody,
        waitingMessage: "Reviewing skills…",
      }),
    },
    presetPlanStepAction("custom"),
    {
      type: "NodeActionPromptInject",
      params: {
        source: "routeGuide",
        placement: "system",
        routeGuide: [
          {
            when: "reflect is complete or nothing qualifies to save",
            routeTo: "done",
          },
          {
            when: "another reflect round is needed after tool use",
            routeTo: "continue",
          },
        ],
      },
    },
    {
      type: "NodeActionPromptInject",
      params: { source: "skillReflectDigest", placement: "overlay" },
    },
    {
      type: "NodeActionPrepareTools",
      params: {
        allowTools: [...SKILL_REFLECT_ALLOW_TOOLS],
        useOfferSet: false,
        skillActor: "reflector",
        skillWritePolicy: "auto_owned_only",
      },
    },
    { type: "NodeActionBuildModelWindow", params: {} },
    {
      type: "NodeActionCallModel",
      params: {
        waitingMessage: "Reviewing skills…",
        recordLastAssistantRound: false,
      },
    },
    { type: "NodeActionRunTools", params: {} },
    { type: "NodeActionApplyToolEffects", params: {} },
    { type: "NodeActionEmitRouteEvent", params: {} },
    {
      type: "NodeActionRouteTo",
      params: skillReflectRouteAfterParams(),
    },
  ];
}

export const skillReflectGateNode: FSMGraphNodeConfig = {
  id: NODE_SKILL_REFLECT_GATE,
  name: "Skill reflect gate",
  pins: pinsFromNames([NODE_SKILL_REFLECTOR, ROUTE_TARGET_REFLECT_DONE]),
  actions: skillReflectGateActions(),
};

function planExecuteSkillReflectGateNode(): FSMGraphNodeConfig {
  return {
    ...skillReflectGateNode,
    actions: [
      {
        type: "NodeActionCompleteActivePlan",
        params: { whenPhaseUnset: true },
      },
      ...(skillReflectGateNode.actions ?? []),
    ],
  };
}

const skillReflectorNode: FSMGraphNodeConfig = {
  id: NODE_SKILL_REFLECTOR,
  name: "Skill reflector",
  selfLoop: true,
  pins: pinsFromNames([NODE_SKILL_REFLECTOR, ROUTE_TARGET_REFLECT_DONE]),
  actions: skillReflectorActions(),
};

function rolePrepareStreamActions(
  roleKind: RoleKindName,
  options: {
    includeSkills?: boolean;
    subagentRole?: string;
    waitingMessage?: string;
    disableToolNames?: string[];
    hardFilterTools?: boolean;
    roleTemplate?: string;
    promptInjects?: NodeActionConfig[];
    rolePromptFile?: string;
    rolePromptInline?: string;
    extraBeforeStream?: NodeActionConfig[];
    requirePlanDocForCreatePlan?: boolean;
    allowTools?: string[];
    useOfferSet?: boolean;
    latestUserOnly?: boolean;
    disableReasoning?: boolean;
    afterPrepareRole?: NodeActionConfig[];
    afterPrepareTools?: NodeActionConfig[];
  } = {},
): NodeActionConfig[] {
  const includeSkills = options.includeSkills === true;
  const prepareRoleKind = options.roleTemplate ?? roleKind;
  const disableToolNames = (options.disableToolNames ?? []).filter(
    (n) => typeof n === "string" && n.length > 0,
  );
  const prepareToolsParams: Record<string, unknown> =
    options.allowTools && options.allowTools.length > 0
      ? { allowTools: options.allowTools }
      : {};
  if (options.useOfferSet !== undefined) prepareToolsParams.useOfferSet = options.useOfferSet;
  if (roleKind === "subagent") {
    prepareToolsParams.toolPolicy = `subagent_${options.subagentRole ?? "general"}`;
    prepareToolsParams.useOfferSet = false;
  }
  return [
    {
      type: "NodeActionPrepareRole",
      params: rolePresetParams(prepareRoleKind, {
        roleKind,
        includeSkills,
        ...(options.waitingMessage
          ? { waitingMessage: options.waitingMessage }
          : {}),
        ...(options.rolePromptFile
          ? { rolePromptFile: options.rolePromptFile }
          : {}),
        ...(options.rolePromptInline
          ? { rolePromptInline: options.rolePromptInline }
          : {}),
        ...(options.requirePlanDocForCreatePlan
          ? { requirePlanDocForCreatePlan: true }
          : {}),
      }),
    },
    presetPlanStepAction(prepareRoleKind, options.waitingMessage),
    ...(options.afterPrepareRole ?? []),
    ...(options.promptInjects ?? []),
    { type: "NodeActionPrepareTools", params: prepareToolsParams },
    ...(disableToolNames.length > 0
      ? [
          {
            type: "NodeActionDisableTools",
            params: {
              toolNames: disableToolNames,
              merge: true,
              ...(options.hardFilterTools ? { hardFilter: true } : {}),
            },
          },
        ]
      : []),
    ...(options.afterPrepareTools ?? []),
    { type: "NodeActionBuildModelWindow", params: options.latestUserOnly ? { latestUserOnly: true } : {} },
    ...(options.extraBeforeStream ?? []),
    {
      type: "NodeActionCallModel",
      params: {
        ...(options.disableReasoning ? { disableReasoning: true } : {}),
      },
    },
  ];
}

function selfContainedRoleActions(
  roleKind: RoleKindName,
  options: Parameters<typeof rolePrepareStreamActions>[1] & {
    awaitSubagents?: boolean;
    runToolsParams?: Record<string, unknown>;
    beforeRouteTo?: NodeActionConfig[];
    routeExtra?: Record<string, string>;
  } = {},
): NodeActionConfig[] {
  const awaitSubagents = options.awaitSubagents !== false;
  return [
    { type: "NodeActionRoundGate", params: {} },
    ...rolePrepareStreamActions(roleKind, options),
    {
      type: "NodeActionRunTools",
      params: { ...(options.runToolsParams ?? {}) },
    },
    { type: "NodeActionApplyToolEffects", params: {} },
    { type: "NodeActionEmitRouteEvent", params: {} },
    ...(awaitSubagents
      ? [{ type: "NodeActionAwaitSubagents", params: {} }]
      : []),
    ...(options.beforeRouteTo ?? []),
    {
      type: "NodeActionRouteTo",
      params: routeAfterParams(roleKind, options.routeExtra),
    },
  ];
}

const controlEnd: FSMGraphNodeConfig = {
  id: NODE_END,
  name: "End",
  actions: [
    { type: "NodeActionFillEmptyAssistant", params: {} },
    { type: "NodeActionFinishIdle", params: {} },
  ],
};

const taskEnd: FSMGraphNodeConfig = {
  id: NODE_END,
  name: "End",
  actions: [
    { type: "NodeActionFillEmptyAssistant", params: {} },
    { type: "NodeActionFinishIdle", params: {} },
    { type: "NodeActionCollectComputerShortcut", params: {} },
    { type: "NodeActionNotifyTaskDone", params: {} },
  ],
};

export function createReactGraphConfig(): FSMGraphConfig {
  return createFSMGraphConfig({
    entryNodeId: NODE_START,
    terminalNodeId: NODE_END,
    nodes: [
      {
        id: NODE_START,
        name: "Start",
        actions: [
          { type: "NodeActionStartTurn", params: {} },
          { type: "NodeActionRunComputerShortcut", params: {} },
        ],
      },
      {
        id: "agent",
        name: "Agent",
        selfLoop: true,
        pins: pinsFromNames(["agent", ROUTE_TARGET_REFLECT]),
        actions: selfContainedRoleActions("agent", {
          disableToolNames: [FSM_ROUTE_TOOL_NAME],
        }),
      },
      skillReflectGateNode,
      skillReflectorNode,
      taskEnd,
    ],
    edges: [
      { from: NODE_START, to: "agent", type: "EdgeAlways" },
      {
        from: "agent",
        to: NODE_SKILL_REFLECT_GATE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECT_GATE,
        to: NODE_SKILL_REFLECTOR,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_SKILL_REFLECTOR,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECT_GATE,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT_DONE,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECTOR,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT_DONE,
          source: "node",
        },
      },
    ],
  });
}


const NODE_V2_TRIAGE = "triage";
const NODE_V2_DEMO_BUILDER = "demo_builder";
const NODE_V2_DEMO_READY = "demo_ready";
const NODE_V2_AGENT = "agent";
const NODE_V2_AGENT_REUSE = "agent_reuse";

const DEMO_REVIEW_PHASE = "demo_review";

const V2_DEMO_TOOL_NAME = "present_demo";

const V2_TRIAGE_PROMPT = [
  "Auto V2 triage — one lightweight round: classify the user's latest message, then route.",
  "Judge whether the current request asks for a UI change",
  "large enough that the user should review and sign off on a mockup before implementation.",
  "Route via the fsm_route tool:",
  "- ui: substantial UI/layout work where design choices matter and getting the direction",
  "  wrong would cost a rewrite — new screens or major sections, significant layout",
  "  restructuring, a new visual structure for a page/component, redesigns, or anything",
  "  with multiple reasonable visual directions.",
  "- direct: everything else — backend / logic / data work, refactoring, docs, pure Q&A,",
  "  tooling, and SMALL UI tweaks (spacing, colors, sizing, labels/copy, minor component",
  "  adjustments, bug-fix-level visual corrections) that are cheap to verify after",
  "  implementation and do not need a design decision.",
  "When unsure, prefer direct: a demo is for layout-scale decisions the user would want",
  "to confirm, not for every visual touch.",
  "Call fsm_route exactly once with 'ui' or 'direct'. Do not chat, do not read or write",
  "files, do not implement anything — routing is this round's only job.",
].join("\n");

const V2_DEMO_BUILDER_PROMPT = [
  "Auto V2 demo builder — mockup-first loop for UI changes (demo review).",
  "Your deliverable this stage is the demo: a self-contained single-file HTML mockup of the",
  "requested UI at demos/<feature>/index.html in the workspace (inline every asset, no",
  "relative files, no CDN / external resources — offline networks are not guaranteed),",
  "presented with present_demo(path, params[]). Declare as params ONLY the options that",
  "need the user's decision before implementation (string / number / boolean / select /",
  "color; numbers with a natural range get min/max so they render as drag sliders);",
  "switches that merely demonstrate different states or scenarios (loading / empty /",
  "error / success …) stay inside the page as its own controls, never as params. The",
  "card ends the turn once the preview is available. Wait for the user's feedback.",
  "Tools are not restricted — read whatever you need (files, search, quick read-only",
  "checks) to make the demo faithful to the real UI. But do not implement the real change",
  "yet: application source stays untouched until the demo is confirmed; this stage's file",
  "edits belong under demos/ only.",
  "Each new message in demo review is feedback: revise the demo file and re-present it.",
  "Route via fsm_route when the review is over:",
  "- confirmed: the user approved — a \"Demo confirmed [demo:<toolCallId>]:\" message or",
  "  an explicit text confirmation. Close with a short handoff note (demo path + the",
  "  confirmed option values) so the execution stage can implement exactly what was",
  "  approved.",
  "- direct: the user explicitly asked to skip or abandon the demo and just implement.",
  "- stay: default while review continues.",
].join("\n");

function routeGuideInject(
  guide: Array<{ when: string; routeTo: string }>,
): NodeActionConfig {
  return {
    type: "NodeActionPromptInject",
    params: { source: "routeGuide", placement: "system", routeGuide: guide },
  };
}

function reactV2StartActions(): NodeActionConfig[] {
  return [
    { type: "NodeActionStartTurn", params: {} },
    { type: "NodeActionRunComputerShortcut", params: {} },
    {
      type: "NodeActionCompare",
      params: { source: "demoConfirm", asKey: "turn.demoConfirm" },
    },
    ...phaseResumeCompareActions([DEMO_REVIEW_PHASE]),
    {
      type: "NodeActionRouteTo",
      params: {
        when: [
          { expr: "shortcut.fallback", to: NODE_V2_AGENT },
          { expr: "turn.demoConfirm && resume.phase.demo_review", to: NODE_V2_AGENT },
          { expr: `resume.phase.${DEMO_REVIEW_PHASE}`, to: NODE_V2_DEMO_BUILDER },
        ],
        defaultPin: NODE_V2_TRIAGE,
      },
    },
  ];
}

function reactV2TriageActions(): NodeActionConfig[] {
  return [
    { type: "NodeActionRoundGate", params: {} },
    ...rolePrepareStreamActions(NODE_V2_TRIAGE, {
      roleTemplate: "custom",
      rolePromptInline: V2_TRIAGE_PROMPT,
      waitingMessage: "Evaluating task…",
      allowTools: [FSM_ROUTE_TOOL_NAME],
      useOfferSet: false,
      latestUserOnly: true,
      disableReasoning: true,
      promptInjects: [
        routeGuideInject([
          {
            when:
              "substantial UI/layout work where design choices matter (new screens or major sections, significant layout restructuring, redesigns, multiple visual directions) and the user should sign off on a mockup first",
            routeTo: "ui",
          },
          {
            when:
              "everything else — backend / logic / data, refactoring, docs, Q&A, tooling, and small UI tweaks (spacing/colors/sizing/labels/minor adjustments) that are cheap to verify after implementation",
            routeTo: "direct",
          },
        ]),
      ],
    }),
    { type: "NodeActionRunTools", params: {} },
    { type: "NodeActionApplyToolEffects", params: {} },
    { type: "NodeActionEmitRouteEvent", params: {} },
    {
      type: "NodeActionRouteTo",
      params: {
        routes: [
          { event: "ui", to: NODE_V2_DEMO_BUILDER },
          { event: "direct", to: NODE_V2_AGENT },
          { event: "stay", to: NODE_V2_AGENT },
          { event: "leave", to: NODE_V2_AGENT },
        ],
      },
    },
  ];
}

function reactV2DemoBuilderActions(): NodeActionConfig[] {
  return [
    { type: "NodeActionRoundGate", params: {} },
    ...rolePrepareStreamActions(NODE_V2_DEMO_BUILDER, {
      roleTemplate: "custom",
      rolePromptInline: V2_DEMO_BUILDER_PROMPT,
      waitingMessage: "Preparing demo…",
      promptInjects: [
        routeGuideInject([
          {
            when: "more work is needed before presenting a preview",
            routeTo: "stay",
          },
          {
            when:
              "the user approved the demo (a \"Demo confirmed [demo:...]\" message or explicit text confirmation) — hand off to execution with a short summary of the demo path and confirmed options",
            routeTo: "confirmed",
          },
          {
            when: "the user explicitly asked to skip or abandon the demo and implement directly",
            routeTo: "direct",
          },
        ]),
      ],
    }),
    { type: "NodeActionRunTools", params: {} },
    { type: "NodeActionApplyToolEffects", params: {} },
    { type: "NodeActionEmitRouteEvent", params: { preferEvent: DEMO_PRESENTED_ROUTE_EVENT } },
    {
      type: "NodeActionRouteTo",
      params: {
        routes: [
          { event: DEMO_PRESENTED_ROUTE_EVENT, to: NODE_V2_DEMO_READY },
          { event: "stay", to: NODE_V2_DEMO_BUILDER },
          { event: "confirmed", to: NODE_V2_AGENT },
          { event: "direct", to: NODE_V2_AGENT },
          { event: "leave", to: ROUTE_TARGET_REFLECT },
        ],
      },
    },
  ];
}

const V2_EDG_NOTE = [
  "Shell command chains: when you already know the next shell commands and would run them",
  "regardless of what the output says (e.g. build → test → git diff --stat), put them in the",
  "shell tool's `then` argument instead of calling the tool again after each step. They run",
  "one by one only while each exits 0 — on any failure the rest are skipped and you get every",
  "result back. `then` is for next steps after success, never for fallbacks, retries or `||`",
  "alternatives in case this command fails. Leave `then` out whenever the next step depends",
  "on reading the output.",
].join("\n");

function reactV2AgentActions(): NodeActionConfig[] {
  return selfContainedRoleActions(NODE_V2_AGENT, {
    disableToolNames: [FSM_ROUTE_TOOL_NAME, V2_DEMO_TOOL_NAME],
    afterPrepareRole: [writeSessionPhase(null)],
    promptInjects: [
      {
        type: "NodeActionPromptInject",
        params: { source: "note", placement: "system", note: V2_EDG_NOTE },
      },
    ],
    afterPrepareTools: [{ type: "NodeActionEdgPlanSchema", params: { enabled: true } }],
    runToolsParams: { shellReceipt: "structured" },
    beforeRouteTo: [{ type: "NodeActionEdgAdmit", params: {} }],
    routeExtra: { [EDG_REUSE_EVENT]: NODE_V2_AGENT_REUSE },
  });
}

function reactV2AgentReuseActions(): NodeActionConfig[] {
  return [
    { type: "NodeActionRoundGate", params: { drainSteer: false } },
    { type: "NodeActionEdgDispatch", params: {} },
    { type: "NodeActionRunTools", params: { shellReceipt: "structured" } },
    { type: "NodeActionApplyToolEffects", params: {} },
    { type: "NodeActionEdgAdmit", params: {} },
    {
      type: "NodeActionRouteTo",
      params: {
        routes: [
          { event: EDG_REUSE_EVENT, to: NODE_V2_AGENT_REUSE },
          { event: "stay", to: NODE_V2_AGENT },
          { event: "leave", to: NODE_V2_AGENT },
        ],
      },
    },
  ];
}

export function createReactV2GraphConfig(): FSMGraphConfig {
  return createFSMGraphConfig({
    entryNodeId: NODE_START,
    terminalNodeId: NODE_END,
    nodes: [
      {
        id: NODE_START,
        name: "Start",
        pins: pinsFromNames([
          NODE_V2_TRIAGE,
          NODE_V2_DEMO_BUILDER,
          NODE_V2_AGENT,
        ]),
        actions: reactV2StartActions(),
      },
      {
        id: NODE_V2_TRIAGE,
        name: "Triage",
        pins: pinsFromNames([
          NODE_V2_DEMO_BUILDER,
          NODE_V2_AGENT,
        ]),
        actions: reactV2TriageActions(),
      },
      {
        id: NODE_V2_DEMO_BUILDER,
        name: "Demo builder",
        selfLoop: true,
        pins: pinsFromNames([
          NODE_V2_DEMO_BUILDER,
          NODE_V2_DEMO_READY,
          NODE_V2_AGENT,
          ROUTE_TARGET_REFLECT,
        ]),
        actions: reactV2DemoBuilderActions(),
      },
      {
        id: NODE_V2_DEMO_READY,
        name: "Wait for demo review",
        pins: pinsFromNames([NODE_END]),
        actions: [writeSessionPhase(DEMO_REVIEW_PHASE)],
      },
      {
        id: NODE_V2_AGENT,
        name: "Agent",
        selfLoop: true,
        pins: pinsFromNames([
          NODE_V2_AGENT,
          NODE_V2_AGENT_REUSE,
          ROUTE_TARGET_REFLECT,
        ]),
        actions: reactV2AgentActions(),
      },
      {
        id: NODE_V2_AGENT_REUSE,
        name: "Agent reuse",
        selfLoop: true,
        pins: pinsFromNames([NODE_V2_AGENT_REUSE, NODE_V2_AGENT]),
        actions: reactV2AgentReuseActions(),
      },
      skillReflectGateNode,
      skillReflectorNode,
      {
        ...controlEnd,
        actions: [
          ...controlEnd.actions!,
          { type: "NodeActionCollectComputerShortcut", params: {} },
          { type: "NodeActionNotifyTaskDone", params: { unlessPhase: DEMO_REVIEW_PHASE } },
        ],
      },
    ],
    edges: [
      {
        from: NODE_START,
        to: NODE_V2_AGENT,
        type: "EdgeWhen",
        params: { turnKey: "routeTarget", equals: NODE_V2_AGENT, source: "node" },
      },
      {
        from: NODE_START,
        to: NODE_V2_DEMO_BUILDER,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_V2_DEMO_BUILDER,
          source: "node",
        },
      },
      {
        from: NODE_START,
        to: NODE_V2_TRIAGE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_V2_TRIAGE,
          source: "node",
        },
      },
      {
        from: NODE_V2_TRIAGE,
        to: NODE_V2_DEMO_BUILDER,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_V2_DEMO_BUILDER,
          source: "node",
        },
      },
      {
        from: NODE_V2_TRIAGE,
        to: NODE_V2_AGENT,
        type: "EdgeWhen",
        params: { turnKey: "routeTarget", equals: NODE_V2_AGENT, source: "node" },
      },
      {
        from: NODE_V2_DEMO_BUILDER,
        to: NODE_V2_DEMO_READY,
        type: "EdgeWhen",
        params: { turnKey: "routeTarget", equals: NODE_V2_DEMO_READY, source: "node" },
      },
      { from: NODE_V2_DEMO_READY, to: NODE_END, type: "EdgeAlways" },
      {
        from: NODE_V2_DEMO_BUILDER,
        to: NODE_V2_AGENT,
        type: "EdgeWhen",
        params: { turnKey: "routeTarget", equals: NODE_V2_AGENT, source: "node" },
      },
      {
        from: NODE_V2_DEMO_BUILDER,
        to: NODE_SKILL_REFLECT_GATE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT,
          source: "node",
        },
      },
      {
        from: NODE_V2_AGENT,
        to: NODE_SKILL_REFLECT_GATE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT,
          source: "node",
        },
      },
      {
        from: NODE_V2_AGENT,
        to: NODE_V2_AGENT_REUSE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_V2_AGENT_REUSE,
          source: "node",
        },
      },
      {
        from: NODE_V2_AGENT_REUSE,
        to: NODE_V2_AGENT,
        type: "EdgeWhen",
        params: { turnKey: "routeTarget", equals: NODE_V2_AGENT, source: "node" },
      },
      {
        from: NODE_SKILL_REFLECT_GATE,
        to: NODE_SKILL_REFLECTOR,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_SKILL_REFLECTOR,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECT_GATE,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT_DONE,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECTOR,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT_DONE,
          source: "node",
        },
      },
    ],
  });
}

export function createSubagentGraphConfig(
  options: SubagentGraphConfigOptions = {},
): FSMGraphConfig {
  const subagentRole = options.subagentRole ?? "general";
  const disabledTools = [...SUBAGENT_TOOL_DENYLIST].sort();

  return createFSMGraphConfig({
    entryNodeId: NODE_START,
    terminalNodeId: NODE_END,
    nodes: [
      {
        id: NODE_START,
        name: "Start",
        actions: [
          { type: "NodeActionStartTurn", params: {} },
        ],
      },
      {
        id: "subagent",
        name: "Subagent",
        selfLoop: true,
        pins: pinsFromNames(["subagent", ROUTE_TARGET_REFLECT]),
        actions: selfContainedRoleActions("subagent", {
          subagentRole,
          waitingMessage: `Subagent (${subagentRole})…`,
          disableToolNames: disabledTools,
          awaitSubagents: false,
        }),
      },
      controlEnd,
    ],
    edges: [
      { from: NODE_START, to: "subagent", type: "EdgeAlways" },
      {
        from: "subagent",
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT,
          source: "node",
        },
      },
    ],
  });
}

export function createAskGraphConfig(): FSMGraphConfig {
  return createFSMGraphConfig({
    entryNodeId: NODE_START,
    terminalNodeId: NODE_END,
    nodes: [
      {
        id: NODE_START,
        name: "Start",
        actions: [{ type: "NodeActionStartTurn", params: {} }],
      },
      {
        id: "agent",
        name: "Ask agent",
        selfLoop: true,
        pins: pinsFromNames(["agent", ROUTE_TARGET_REFLECT]),
        actions: selfContainedRoleActions("agent", {
          includeSkills: false,
          disableToolNames: [...ASK_MODE_DENYLIST].sort(),
          hardFilterTools: true,
          allowTools: [...ASK_MODE_ALLOW_TOOL_PATTERNS],
          disableReasoning: true,
          roleTemplate: "custom",
          rolePromptInline: [
            "Ask mode — read-only Q&A assistant in the user's local workspace.",
            "Answer the user's questions directly and concisely; work via tools. You may read local files,",
            "search the web (Tavily MCP / batch_search), and look up notes /",
            "data — but you must NEVER write, edit, delete, create, execute,",
            "or otherwise change any data. Only read-only tools are available;",
            "if the user asks for an action, explain that Ask mode is read-only.",
            "",
            "Conventions:",
            "- Paths are absolute; get_workspace_path / get_current_time when needed.",
            "- Questions to the user: ask_user only.",
            "- Prefer authoritative local data sources over web search when both exist.",
            "- Never expose the graph to the user (role names, routers, JSON routing, phase handoffs).",
          ].join("\n"),
          awaitSubagents: false,
        }),
      },
      controlEnd,
    ],
    edges: [
      { from: NODE_START, to: "agent", type: "EdgeAlways" },
      {
        from: "agent",
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT,
          source: "node",
        },
      },
    ],
  });
}

type V3RoleSpec = {
  id: RoleKindName;
  transitions: RoleKindName[];
  disableToolNames?: string[];
  requirePlanDocForCreatePlan?: boolean;
  extraBeforeStream?: NodeActionConfig[];
  allowTools?: string[];
  includeTools?: string[];
  rolePromptInline?: string;
  requirePlanDocApprovalForCreatePlan?: boolean;
};

const V3_ROLES: V3RoleSpec[] = [
  {
    id: "analyser",
    transitions: ["agent", "plan_writer", "plan_reviewer"],
    disableToolNames: [...ANALYSER_DENYLIST],
  },
  {
    id: "planner",
    transitions: ["executor"],
    disableToolNames: [FSM_ROUTE_TOOL_NAME, "write_plan_doc"],
    requirePlanDocForCreatePlan: true,
    requirePlanDocApprovalForCreatePlan: true,
    allowTools: [...ASK_MODE_ALLOW_TOOL_PATTERNS, "create_plan"],
    includeTools: ["create_plan"],
    extraBeforeStream: [
      { type: "NodeActionSetPlanCard", params: { visible: true } },
    ],
  },
  {
    id: "plan_writer",
    transitions: ["plan_reviewer", "analyser"],
    disableToolNames: ["create_plan"],
    allowTools: [...ASK_MODE_ALLOW_TOOL_PATTERNS, "write_plan_doc", FSM_ROUTE_TOOL_NAME],
    includeTools: ["write_plan_doc"],
  },
  {
    id: "plan_reviewer",
    transitions: ["plan_writer", "planner"],
    allowTools: [...ASK_MODE_ALLOW_TOOL_PATTERNS, "write_plan_doc", FSM_ROUTE_TOOL_NAME],
    includeTools: ["write_plan_doc", FSM_ROUTE_TOOL_NAME],
    disableToolNames: [
      "create_plan",
      "update_plan",
      "complete_plan",
      "report_step_blocked",
    ],
  },
  {
    id: "executor",
    transitions: ["replanner"],
    disableToolNames: [FSM_ROUTE_TOOL_NAME],
    includeTools: ["update_plan", "complete_plan", "report_step_blocked"],
    requirePlanDocForCreatePlan: true,
  },
  {
    id: "replanner",
    transitions: ["executor"],
    allowTools: [...ASK_MODE_ALLOW_TOOL_PATTERNS, "create_plan", "update_plan", "complete_plan"],
    includeTools: ["create_plan", "update_plan", "complete_plan"],
    disableToolNames: [FSM_ROUTE_TOOL_NAME, "write_plan_doc", "report_step_blocked"],
    requirePlanDocForCreatePlan: true,
  },
  {
    id: "agent",
    transitions: [],
    disableToolNames: [...PLAN_DIRECT_DENYLIST],
    allowTools: [...ASK_MODE_ALLOW_TOOL_PATTERNS],
    rolePromptInline: "Plan mode — read-only Q&A. Answer the question using read/search tools. Do not implement, write files, run commands, dispatch workers, or create an execution checklist. Implementation requests belong to the plan-document workflow.",
  },
];

function v3RoleActions(spec: V3RoleSpec): NodeActionConfig[] {
  const stepClaim = spec.id === "executor";
  const entryActions = roleEntryActions(spec.id);
  const promptInjects = promptInjectActionsForRole(spec.id);
  const disableToolNames = (spec.disableToolNames ?? []).filter(
    (n) => typeof n === "string" && n.length > 0,
  );
  return [
    { type: "NodeActionRoundGate", params: {} },
    {
      type: "NodeActionPrepareRole",
      params: rolePresetParams(spec.id, {
        ...(spec.rolePromptInline ? { promptPreset: "none", rolePromptInline: spec.rolePromptInline } : {}),
        ...(spec.requirePlanDocApprovalForCreatePlan ? { requirePlanDocApprovalForCreatePlan: true } : {}),
        ...(spec.requirePlanDocForCreatePlan
          ? { requirePlanDocForCreatePlan: true }
          : {}),
      }),
    },
    presetPlanStepAction(spec.id),
    ...entryActions,
    ...promptInjects,
    {
      type: "NodeActionPrepareTools",
      params: {
        ...(spec.allowTools ? { allowTools: spec.allowTools } : {}),
        ...(spec.includeTools?.length ? { includeTools: spec.includeTools } : {}),
      },
    },
    ...(disableToolNames.length > 0
      ? [
          {
            type: "NodeActionDisableTools",
            params: { toolNames: disableToolNames, merge: true },
          },
        ]
      : []),
    { type: "NodeActionBuildModelWindow", params: {} },
    ...(spec.extraBeforeStream ?? []),
    { type: "NodeActionCallModel", params: {} },
    { type: "NodeActionRunTools", params: {} },
    { type: "NodeActionApplyToolEffects", params: {} },
    { type: "NodeActionEmitRouteEvent", params: {} },
    ...(spec.id === "planner" || spec.id === "replanner"
      ? [
          {
            type: "NodeActionCheckPlan",
            params: { onIncomplete: "plan_resume" },
          },
        ]
      : []),
    { type: "NodeActionAwaitSubagents", params: {} },
    ...(spec.id === "executor"
      ? [
          {
            type: "NodeActionWhenToolCall",
            params: {
              toolName: "complete_plan",
              argKey: "status",
              argEquals: "completed",
              requireSuccess: true,
              flagKey: "planCompletedThisRound",
            },
          },
          {
            type: "NodeActionSetComposerRunMode",
            params: { mode: "agent", whenNodeFlag: "planCompletedThisRound" },
          },
        ]
      : []),
    ...(stepClaim
      ? [
          {
            type: "NodeActionDetectStepClaim",
            params: { onStepClaim: ROUTE_TARGET_STEP_CLAIM },
          },
        ]
      : []),
    routeAfterActionForV3Role(spec.id),
  ];
}

  const START_CONTROL_PINS = {
  onDiscarded: "discarded",
  onRejected: "rejected",
  onApproved: "planner",
} as const;

const NODE_PLAN_DONE = "plan_done";

function planDoneActions(): NodeActionConfig[] {
  return [
    { type: "NodeActionSetComposerRunMode", params: { mode: "agent" } },
    {
      type: "NodeActionRouteTo",
      params: {
        routes: [
          { event: "stay", to: ROUTE_TARGET_REFLECT },
          { event: "leave", to: ROUTE_TARGET_REFLECT },
        ],
      },
    },
  ];
}

export function createPlanExecuteV3GraphConfig(): FSMGraphConfig {
  const roleNodes: FSMGraphNodeConfig[] = V3_ROLES.map((spec) => {
    const pinNames = [
      spec.id,
      ...spec.transitions,
      ROUTE_TARGET_REFLECT,
      ...(spec.id === "plan_reviewer" ? [ROUTE_TARGET_REFLECT_DONE] : []),
      ...(spec.id === "executor" ? [ROUTE_TARGET_STEP_CLAIM] : []),
    ];
    return {
      id: spec.id,
      name: spec.id,
      selfLoop: true,
      pins: pinsFromNames(pinNames),
      actions: v3RoleActions(spec),
    };
  });

  const roleEdges: FSMGraphConfig["edges"] = V3_ROLES.flatMap((spec) => [
    ...spec.transitions.map((target) => ({
      from: spec.id,
      to: target,
      type: "EdgeWhen" as const,
      params: {
        turnKey: "routeTarget",
        equals: target,
        source: "node" as const,
      },
    })),
    ...(spec.id === "plan_reviewer"
      ? [
          {
            from: spec.id,
            to: NODE_END,
            type: "EdgeWhen" as const,
            params: {
              turnKey: "routeTarget",
              equals: ROUTE_TARGET_REFLECT_DONE,
              source: "node" as const,
            },
          },
        ]
      : []),
    ...(spec.id === "executor"
      ? [
          {
            from: spec.id,
            to: NODE_EXECUTION_VALIDATOR,
            type: "EdgeWhen" as const,
            params: {
              turnKey: "routeTarget",
              equals: ROUTE_TARGET_STEP_CLAIM,
              source: "node" as const,
            },
          },
        ]
      : []),
    {
      from: spec.id,
      to: NODE_SKILL_REFLECT_GATE,
      type: "EdgeWhen" as const,
      params: {
        turnKey: "routeTarget",
        equals: ROUTE_TARGET_REFLECT,
        source: "node" as const,
      },
    },
  ]);

  return createFSMGraphConfig({
    entryNodeId: NODE_START,
    terminalNodeId: NODE_END,
    nodes: [
      {
        id: NODE_START,
        pins: pinsFromNames([
          START_CONTROL_PINS.onDiscarded,
          START_CONTROL_PINS.onRejected,
          ...V3_ROLES.map((s) => s.id),
        ]),
        actions: [
          {
            type: "NodeActionSyncPlanDoc",
            params: {
              when: "controlIntentOnly",
              changedPhase: "review",
              legacyApprovedPhases: ["planning", "executing"],
            },
          },
          {
            type: "NodeActionApplyControlIntent",
            params: {
              ...START_CONTROL_PINS,
              approveRequirePhase: "review",
              approveRequirePlanDoc: true,
              approveRequireReviewedRevision: true,
              approveSetPhase: "planning",
              approvedUserText:
                "Approved. Create the execution checklist with create_plan, then begin executing.",
            },
          },
          { type: "NodeActionStartTurn", params: {} },
          {
            type: "NodeActionSyncPlanDoc",
            params: {
              when: "userTurnOnly",
              changedPhase: "review",
              legacyApprovedPhases: ["planning", "executing"],
              adoptReferencedDoc: true,
              captureExecutionRequest: true,
            },
          },
          ...phaseResumeCompareActions(["executing", "planning", "drafting"]),
          { type: "NodeActionCompare", params: { source: "planOpenSteps", value: true, asKey: "resume.planOpen.executing" } },
          { type: "NodeActionCompare", params: { source: "planDocPresent", value: true, asKey: "entry.docPresent" } },
          { type: "NodeActionCompare", params: { source: "planDocApproved", value: true, asKey: "entry.docApproved" } },
          {
            type: "NodeActionRouteTo",
            params: {
              onlyIfRouteTargetUnset: true,
              defaultPin: "analyser",
              when: [
                { expr: "resume.phase.executing && resume.planOpen.executing", to: "executor" },
                { expr: "resume.phase.planning && entry.docPresent", to: "planner" },
                { expr: "resume.phase.drafting", to: "plan_writer" },
                { expr: "entry.docApproved", to: "planner" },
                { expr: "entry.docPresent", to: "plan_reviewer" },
              ],
            },
          },
        ],
      },
      ...roleNodes,
      {
        id: NODE_EXECUTION_VALIDATOR,
        name: "Execution validator",
        pins: pinsFromNames([
          "executor",
          NODE_PLAN_DONE,
        ]),
        actions: [
          {
            type: "NodeActionValidateCommitStep",
            params: {
              onResume: "executor",
              onReflect: NODE_PLAN_DONE,
            },
          },
        ],
      },
      {
        id: NODE_PLAN_DONE,
        name: "Plan done",
        pins: pinsFromNames([ROUTE_TARGET_REFLECT]),
        actions: planDoneActions(),
      },
      planExecuteSkillReflectGateNode(),
      skillReflectorNode,
      {
        ...controlEnd,
        actions: [
          ...controlEnd.actions!,
          { type: "NodeActionCollectComputerShortcut", params: {} },
          {
            type: "NodeActionNotifyTaskDone",
            params: { unlessPhases: ["gathering", "drafting", "review"] },
          },
        ],
      },
    ],
    edges: [
      {
        from: NODE_START,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: START_CONTROL_PINS.onDiscarded,
          source: "node",
        },
      },
      {
        from: NODE_START,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: START_CONTROL_PINS.onRejected,
          source: "node",
        },
      },
      ...V3_ROLES.map((spec) => ({
        from: NODE_START,
        to: spec.id,
        type: "EdgeWhen" as const,
        params: {
          turnKey: "routeTarget",
          equals: spec.id,
          source: "node" as const,
        },
      })),
      ...roleEdges,
      {
        from: NODE_EXECUTION_VALIDATOR,
        to: "executor",
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: "executor",
          source: "node",
        },
      },
      {
        from: NODE_EXECUTION_VALIDATOR,
        to: NODE_PLAN_DONE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_PLAN_DONE,
          source: "node",
        },
      },
      {
        from: NODE_PLAN_DONE,
        to: NODE_SKILL_REFLECT_GATE,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECT_GATE,
        to: NODE_SKILL_REFLECTOR,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: NODE_SKILL_REFLECTOR,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECT_GATE,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT_DONE,
          source: "node",
        },
      },
      {
        from: NODE_SKILL_REFLECTOR,
        to: NODE_END,
        type: "EdgeWhen",
        params: {
          turnKey: "routeTarget",
          equals: ROUTE_TARGET_REFLECT_DONE,
          source: "node",
        },
      },
    ],
  });
}
