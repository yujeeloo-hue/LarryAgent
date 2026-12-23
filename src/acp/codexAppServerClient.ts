import type { ChildProcess } from "node:child_process";
import { basename } from "node:path";
import type { Readable, Writable } from "node:stream";
import type { JsonObject, JsonValue } from "../shared/jsonTypes.js";
import {
  REASONING_LEVEL_ORDER,
  type ReasoningLevelId,
} from "../shared/reasoningEffort.js";
import { extractContentBlockItem, normalizeAcpEffortLevel } from "./acpClient.js";
import {
  appendUniqueAttachments,
  extractImageAttachmentsFromRawOutput,
  imageExtensionForMime,
  inferImageMimeFromBase64,
  inferImageMimeFromPath,
  localPathToFileUri,
} from "./imageAttachments.js";
import { killProcessTree } from "./processTree.js";
import {
  JsonRpcStdioTransport,
  type IncomingNotification,
  type IncomingRequest,
} from "./transport.js";
import type {
  AcpAgentCapabilities,
  AcpAgentConnection,
  AcpInitializeResult,
  AcpMcpServerConfig,
  AcpMediaAttachment,
  AcpNormalizedUpdate,
  AcpPermissionDecision,
  AcpPermissionHandler,
  AcpPermissionRequest,
  AcpPromptContentBlock,
  AcpPromptParams,
  AcpPromptResult,
  AcpRemoteSessionInfo,
  AcpSessionListResult,
  AcpSessionNewParams,
  AcpSessionNewResult,
  AcpToolCallDiff,
  AcpUpdateListener,
  AcpUserInputHandler,
  AcpUserInputOption,
  CliAgentModelInfo,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseCodexTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 10_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function normalizePathForCompare(p: string): string {
  const slashed = p.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}

function toCodexInputItems(blocks: readonly AcpPromptContentBlock[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const block of blocks) {
    if (block.type === "text") {
      out.push({ type: "text", text: block.text });
    } else if (block.type === "image") {
      out.push({ type: "image", url: `data:${block.mimeType};base64,${block.data}` });
    } else if (block.type === "resource_link") {
      out.push({
        type: "text",
        text: `[Attached resource: ${block.name ?? block.uri} (${block.uri})]`,
      });
    } else if (block.type === "resource" && block.resource.text) {
      out.push({ type: "text", text: block.resource.text });
    } else if (block.type === "audio") {
      out.push({
        type: "text",
        text: `[Attached audio (${block.mimeType})]`,
      });
    }
  }
  return out.length > 0 ? out : [{ type: "text", text: "" }];
}

export type CodexAppServerClientOptions = {
  input: Readable;
  output: Writable;
  child?: ChildProcess;
  clientVersion?: string;
  onDiagnostic?: (line: string) => void;
};

type ActiveTurnWaiter = {
  threadId: string;
  turnId?: string;
  resolve: (result: AcpPromptResult) => void;
  reject: (err: Error) => void;
};

/**
 * Adapts OpenAI Codex's native `codex app-server --stdio` JSON-RPC protocol
 * directly behind our unified `AcpAgentConnection` interface, so users with
 * `codex` installed work out-of-the-box without needing an external `codex-acp` wrapper.
 */
export class CodexAppServerClient implements AcpAgentConnection {
  readonly agentId = "codex" as const;
  private readonly transport: JsonRpcStdioTransport;
  private readonly child: ChildProcess | undefined;
  private readonly clientVersion: string;
  private readonly updateListeners = new Set<AcpUpdateListener>();
  private readonly exitListeners = new Set<
    (info: { code: number | null; signal: string | null }) => void
  >();
  private defaultPermissionHandler: AcpPermissionHandler | null = null;
  private readonly sessionPermissionHandlers = new Map<string, AcpPermissionHandler>();
  private defaultUserInputHandler: AcpUserInputHandler | null = null;
  private readonly sessionUserInputHandlers = new Map<string, AcpUserInputHandler>();
  private _capabilities: AcpAgentCapabilities | null = null;
  private cachedModels: CliAgentModelInfo[] = [];
  private cachedDefaultModel: string | undefined;
  private activeTurnWaiters = new Map<string, ActiveTurnWaiter>();
  private sessionModels = new Map<string, string>();
  private sessionEfforts = new Map<string, ReasoningLevelId>();
  private sessionCollaborationModes = new Map<string, "plan" | "default">();
  private readonly loadedThreads = new Set<string>();
  private exited = false;

  constructor(options: CodexAppServerClientOptions) {
    this.child = options.child;
    this.clientVersion = options.clientVersion ?? "1.7.10";

    this.transport = new JsonRpcStdioTransport({
      input: options.input,
      output: options.output,
      defaultTimeoutMs: 60_000,
      ...(options.onDiagnostic ? { onDiagnosticLine: options.onDiagnostic } : {}),
    });

    this.transport.onNotification((n) => this.handleNotification(n));
    this.transport.setRequestHandler((req) => this.handleReverseRequest(req));
    this.transport.onClose((reason) => {
      for (const waiter of this.activeTurnWaiters.values()) {
        waiter.reject(new Error(reason ?? "Codex app-server disconnected"));
      }
      this.activeTurnWaiters.clear();
      if (!this.child) {
        this.markExited(null, null);
      }
    });

    if (this.child) {
      this.child.once("exit", (code, signal) => {
        this.transport.close(`Codex exited (code=${String(code)}, signal=${String(signal)})`);
        this.markExited(code, signal);
      });
    }
  }

  get isAlive(): boolean {
    return !this.exited && !this.transport.isClosed;
  }

  get capabilities(): AcpAgentCapabilities | null {
    return this._capabilities;
  }

  get models(): readonly CliAgentModelInfo[] {
    return this.cachedModels;
  }

  get defaultModel(): string | undefined {
    return this.cachedDefaultModel;
  }

  onUpdate(listener: AcpUpdateListener): () => void {
    this.updateListeners.add(listener);
    return () => {
      this.updateListeners.delete(listener);
    };
  }

  setPermissionHandler(
    handler: AcpPermissionHandler | null,
    sessionId?: string,
  ): void {
    if (sessionId) {
      if (handler) this.sessionPermissionHandlers.set(sessionId, handler);
      else this.sessionPermissionHandlers.delete(sessionId);
      return;
    }
    this.defaultPermissionHandler = handler;
  }

  setUserInputHandler(
    handler: AcpUserInputHandler | null,
    sessionId?: string,
  ): void {
    if (sessionId) {
      if (handler) this.sessionUserInputHandlers.set(sessionId, handler);
      else this.sessionUserInputHandlers.delete(sessionId);
      return;
    }
    this.defaultUserInputHandler = handler;
  }

  onExit(
    listener: (info: { code: number | null; signal: string | null }) => void,
  ): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async initialize(timeoutMs = 10_000): Promise<AcpInitializeResult> {
    const raw = await this.transport.request<unknown>(
      "initialize",
      {
        clientInfo: {
          name: "larry-agent",
          title: "Larry Agent",
          version: this.clientVersion,
        },
        capabilities: {
          experimentalApi: true,
        },
      },
      { timeoutMs },
    );
    this.transport.notify("initialized", {});

    const rec = isRecord(raw) ? raw : {};
    const capabilities: AcpAgentCapabilities = {
      loadSession: true,
      mcpCapabilities: { http: true, sse: false },
      promptCapabilities: { image: true, audio: false, embeddedContext: false },
      sessionCapabilities: { list: true, resume: true, load: true, fork: true },
      raw: rec as JsonObject,
    };
    this._capabilities = capabilities;

    // Fetch models and auth status in parallel (best-effort)
    const [modelsRes, accountRes] = await Promise.allSettled([
      this.transport.request<unknown>("model/list", { limit: 30 }, { timeoutMs: 5_000 }),
      this.transport.request<unknown>("account/read", {}, { timeoutMs: 5_000 }),
    ]);

    if (modelsRes.status === "fulfilled" && isRecord(modelsRes.value)) {
      const data = Array.isArray(modelsRes.value.data) ? modelsRes.value.data : [];
      const parsed: CliAgentModelInfo[] = [];
      for (const item of data) {
        if (!isRecord(item) || item.hidden === true) continue;
        const id = str(item.model) ?? str(item.id);
        if (!id) continue;
        const isDefault = item.isDefault === true;
        const supportedRaw = Array.isArray(item.supportedReasoningEfforts)
          ? item.supportedReasoningEfforts
          : [];
        const levelSet = new Set<ReasoningLevelId>();
        for (const entry of supportedRaw) {
          const rawEffort = isRecord(entry) ? entry.reasoningEffort : entry;
          const lvl = normalizeAcpEffortLevel(rawEffort);
          if (lvl) levelSet.add(lvl);
        }
        const reasoningLevels = REASONING_LEVEL_ORDER.filter((lvl) => levelSet.has(lvl));
        const rawDefault = normalizeAcpEffortLevel(item.defaultReasoningEffort);
        const defaultReasoningEffort =
          rawDefault && reasoningLevels.includes(rawDefault)
            ? rawDefault
            : reasoningLevels.includes("medium")
              ? "medium"
              : reasoningLevels[0];

        parsed.push({
          id,
          label: str(item.displayName) ?? id,
          ...(isDefault ? { isDefault: true } : {}),
          reasoningLevels,
          ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
        });
        if (isDefault && !this.cachedDefaultModel) {
          this.cachedDefaultModel = id;
        }
      }
      if (parsed.length > 0) {
        this.cachedModels = parsed;
        if (!this.cachedDefaultModel) this.cachedDefaultModel = parsed[0]!.id;
      }
    }

    const requiresAuth =
      accountRes.status === "fulfilled" &&
      isRecord(accountRes.value) &&
      accountRes.value.requiresOpenaiAuth === true &&
      !isRecord(accountRes.value.account);

    const result: AcpInitializeResult = {
      protocolVersion: 1,
      agentCapabilities: capabilities,
      agentInfo: {
        name: "codex-app-server",
        ...(str(rec.userAgent) ? { version: str(rec.userAgent)! } : {}),
      },
      ...(requiresAuth
        ? {
            authMethods: [
              {
                id: "codex_login",
                name: "Codex Login",
                description: "Run `codex login` to sign in.",
              },
            ],
          }
        : {}),
      raw: rec as JsonObject,
    };
    return result;
  }

  hasLoadedSession(sessionId: string): boolean {
    return this.isAlive && this.loadedThreads.has(sessionId);
  }

  async newSession(params: AcpSessionNewParams): Promise<AcpSessionNewResult> {
    const configOverrides = buildCodexMcpConfig(params.mcpServers ?? []);
    const approvalPolicy = params.fullPermissions ? "never" : "on-request";
    const sandbox = params.fullPermissions ? "danger-full-access" : "workspace-write";

    const raw = await this.transport.request<unknown>(
      "thread/start",
      {
        cwd: params.cwd,
        approvalPolicy,
        sandbox,
        ...(params.model ? { model: params.model } : {}),
        ...(Object.keys(configOverrides).length > 0 ? { config: configOverrides } : {}),
      },
      { timeoutMs: 25_000 },
    );

    const rec = isRecord(raw) ? raw : {};
    const thread = isRecord(rec.thread) ? rec.thread : rec;
    const threadId = str(thread.id) ?? str(rec.threadId);
    if (!threadId) {
      throw new Error("Codex thread/start did not return a thread id");
    }

    const chosenModel = params.model ?? str(rec.model) ?? this.cachedDefaultModel;
    this.loadedThreads.add(threadId);
    if (chosenModel) this.sessionModels.set(threadId, chosenModel);
    if (params.reasoningEffort) {
      this.sessionEfforts.set(threadId, params.reasoningEffort);
    }

    return {
      sessionId: threadId,
      models: this.cachedModels,
      modes: [
        { id: "agent", label: "Auto" },
        { id: "plan", label: "Plan" },
        { id: "ask", label: "Ask" },
      ],
      ...(chosenModel ? { currentModelId: chosenModel } : {}),
      currentModeId: params.mode ?? "agent",
    };
  }

  async listSessions(params?: { cwd?: string; cursor?: string }): Promise<AcpSessionListResult> {
    const raw = await this.transport.request<unknown>(
      "thread/list",
      {
        limit: 50,
        ...(params?.cursor ? { cursor: params.cursor } : {}),
        ...(params?.cwd ? { cwd: params.cwd } : {}),
      },
      { timeoutMs: 15_000 },
    );
    const rec = isRecord(raw) ? raw : {};
    const items = Array.isArray(rec.data)
      ? rec.data
      : Array.isArray(rec.threads)
        ? rec.threads
        : [];
    const filterKey = params?.cwd ? normalizePathForCompare(params.cwd) : "";
    const sessions: AcpRemoteSessionInfo[] = [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      const sessionId = str(item.id) ?? str(item.threadId);
      if (!sessionId) continue;
      const cwd = str(item.cwd) ?? params?.cwd ?? "";
      if (filterKey && cwd && normalizePathForCompare(cwd) !== filterKey) {
        continue;
      }
      const title = str(item.name) ?? str(item.title) ?? str(item.preview);
      const updatedAt = parseCodexTimestampMs(
        item.updatedAt ?? item.updated_at ?? item.createdAt ?? item.created_at,
      );
      sessions.push({
        sessionId,
        cwd,
        ...(title ? { title } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      });
    }
    const nextCursor = str(rec.nextCursor) ?? str(rec.next_cursor);
    return {
      sessions,
      ...(nextCursor ? { nextCursor } : {}),
    };
  }

  async resumeSession(
    sessionId: string,
    cwd: string,
    mcpServers: AcpMcpServerConfig[] = [],
  ): Promise<void> {
    await this.loadSession(sessionId, cwd, mcpServers, { replayHistory: false });
  }

  async forkSession(
    sessionId: string,
    cwd: string,
    mcpServers: AcpMcpServerConfig[] = [],
  ): Promise<{ sessionId: string }> {
    const configOverrides = buildCodexMcpConfig(mcpServers);
    const raw = await this.transport.request<unknown>(
      "thread/fork",
      {
        threadId: sessionId,
        cwd,
        ...(Object.keys(configOverrides).length > 0 ? { config: configOverrides } : {}),
      },
      { timeoutMs: 20_000 },
    );
    const rec = isRecord(raw) ? raw : {};
    const thread = isRecord(rec.thread) ? rec.thread : rec;
    const forkedId = str(thread.id) ?? str(rec.threadId);
    if (!forkedId) {
      throw new Error("Codex thread/fork did not return a thread id");
    }
    this.loadedThreads.add(forkedId);
    const model = str(rec.model) ?? this.sessionModels.get(sessionId);
    if (model) this.sessionModels.set(forkedId, model);
    return { sessionId: forkedId };
  }

  async steer(
    sessionId: string,
    prompt: AcpPromptContentBlock[],
  ): Promise<boolean> {
    if (!this.isAlive) return false;
    const waiter = this.activeTurnWaiters.get(sessionId);
    if (!waiter) return false;
    try {
      await this.transport.request(
        "turn/steer",
        {
          threadId: sessionId,
          ...(waiter.turnId ? { expectedTurnId: waiter.turnId } : {}),
          input: toCodexInputItems(prompt),
        },
        { timeoutMs: 8_000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    this.loadedThreads.delete(sessionId);
    this.sessionModels.delete(sessionId);
    this.sessionEfforts.delete(sessionId);
    this.sessionCollaborationModes.delete(sessionId);
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers: AcpMcpServerConfig[] = [],
    options?: { replayHistory?: boolean },
  ): Promise<void> {
    const configOverrides = buildCodexMcpConfig(mcpServers);
    const raw = await this.transport.request<unknown>(
      "thread/resume",
      {
        threadId: sessionId,
        cwd,
        ...(Object.keys(configOverrides).length > 0 ? { config: configOverrides } : {}),
      },
      { timeoutMs: 20_000 },
    );
    const rec = isRecord(raw) ? raw : {};
    this.loadedThreads.add(sessionId);
    const resumedModel = str(rec.model);
    if (resumedModel && !this.sessionModels.has(sessionId)) {
      this.sessionModels.set(sessionId, resumedModel);
    }
    const collab = isRecord(rec.collaborationMode) ? rec.collaborationMode : null;
    const collabMode = collab ? str(collab.mode) : undefined;
    if (collabMode === "plan" || collabMode === "default") {
      this.sessionCollaborationModes.set(sessionId, collabMode);
    }
    if (options?.replayHistory) {
      this.replayThreadResumeHistory(sessionId, rec);
    }
  }

  private replayThreadResumeHistory(
    sessionId: string,
    rec: Record<string, unknown>,
  ): void {
    const thread = isRecord(rec.thread) ? rec.thread : rec;
    const title = str(thread.name) ?? str(thread.title) ?? str(thread.preview);
    if (title) {
      this.emitUpdate({ kind: "session_info_update", sessionId, title });
    }
    const turns = Array.isArray(thread.turns) ? thread.turns : [];
    for (const turn of turns) {
      if (!isRecord(turn)) continue;
      const items = Array.isArray(turn.items) ? turn.items : [];
      for (const item of items) {
        if (!isRecord(item)) continue;
        const itemType = str(item.type) ?? "";
        if (itemType === "userMessage") {
          const content = Array.isArray(item.content) ? item.content : [];
          const parts: string[] = [];
          const attachments: AcpMediaAttachment[] = [];
          for (const c of content) {
            if (!isRecord(c)) continue;
            if (typeof c.text === "string" && c.text) {
              parts.push(c.text);
            } else if (c.type === "image" && str(c.url)) {
              const url = str(c.url)!;
              const mimeType = url.startsWith("data:")
                ? inferImageMimeFromBase64(url)
                : inferImageMimeFromPath(url) ?? "image/png";
              attachments.push({ kind: "image", uri: url, mimeType });
            } else if (c.type === "localImage" && str(c.path)) {
              const imgPath = str(c.path)!;
              attachments.push({
                kind: "image",
                uri: localPathToFileUri(imgPath),
                mimeType: inferImageMimeFromPath(imgPath) ?? "image/png",
                name: basename(imgPath.replace(/\\/g, "/")),
              });
            } else if (str(c.type)) {
              extractContentBlockItem(c, parts, attachments);
            }
          }
          const text = parts.join("\n") || (typeof item.text === "string" ? item.text : "");
          if (text || attachments.length > 0) {
            this.emitUpdate({
              kind: "user_message_chunk",
              sessionId,
              text,
              ...(attachments.length > 0 ? { attachments } : {}),
            });
          }
          continue;
        }
        if (itemType === "agentMessage") {
          const textParts: string[] = [];
          const attachments: AcpMediaAttachment[] = [];
          if (Array.isArray(item.content)) {
            for (const c of item.content) {
              if (!isRecord(c)) continue;
              if (c.type === "image" && str(c.url)) {
                const url = str(c.url)!;
                const mimeType = url.startsWith("data:")
                  ? inferImageMimeFromBase64(url)
                  : inferImageMimeFromPath(url) ?? "image/png";
                attachments.push({ kind: "image", uri: url, mimeType });
              } else if (str(c.type)) {
                extractContentBlockItem(c, textParts, attachments);
              } else if (typeof c.text === "string" && c.text) {
                textParts.push(c.text);
              }
            }
          }
          const text =
            typeof item.text === "string" ? item.text : textParts.join("\n");
          if (text || attachments.length > 0) {
            this.emitUpdate({
              kind: "message_chunk",
              sessionId,
              text,
              ...(attachments.length > 0 ? { attachments } : {}),
            });
          }
          continue;
        }
        if (itemType === "reasoning") {
          const summary = Array.isArray(item.summary)
            ? item.summary.filter((s): s is string => typeof s === "string").join("\n")
            : typeof item.text === "string"
              ? item.text
              : "";
          if (summary) {
            this.emitUpdate({ kind: "thought_chunk", sessionId, text: summary });
          }
          continue;
        }
        if (
          itemType === "commandExecution" ||
          itemType === "fileChange" ||
          itemType === "mcpToolCall" ||
          itemType === "imageGeneration" ||
          itemType === "imageView"
        ) {
          this.handleNotification({
            method: "item/completed",
            params: { threadId: sessionId, item },
          });
        }
      }
    }
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    this.sessionModels.set(sessionId, modelId);
  }

  async setMode(_sessionId: string, _modeId: string): Promise<void> {
    // Applied per turn via approvalPolicy / sandbox / collaboration mode.
  }

  async setReasoningEffort(
    sessionId: string,
    effort: ReasoningLevelId,
  ): Promise<void> {
    this.sessionEfforts.set(sessionId, effort);
  }

  async prompt(params: AcpPromptParams, signal?: AbortSignal): Promise<AcpPromptResult> {
    const threadId = params.sessionId;
    const model = params.model ?? this.sessionModels.get(threadId) ?? this.cachedDefaultModel;
    const effort = params.reasoningEffort ?? this.sessionEfforts.get(threadId);
    const wireEffort = effort === "off" ? "none" : effort;
    const approvalPolicy = params.fullPermissions ? "never" : "on-request";
    const sandboxPolicy =
      params.mode === "ask"
        ? { type: "readOnly" }
        : params.fullPermissions
          ? { type: "dangerFullAccess" }
          : undefined;

    // Codex Plan mode uses `turn/start.collaborationMode` (unlocked via `experimentalApi: true`).
    // Send `mode: "plan"` when entering/staying in Plan mode, and `mode: "default"` when
    // switching back out of Plan mode on the same thread.
    const prevCollabMode = this.sessionCollaborationModes.get(threadId);
    let collaborationMode:
      | {
          mode: "plan" | "default";
          settings: {
            model: string;
            reasoning_effort?: string | null;
            developer_instructions: null;
          };
        }
      | undefined;
    if (model) {
      if (params.mode === "plan") {
        collaborationMode = {
          mode: "plan",
          settings: {
            model,
            ...(wireEffort ? { reasoning_effort: wireEffort } : {}),
            developer_instructions: null,
          },
        };
      } else if (prevCollabMode === "plan") {
        collaborationMode = {
          mode: "default",
          settings: {
            model,
            ...(wireEffort ? { reasoning_effort: wireEffort } : {}),
            developer_instructions: null,
          },
        };
      }
    }

    const inputItems = toCodexInputItems(params.prompt);

    const completion = new Promise<AcpPromptResult>((resolve, reject) => {
      this.activeTurnWaiters.set(threadId, { threadId, resolve, reject });
    });

    const onAbort = () => {
      void this.cancel(threadId);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const startRes = await this.transport.request<unknown>(
        "turn/start",
        {
          threadId,
          input: inputItems,
          approvalPolicy,
          ...(model ? { model } : {}),
          ...(wireEffort ? { effort: wireEffort } : {}),
          ...(sandboxPolicy ? { sandboxPolicy } : {}),
          ...(collaborationMode ? { collaborationMode } : {}),
        },
        { timeoutMs: 30_000 },
      );
      if (collaborationMode) {
        this.sessionCollaborationModes.set(threadId, collaborationMode.mode);
      }
      const rec = isRecord(startRes) ? startRes : {};
      const turn = isRecord(rec.turn) ? rec.turn : rec;
      const turnId = str(turn.id);
      const waiter = this.activeTurnWaiters.get(threadId);
      if (waiter && turnId) waiter.turnId = turnId;

      return await completion;
    } catch (err) {
      this.activeTurnWaiters.delete(threadId);
      throw err;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    if (!this.isAlive) return;
    const waiter = this.activeTurnWaiters.get(sessionId);
    try {
      await this.transport.request(
        "turn/interrupt",
        {
          threadId: sessionId,
          ...(waiter?.turnId ? { turnId: waiter.turnId } : {}),
        },
        { timeoutMs: 5_000 },
      );
    } catch {
      // Best-effort interrupt.
    }
  }

  async close(): Promise<void> {
    this.transport.close("Codex app-server client closed");
    if (this.child) {
      await killProcessTree(this.child);
    }
    this.markExited(this.child?.exitCode ?? null, null);
  }

  private emitUpdate(update: AcpNormalizedUpdate): void {
    for (const listener of this.updateListeners) {
      try {
        listener(update);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  private handleNotification(n: IncomingNotification): void {
    const p = isRecord(n.params) ? n.params : {};
    const sessionId = str(p.threadId) ?? str(p.thread_id) ?? "";

    if (n.method === "item/agentMessage/delta") {
      const delta = typeof p.delta === "string" ? p.delta : "";
      if (delta) this.emitUpdate({ kind: "message_chunk", sessionId, text: delta });
      return;
    }

    if (
      n.method === "item/reasoning/textDelta" ||
      n.method === "item/reasoning/summaryTextDelta"
    ) {
      const delta = typeof p.delta === "string" ? p.delta : "";
      if (delta) this.emitUpdate({ kind: "thought_chunk", sessionId, text: delta });
      return;
    }

    if (n.method === "item/started" || n.method === "item/completed") {
      const item = isRecord(p.item) ? p.item : null;
      if (!item) return;
      const itemType = str(item.type) ?? "";
      const itemId = str(item.id);
      if (!itemId) return;

      if (itemType === "commandExecution") {
        const command = str(item.command) ?? "run_shell";
        const status = n.method === "item/started"
          ? "in_progress"
          : str(item.status) === "failed"
            ? "failed"
            : str(item.status) === "declined"
              ? "cancelled"
              : "completed";
        const update: AcpNormalizedUpdate = {
          kind: n.method === "item/started" ? "tool_call" : "tool_call_update",
          sessionId,
          toolCallId: itemId,
          title: command,
          toolKind: "execute",
          status,
          rawInput: { command },
          ...(typeof item.aggregatedOutput === "string"
            ? { textOutput: item.aggregatedOutput }
            : {}),
        };
        this.emitUpdate(update);
        return;
      }

      if (itemType === "fileChange") {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const diffs: AcpToolCallDiff[] = [];
        for (const ch of changes) {
          if (!isRecord(ch)) continue;
          const filePath = str(ch.path);
          if (!filePath) continue;
          diffs.push({
            path: filePath,
            oldText: typeof ch.oldText === "string" ? ch.oldText : null,
            newText: typeof ch.diff === "string" ? ch.diff : typeof ch.newText === "string" ? ch.newText : null,
          });
        }
        const status = n.method === "item/started"
          ? "in_progress"
          : str(item.status) === "failed"
            ? "failed"
            : str(item.status) === "declined"
              ? "cancelled"
              : "completed";
        const title = diffs[0]?.path ? `Edit ${diffs[0].path}` : "Edit files";
        this.emitUpdate({
          kind: n.method === "item/started" ? "tool_call" : "tool_call_update",
          sessionId,
          toolCallId: itemId,
          title,
          toolKind: "edit",
          status,
          ...(diffs.length > 0 ? { diffs } : {}),
        });
        return;
      }

      if (itemType === "imageGeneration") {
        const rawStatus = str(item.status)?.toLowerCase() ?? "";
        const status =
          n.method === "item/started"
            ? "in_progress"
            : rawStatus === "failed" || rawStatus === "error" || item.failure
              ? "failed"
              : rawStatus === "declined" || rawStatus === "cancelled" || rawStatus === "canceled"
                ? "cancelled"
                : "completed";
        const savedPath = str(item.savedPath);
        const revisedPrompt = str(item.revisedPrompt);
        const rawResult = str(item.result);
        const rawInput: JsonObject = {
          ...(revisedPrompt ? { prompt: revisedPrompt } : {}),
          ...(savedPath ? { path: savedPath } : {}),
        };
        const attachments: AcpMediaAttachment[] = [];
        if (savedPath) {
          attachments.push({
            kind: "image",
            uri: localPathToFileUri(savedPath),
            mimeType: inferImageMimeFromPath(savedPath) ?? "image/png",
            name: basename(savedPath.replace(/\\/g, "/")),
          });
        } else if (rawResult && status === "completed") {
          const mimeType = inferImageMimeFromBase64(rawResult);
          const uri = rawResult.startsWith("data:")
            ? rawResult
            : `data:${mimeType};base64,${rawResult}`;
          const base64Len = rawResult.startsWith("data:")
            ? Math.max(0, rawResult.length - rawResult.indexOf(",") - 1)
            : rawResult.length;
          attachments.push({
            kind: "image",
            uri,
            mimeType,
            name: `generated-image.${imageExtensionForMime(mimeType)}`,
            ...(base64Len > 0 ? { sizeBytes: Math.floor((base64Len * 3) / 4) } : {}),
          });
        }
        const failureText =
          status === "failed" && item.failure !== undefined && item.failure !== null
            ? typeof item.failure === "string"
              ? item.failure
              : JSON.stringify(item.failure)
            : undefined;
        this.emitUpdate({
          kind: n.method === "item/started" ? "tool_call" : "tool_call_update",
          sessionId,
          toolCallId: itemId,
          title: "generate_image",
          toolKind: "image_gen",
          status,
          ...(Object.keys(rawInput).length > 0 ? { rawInput } : {}),
          ...(savedPath ? { locations: [{ path: savedPath }] } : {}),
          ...(failureText ? { textOutput: failureText } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
        });
        return;
      }

      if (itemType === "imageView") {
        const imgPath = str(item.path);
        const status = n.method === "item/started" ? "in_progress" : "completed";
        const attachments: AcpMediaAttachment[] = imgPath
          ? [
              {
                kind: "image",
                uri: localPathToFileUri(imgPath),
                mimeType: inferImageMimeFromPath(imgPath) ?? "image/png",
                name: basename(imgPath.replace(/\\/g, "/")),
              },
            ]
          : [];
        this.emitUpdate({
          kind: n.method === "item/started" ? "tool_call" : "tool_call_update",
          sessionId,
          toolCallId: itemId,
          title: "display_image",
          toolKind: "image_view",
          status,
          ...(imgPath ? { rawInput: { path: imgPath }, locations: [{ path: imgPath }] } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
        });
        return;
      }

      if (itemType === "mcpToolCall") {
        const toolName = str(item.tool) ?? str(item.name) ?? "mcp_tool";
        const status = n.method === "item/started"
          ? "in_progress"
          : str(item.status) === "failed"
            ? "failed"
            : "completed";
        const textParts: string[] = [];
        const attachments: AcpMediaAttachment[] = [];
        if (isRecord(item.result)) {
          if (Array.isArray(item.result.content)) {
            for (const c of item.result.content) {
              if (!isRecord(c)) continue;
              extractContentBlockItem(c, textParts, attachments);
            }
          }
          appendUniqueAttachments(
            attachments,
            extractImageAttachmentsFromRawOutput(item.result, {
              toolTitle: toolName,
              toolKind: "mcp",
              extractContentBlock: extractContentBlockItem,
            }),
          );
        }
        if (status === "failed" && item.error !== undefined && item.error !== null) {
          const errText = isRecord(item.error)
            ? str(item.error.message) ?? JSON.stringify(item.error)
            : typeof item.error === "string"
              ? item.error
              : JSON.stringify(item.error);
          if (errText) textParts.push(errText);
        }
        this.emitUpdate({
          kind: n.method === "item/started" ? "tool_call" : "tool_call_update",
          sessionId,
          toolCallId: itemId,
          title: toolName,
          toolKind: "mcp",
          status,
          ...(item.arguments !== undefined ? { rawInput: item.arguments as JsonObject } : {}),
          ...(item.result !== undefined ? { rawOutput: item.result as JsonValue } : {}),
          ...(textParts.length > 0 ? { textOutput: textParts.join("\n") } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
        });
        return;
      }
      return;
    }

    if (n.method === "item/commandExecution/outputDelta") {
      const itemId = str(p.itemId) ?? str(p.item_id);
      const delta = typeof p.delta === "string" ? p.delta : "";
      if (itemId && delta) {
        this.emitUpdate({
          kind: "tool_call_update",
          sessionId,
          toolCallId: itemId,
          status: "in_progress",
          textOutput: delta,
        });
      }
      return;
    }

    if (n.method === "turn/plan/updated") {
      const rawPlan = Array.isArray(p.plan) ? p.plan : [];
      const entries = rawPlan
        .filter(isRecord)
        .map((e) => ({
          content: str(e.step) ?? str(e.content) ?? str(e.title) ?? "",
          status: str(e.status) ?? "pending",
        }))
        .filter((e) => e.content.length > 0);
      if (entries.length > 0) {
        this.emitUpdate({ kind: "plan", sessionId, entries });
      }
      return;
    }

    if (n.method === "thread/name/updated") {
      const title = str(p.threadName) ?? str(p.name) ?? str(p.title);
      if (title) {
        this.emitUpdate({ kind: "session_info_update", sessionId, title });
      }
      return;
    }

    if (n.method === "thread/tokenUsage/updated") {
      const usage = isRecord(p.tokenUsage) ? p.tokenUsage : null;
      if (!usage) return;
      const last = isRecord(usage.last) ? usage.last : null;
      if (!last) return;
      const totalTokens =
        typeof last.totalTokens === "number" && Number.isFinite(last.totalTokens)
          ? Math.max(0, last.totalTokens)
          : undefined;
      const inputTokens =
        typeof last.inputTokens === "number" && Number.isFinite(last.inputTokens)
          ? Math.max(0, last.inputTokens)
          : undefined;
      const outputTokens =
        typeof last.outputTokens === "number" && Number.isFinite(last.outputTokens)
          ? Math.max(0, last.outputTokens)
          : undefined;
      const cachedTokens =
        typeof last.cachedInputTokens === "number" && Number.isFinite(last.cachedInputTokens)
          ? Math.max(0, last.cachedInputTokens)
          : undefined;
      const limitTokens =
        typeof usage.modelContextWindow === "number" &&
        Number.isFinite(usage.modelContextWindow) &&
        usage.modelContextWindow > 0
          ? usage.modelContextWindow
          : undefined;
      const usedTokens =
        totalTokens ??
        (inputTokens !== undefined ? inputTokens + (outputTokens ?? 0) : undefined);
      if (usedTokens === undefined && limitTokens === undefined) return;
      this.emitUpdate({
        kind: "context_usage",
        sessionId,
        usedTokens: usedTokens ?? 0,
        ...(limitTokens !== undefined ? { limitTokens } : {}),
        ...(cachedTokens !== undefined ? { cachedTokens } : {}),
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
      });
      return;
    }

    if (n.method === "turn/completed") {
      const turn = isRecord(p.turn) ? p.turn : p;
      const waiter = this.activeTurnWaiters.get(sessionId);
      if (!waiter) return;
      this.activeTurnWaiters.delete(sessionId);
      const status = str(turn.status) ?? "completed";
      if (status === "failed") {
        const errMsg =
          (isRecord(turn.error) ? str(turn.error.message) : undefined) ??
          "Codex turn failed";
        waiter.reject(new Error(errMsg));
      } else {
        waiter.resolve({
          stopReason: status === "interrupted" ? "cancelled" : "end_turn",
        });
      }
    }
  }

  private async handleReverseRequest(req: IncomingRequest): Promise<unknown> {
    if (
      req.method === "item/commandExecution/requestApproval" ||
      req.method === "item/fileChange/requestApproval"
    ) {
      const p = isRecord(req.params) ? req.params : {};
      const sessionId = str(p.threadId) ?? "";
      const toolCallId = str(p.itemId) ?? `codex-apr-${Date.now()}`;
      const isCmd = req.method === "item/commandExecution/requestApproval";
      const command = isCmd
        ? str(p.command) ??
          (Array.isArray(p.parsedCmd) ? p.parsedCmd.join(" ") : undefined)
        : undefined;
      const permReq: AcpPermissionRequest = {
        sessionId,
        toolCallId,
        title: isCmd ? "run_shell" : "apply_patch",
        toolKind: isCmd ? "execute" : "edit",
        rawInput: (isCmd
          ? { command: command ?? "", ...(str(p.cwd) ? { cwd: str(p.cwd)! } : {}) }
          : { reason: str(p.reason) ?? "Modify workspace files" }) as JsonObject,
        ...(command ? { command } : {}),
        options: [
          { optionId: "accept", name: "Allow", kind: "allow_once" },
          { optionId: "decline", name: "Deny", kind: "reject_once" },
        ],
      };

      const handler =
        (sessionId ? this.sessionPermissionHandlers.get(sessionId) : undefined) ??
        this.defaultPermissionHandler;
      if (!handler) {
        return { decision: "decline" };
      }
      const decision: AcpPermissionDecision = await handler(permReq);
      if (decision.outcome === "cancelled") {
        return { decision: "cancel" };
      }
      return {
        decision:
          decision.optionId === "accept" || decision.optionId === "allow_once" || decision.optionId === "allow_always"
            ? "accept"
            : "decline",
      };
    }

    if (
      req.method === "item/tool/requestUserInput" ||
      req.method === "tool/requestUserInput" ||
      req.method === "requestUserInput"
    ) {
      const p = isRecord(req.params) ? req.params : {};
      const sessionId = str(p.threadId) ?? "";
      const baseToolCallId = str(p.itemId) ?? str(p.callId) ?? `codex-ask-${Date.now()}`;
      const handler =
        (sessionId ? this.sessionUserInputHandlers.get(sessionId) : undefined) ??
        this.defaultUserInputHandler;
      const rawQuestions = Array.isArray(p.questions) ? p.questions.filter(isRecord) : [];
      if (!handler || rawQuestions.length === 0) {
        return { answers: {} };
      }

      const answers: Record<string, { answers: string[] }> = {};
      for (let i = 0; i < rawQuestions.length; i += 1) {
        const q = rawQuestions[i]!;
        const qId = str(q.id) ?? `q-${i}`;
        const question = str(q.question) ?? str(q.header) ?? "Please provide input";
        const detail = str(q.header) && str(q.question) ? str(q.header) : undefined;
        const rawOpts = Array.isArray(q.options) ? q.options.filter(isRecord) : [];
        const options: AcpUserInputOption[] = rawOpts
          .map((o) => ({
            label: str(o.label) ?? "",
            ...(str(o.description) ? { description: str(o.description)! } : {}),
          }))
          .filter((o) => o.label.length > 0);
        const allowCustom = q.isOther !== false;
        const allowMultiple = q.multiSelect === true;

        const reply = await handler({
          sessionId,
          toolCallId: rawQuestions.length === 1 ? baseToolCallId : `${baseToolCallId}:${qId}`,
          question,
          ...(detail ? { detail } : {}),
          options,
          allowCustom,
          allowMultiple,
        });
        const list: string[] = [];
        if (reply.answered) {
          for (const sel of reply.selectedOptions) {
            if (sel.trim()) list.push(sel.trim());
          }
          if (reply.customText?.trim()) {
            list.push(reply.customText.trim());
          }
        }
        answers[qId] = { answers: list };
      }
      return { answers };
    }

    throw new Error(`Unsupported Codex app-server request: ${req.method}`);
  }

  private markExited(code: number | null, signal: string | null): void {
    if (this.exited) return;
    this.exited = true;
    this.loadedThreads.clear();
    for (const listener of this.exitListeners) {
      try {
        listener({ code, signal });
      } catch {
        // Ignore.
      }
    }
  }
}

function buildCodexMcpConfig(
  servers: readonly AcpMcpServerConfig[],
): Record<string, unknown> {
  if (servers.length === 0) return {};
  const mcpServers: Record<string, unknown> = {};
  for (const srv of servers) {
    const safeName = srv.name.replace(/[^a-zA-Z0-9_-]/g, "_");
    if (srv.type === "http") {
      const headers: Record<string, string> = {};
      for (const h of srv.headers ?? []) headers[h.name] = h.value;
      mcpServers[safeName] = {
        url: srv.url,
        ...(Object.keys(headers).length > 0 ? { http_headers: headers } : {}),
      };
    } else {
      const env: Record<string, string> = {};
      for (const e of srv.env ?? []) env[e.name] = e.value;
      mcpServers[safeName] = {
        command: srv.command,
        args: srv.args,
        ...(Object.keys(env).length > 0 ? { env } : {}),
      };
    }
  }
  return { mcp_servers: mcpServers };
}
