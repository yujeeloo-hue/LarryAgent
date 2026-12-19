export type StressPart = { type: string; [key: string]: unknown };

export type StressMessage = {
  id: string;
  role: "user" | "assistant" | "system" | "tool";
  createdAt: number;
  parts: StressPart[];
  toolCallId?: string;
};

const CODE = [
  "export function accumulate(values: number[]): number {",
  "  let total = 0;",
  "  for (const value of values) {",
  "    if (!Number.isFinite(value)) continue;",
  "    total += value * 2;",
  "  }",
  "  return total;",
  "}",
].join("\n");

const LANGUAGES = ["ts", "cpp", "lua", "json", "md"] as const;

export const TOOL_NAMES = [
  "read_file",
  "write_file",
  "append_file",
  "edit_file",
  "patch",
  "run_shell",
  "exec_command",
  "upload_files",
  "list_dir",
  "get_workspace_path",
  "get_current_time",
  "grep",
  "glob",
  "symbols",
  "batch_search",
  "find_cxx_references",
  "unreal_editor_find_references",
  "unreal_editor_open",
  "ask_user",
  "request_full_permissions",
  "search_tools",
  "search_skills",
  "tool_describe",
  "tool_call",
  "create_plan",
  "write_plan_doc",
  "adopt_plan_doc",
  "update_plan",
  "complete_plan",
  "fsm_route",
  "fsm_graph_context",
  "fsm_graph_node",
  "fsm_graph_connection",
  "fsm_graph_action",
  "report_step_blocked",
  "read_image",
  "display_image",
  "generate_image",
  "capture_app_window",
  "computer_system",
  "computer_mouse",
  "computer_keyboard",
  "computer_ui",
  "computer_screen",
  "computer_handoff",
  "computer_batch",
  "convert_to_pdf",
  "display_pdf",
  "present_demo",
  "create_mcp_server",
  "update_mcp_server",
  "delete_mcp_server",
  "create_skill",
  "update_skill",
  "delete_skill",
  "read_skill",
  "write_skill_file",
  "patch_skill",
  "merge_skills",
  "deprecate_skill",
  "install_skill",
  "run_skill_workflow",
  "skill_workflow_dev",
  "search_knowledge",
  "read_knowledge",
  "write_knowledge",
  "patch_knowledge",
  "delete_knowledge",
  "read_user_memory",
  "update_user_memory",
  "read_project_memory",
  "update_project_memory",
  "search_session_history",
  "dispatch_subagent",
  "await_subagent",
  "subagent_batch_result",
  "get_subagent_status",
  "list_subagents",
  "stop_subagent",
  "create_workspace",
  "rename_workspace",
  "dev_tasks",
  "run_dev_task",
  "collaborative_branch",
  "debug_run",
  "debug_breakpoints",
  "debug_step",
  "debug_inspect",
  "notify",
  "loops",
] as const;

function user(index: number, text: string, withRepoContext = false): StressMessage {
  const parts: StressPart[] = [];
  if (withRepoContext) {
    parts.push({
      type: "turn_context",
      source: "repository_snapshot",
      text: `Root: E:\\stress\\repo\nBranch: main\nModified: src/agent/turnHost/createTurnHost.ts, src/renderer/src/screens/conversation/ConversationView.ts`,
    });
  }
  parts.push({ type: "text", text });
  return {
    id: `u${index}`,
    role: "user",
    createdAt: 1_700_000_000_000 + index * 10,
    parts,
  };
}

function note(index: number): string {
  return `Turn ${index} keeps the compaction gate on provider usage, protects the newest iterations, and folds older ones into one rolling summary. Path src/agent/contextCompaction/strategies/iterationProtectV1/compactContext.ts. `.repeat(7);
}

function assistant(index: number, text: string, withReasoning = false): StressMessage {
  const parts: StressPart[] = [];
  if (withReasoning) {
    parts.push({
      type: "reasoning",
      text: `Evaluating turn ${index} constraints: keep prompt cache prefix stable, inspect recent tool outputs, verify virtualizer slots and token trigger.`,
    });
  }
  parts.push({ type: "text", text: `${text}\n\n${note(index)}` });
  return {
    id: `a${index}`,
    role: "assistant",
    createdAt: 1_700_000_000_000 + index * 10 + 1,
    parts,
  };
}

function argsFor(name: string, index: number): Record<string, unknown> {
  const file = `src/stress/case-${index % 17}.ts`;
  switch (name) {
    case "grep":
      return { pattern: "maybeCompactBeforeIteration", path: "src/agent", glob: "*.ts", case_insensitive: index % 2 === 0 };
    case "glob":
      return { pattern: index % 2 === 0 ? "**/*.ts" : "src/tools/**/*.ts", path: "src" };
    case "batch_search":
      return { queries: [{ pattern: "createTurnHost" }, { pattern: "compactContext", glob: "*.ts" }] };
    case "list_dir":
      return { path: index % 2 === 0 ? "src/tools/builtin" : "src/agent" };
    case "ask_user":
      return { question: `Continue the soak at turn ${index}?`, options: ["Continue", "Stop"], allow_custom: true };
    case "request_full_permissions":
      return { reason: `Level-1 tools at turn ${index}` };
    case "create_plan":
      return { title: `Soak ${index}`, steps: ["Render the tail", "Compact the window", "Check the bound"] };
    case "update_plan":
      return { steps: [{ id: "s2", status: "completed" }] };
    case "complete_plan":
      return { status: index % 2 === 0 ? "completed" : "cancelled", summary: `Finished turn ${index}` };
    case "run_shell":
    case "exec_command":
      return { command: index % 2 === 0 ? "git status --short" : "rg -n compactContext src/agent" };
    case "write_file":
    case "append_file":
    case "edit_file":
      return { path: file, content: `export const turn${index} = ${index};\n` };
    case "patch":
      return { path: file, old_string: "export const", new_string: "export const kept" };
    case "dispatch_subagent":
      return { prompt: `Inspect turn ${index}`, batch_id: `batch-${index % 5}`, role: index % 2 === 0 ? "explore" : "worker", priority: 50 };
    case "subagent_batch_result":
      return { batch_id: `batch-${index % 5}` };
    case "search_tools":
    case "search_skills":
    case "search_knowledge":
    case "search_session_history":
      return { query: index % 2 === 0 ? "compact context" : "editor tabs" };
    case "fsm_route":
      return { route: index % 3 === 0 ? "gather" : index % 3 === 1 ? "plan" : "direct" };
    case "fsm_graph_context":
      return { operation: "inspect", contextId: `ctx-${index % 3}` };
    case "fsm_graph_node":
      return { operation: "add", contextId: "ctx-1", nodeId: `n${index}`, pattern: "model_round" };
    case "fsm_graph_connection":
      return { operation: "connect", contextId: "ctx-1", from: "analyser", to: "executor" };
    case "fsm_graph_action":
      return { operation: "describe", contextId: "ctx-1", nodeId: "executor" };
    case "computer_mouse":
      return { action: "click", x: 120 + (index % 40), y: 80 };
    case "computer_keyboard":
      return { action: "type", text: `turn ${index}` };
    case "computer_screen":
      return { action: "capture" };
    case "computer_batch":
      return { actions: [{ tool: "computer_screen", action: "capture" }] };
    case "display_image":
    case "read_image":
    case "capture_app_window":
      return { path: `shot-${index % 5}.png`, app_name: "Larry Agent" };
    case "display_pdf":
    case "convert_to_pdf":
      return { path: `note-${index % 5}.md`, output: `note-${index % 5}.pdf` };
    case "present_demo":
      return { title: `Demo ${index}`, summary: "Interactive layout check" };
    default:
      return { path: file, name, query: `${name} ${index}`, reason: `stress turn ${index}` };
  }
}

function resultFor(name: string, index: number): string {
  if (name === "create_plan") {
    const plan = {
      id: `plan-${index}`,
      title: `Soak ${index}`,
      status: "active",
      createToolCallId: `call${index}`,
      steps: [
        { id: "s1", title: "Render the tail", status: "completed" },
        { id: "s2", title: "Compact the window", status: "in_progress" },
        { id: "s3", title: "Check the bound", status: "pending" },
      ],
    };
    return `Created plan ${index}.\nplan_json:${JSON.stringify(plan)}`;
  }
  if (name === "subagent_batch_result") {
    return JSON.stringify({
      batchId: `batch-${index % 5}`,
      members: [
        { id: `sub-${index}-a`, role: "explore", status: "completed", result: `Scanned module ${index}` },
        { id: `sub-${index}-b`, role: "worker", status: "completed", result: `Verified patch ${index}` },
      ],
    });
  }
  if (name === "get_current_time") return `2026-12-01T01:00:${String(index % 60).padStart(2, "0")}.000Z Monday`;
  if (name === "get_workspace_path") return "E:\\YouYeeOpenSource\\JellyBot";
  if (name === "grep" || name === "find_cxx_references" || name === "unreal_editor_find_references") {
    return `src/agent/contextCompaction/strategies/iterationProtectV1/compactContext.ts:${170 + (index % 20)}: export async function maybeCompactBeforeIteration`;
  }
  if (name === "read_file") return `Lines 1-12 of 40\n1|${CODE}`;
  if (name === "run_shell" || name === "exec_command") return index % 2 === 0 ? "M stress/src/transcript.ts" : "compactContext.ts:177";
  if (name === "list_dir") return "compactContext.ts\nmessagesToOpenAi.ts\nsplitIterations.ts";
  if (name === "ask_user") return "Selected: Continue";
  return `${name} finished for turn ${index}. ${note(index)}`;
}

function toolTurn(index: number, name: string): StressMessage[] {
  const callId = `call${index}`;
  const args = argsFor(name, index);
  const failed = index % 19 === 0 && name !== "create_plan";
  const parts: StressPart[] = [];
  if (index % 3 === 0) {
    parts.push({
      type: "reasoning",
      text: `Selecting ${name} for turn ${index} to gather concrete workspace evidence before answering.`,
    });
  }
  parts.push({
    type: "tool_call",
    id: callId,
    name,
    status: failed ? "error" : "done",
    arguments: args,
    argumentsRaw: JSON.stringify(args),
  });
  return [
    user(index, `Turn ${index}. Call ${name} with a fresh argument set and report the outcome.`, index % 25 === 0),
    {
      id: `a${index}`,
      role: "assistant",
      createdAt: 1_700_000_000_000 + index * 10 + 1,
      parts,
    },
    {
      id: `t${index}`,
      role: "tool",
      toolCallId: callId,
      createdAt: 1_700_000_000_000 + index * 10 + 2,
      parts: [{
        type: "tool_result",
        toolCallId: callId,
        returnCode: failed ? (index % 2 === 0 ? 1 : 5) : 0,
        content: [{ type: "text", text: failed ? `${name} failed at turn ${index}: invalid arguments.` : resultFor(name, index) }],
      }],
    },
  ];
}

function multiIterationTurn(index: number, primaryTool: string, secondaryTool: string): StressMessage[] {
  const baseTs = 1_700_000_000_000 + index * 10;
  const c1 = `call${index}-a`;
  const c2 = `call${index}-b`;
  const c3 = `call${index}-c`;
  const a1 = argsFor(primaryTool, index);
  const a2 = argsFor(secondaryTool, index + 1);
  const a3 = argsFor("run_shell", index + 2);
  const messages: StressMessage[] = [
    user(index, `Turn ${index}. Investigate ${primaryTool} + ${secondaryTool}, apply verification, and summarize.`, true),
    {
      id: `a${index}-1`,
      role: "assistant",
      createdAt: baseTs + 1,
      parts: [
        { type: "reasoning", text: `Running ${primaryTool} and ${secondaryTool} in parallel to minimize round trips.` },
        { type: "tool_call", id: c1, name: primaryTool, status: "done", arguments: a1, argumentsRaw: JSON.stringify(a1) },
        { type: "tool_call", id: c2, name: secondaryTool, status: "done", arguments: a2, argumentsRaw: JSON.stringify(a2) },
      ],
    },
    {
      id: `t${index}-1`,
      role: "tool",
      toolCallId: c1,
      createdAt: baseTs + 2,
      parts: [{ type: "tool_result", toolCallId: c1, returnCode: 0, content: [{ type: "text", text: resultFor(primaryTool, index) }] }],
    },
    {
      id: `t${index}-2`,
      role: "tool",
      toolCallId: c2,
      createdAt: baseTs + 3,
      parts: [{ type: "tool_result", toolCallId: c2, returnCode: 0, content: [{ type: "text", text: resultFor(secondaryTool, index + 1) }] }],
    },
  ];
  if (index % 32 === 0) {
    messages.push({
      id: `steer${index}`,
      role: "user",
      createdAt: baseTs + 4,
      parts: [{ type: "text", id: "turn-continuation:steer", text: `Also verify build status before wrapping turn ${index}.` }],
    });
  }
  messages.push(
    {
      id: `a${index}-2`,
      role: "assistant",
      createdAt: baseTs + 5,
      parts: [
        { type: "reasoning", text: "Verifying workspace state with shell check before finalizing response." },
        { type: "tool_call", id: c3, name: "run_shell", status: "done", arguments: a3, argumentsRaw: JSON.stringify(a3) },
      ],
    },
    {
      id: `t${index}-3`,
      role: "tool",
      toolCallId: c3,
      createdAt: baseTs + 6,
      parts: [{ type: "tool_result", toolCallId: c3, returnCode: 0, content: [{ type: "text", text: resultFor("run_shell", index) }] }],
    },
    {
      id: `a${index}-3`,
      role: "assistant",
      createdAt: baseTs + 7,
      parts: [{
        type: "text",
        text: `Completed multi-step verification for turn ${index} using \`${primaryTool}\` and \`${secondaryTool}\`.\n\n${note(index)}`,
      }],
    },
  );
  return messages;
}

function codeTurn(index: number): StressMessage[] {
  const language = LANGUAGES[index % LANGUAGES.length];
  return [
    user(index, `Turn ${index}. Show a ${language} fragment from the compaction gate.`),
    assistant(index, `Fragment ${index}.\n\n\`\`\`${language}\n${CODE}\n// ${language} turn ${index}\n\`\`\``, index % 2 === 0),
  ];
}

function markdownTurn(index: number): StressMessage[] {
  return [
    user(index, `Turn ${index}. Summarize the open risks as a list.`),
    assistant(index, [
      `Risks at turn ${index}:`,
      "",
      "- Tail render stays on the newest turns.",
      "- Compaction must merge, not start over.",
      "- Tool cards stay virtualized off screen.",
      "",
      `See src/agent/turnHost/createTurnHost.ts and src/renderer/src/screens/conversation/ConversationView.ts.`,
    ].join("\n"), true),
  ];
}

function diagramTurn(index: number): StressMessage[] {
  return [
    user(index, `Turn ${index}. Draw the compact loop.`),
    assistant(index, "```mermaid\nflowchart LR\n  A[Send] --> B[Model]\n  B --> C[Tools]\n  C --> D[Compact]\n  D --> B\n```"),
  ];
}

function largeOutputTurn(index: number): StressMessage[] {
  const callId = `call${index}-large`;
  const lines = Array.from({ length: 220 }, (_, line) => `${line + 1}|export const slot_${index}_${line} = ${line * 3};`).join("\n");
  return [
    user(index, `Turn ${index}. Read a large source section and inspect its structure.`),
    {
      id: `a${index}`,
      role: "assistant",
      createdAt: 1_700_000_000_000 + index * 10 + 1,
      parts: [{
        type: "tool_call",
        id: callId,
        name: "read_file",
        status: "done",
        arguments: { path: `src/large/file-${index}.ts`, offset: 1, limit: 220 },
        argumentsRaw: JSON.stringify({ path: `src/large/file-${index}.ts`, offset: 1, limit: 220 }),
      }],
    },
    {
      id: `t${index}`,
      role: "tool",
      toolCallId: callId,
      createdAt: 1_700_000_000_000 + index * 10 + 2,
      parts: [{
        type: "tool_result",
        toolCallId: callId,
        returnCode: 0,
        content: [{ type: "text", text: `Lines 1-220 of 220\n${lines}` }],
      }],
    },
    assistant(index, `Reviewed 220 lines in \`src/large/file-${index}.ts\`.`),
  ];
}

export function buildTurns(start: number, count: number, options?: { includeNewTaskDividers?: boolean }): StressMessage[] {
  const messages: StressMessage[] = [];
  let toolCursor = start;
  const nextTool = (): string => {
    const name = TOOL_NAMES[toolCursor % TOOL_NAMES.length]!;
    toolCursor += 1;
    return name;
  };
  for (let index = start; index < start + count; index += 1) {
    if (options?.includeNewTaskDividers && index === start + 100) {
      messages.push({
        id: `nt-${index}`,
        role: "system",
        createdAt: 1_700_000_000_000 + index * 10 - 1,
        parts: [{ type: "context_new_task", id: `nt-part-${index}`, reason: "unrelated_prompt", hiddenMessageCount: index }],
      });
    }
    if (index % 120 === 40) {
      messages.push(...diagramTurn(index));
      continue;
    }
    if (index % 150 === 95) {
      messages.push(...largeOutputTurn(index));
      continue;
    }
    if (index % 200 === 198) {
      const long = `Long handoff ${index}. The rolling summary must keep decisions, file paths, and the active task. `.repeat(40);
      messages.push(user(index, `Turn ${index}. Write the long handoff.`));
      messages.push(assistant(index, long, true));
      continue;
    }
    if (index % 16 === 8) {
      messages.push(...multiIterationTurn(index, nextTool(), nextTool()));
      continue;
    }
    if (index % 13 === 0) {
      messages.push(...markdownTurn(index));
      continue;
    }
    if (index % 13 === 1) {
      messages.push(...codeTurn(index));
      continue;
    }
    messages.push(...toolTurn(index, nextTool()));
  }
  return messages;
}

export function buildTranscript(turns: number, options?: { includeNewTaskDividers?: boolean }): StressMessage[] {
  return buildTurns(0, turns, options);
}

export function toolsSeen(messages: StressMessage[]): string[] {
  const names = new Set<string>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type === "tool_call" && typeof part.name === "string") names.add(part.name);
    }
  }
  return [...names].sort();
}

function isSteerMessage(message: StressMessage): boolean {
  return message.role === "user" && message.parts.some((part) => part.type === "text" && part.id === "turn-continuation:steer");
}

export function userIndexes(messages: StressMessage[]): number[] {
  const indexes: number[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user" && !isSteerMessage(message)) indexes.push(index);
  });
  return indexes;
}

export function firstTurns(messages: StressMessage[], count: number): StressMessage[] {
  const starts = userIndexes(messages);
  if (starts.length === 0 || count <= 0) return [];
  const end = starts[count] ?? messages.length;
  return messages.slice(0, end);
}

export function sliceTurns(messages: StressMessage[], fromTurn: number, toTurn: number): StressMessage[] {
  const starts = userIndexes(messages);
  if (starts.length === 0) return [];
  const clampedStart = Math.max(0, Math.min(starts.length, fromTurn));
  const clampedEnd = Math.max(clampedStart, Math.min(starts.length, toTurn));
  if (clampedStart >= clampedEnd) return [];
  let startIdx = starts[clampedStart]!;
  if (startIdx > 0 && messages[startIdx - 1]?.role === "system" && messages[startIdx - 1]?.parts.some((p) => p.type === "context_new_task")) {
    startIdx -= 1;
  }
  let endIdx = starts[clampedEnd] ?? messages.length;
  if (endIdx < messages.length && endIdx > 0 && messages[endIdx - 1]?.role === "system" && messages[endIdx - 1]?.parts.some((p) => p.type === "context_new_task")) {
    endIdx -= 1;
  }
  return messages.slice(startIdx, endIdx);
}

export function tailTurns(messages: StressMessage[], keep: number): StressMessage[] {
  const starts = userIndexes(messages);
  if (starts.length === 0) return messages.slice();
  return sliceTurns(messages, Math.max(0, starts.length - keep), starts.length);
}
