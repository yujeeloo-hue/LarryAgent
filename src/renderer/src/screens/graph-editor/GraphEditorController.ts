import { ParamsFormView } from "./ParamsFormView.js";
import type { GraphEditorView } from "./GraphEditorView.js";
import {
  addAction,
  reorderAction,
  addIntermediateNode,
  edgeTargetForPin,
  GRAPH_NODE_END,
  GRAPH_NODE_START,
  pinNamesOfNode,
  pruneUnwiredPins,
  removeAction,
  removeNode,
  removeWire,
  updateActionParams,
  updateNodeMeta,
  wireNodeToNode,
  wiredPinNames,
  type GraphConfigJson,
} from "./graphConfigEdit.js";
import {
  dropNodeFromLayout,
  type NodeLayoutMap,
} from "./graphEditorLayout.js";
import { mergeLayoutPreservingManual } from "./graphEditorAiLayout.js";
import type {
  GraphEditorAiAskAnswer,
  GraphEditorAiAskCard,
} from "./GraphEditorAiAskCard.js";
import type { GraphEditorAiBar } from "./GraphEditorAiBar.js";
import type { GraphEditorAiTraceOverlay } from "./GraphEditorAiTraceOverlay.js";
import type { SelectedWire } from "./GraphEditorCanvas.js";
import { schemaDetails } from "./actionDetails.js";
import { showTextPromptDialog } from "../../ui/TextPromptDialogView.js";
import { DEFAULT_CUSTOM_GRAPH_COLOR } from "../../ui/taskComposer/composerAccent.js";
import type { GraphIssue } from "../../../../agent/fsm/authoring/diagnostics.js";
import { t } from "../../../../i18n/t.js";

function requireBridge(): NonNullable<Window["jellybot"]> {
  if (!window.jellybot) {
    throw new Error("Larry Agent bridge is unavailable");
  }
  return window.jellybot;
}

function actionLabel(
  type: string,
  catalog?: Array<{ type: string; title?: string }>,
): string {
  const titled = catalog?.find((e) => e.type === type)?.title?.trim();
  if (titled) return titled;
  return type.replace(/^NodeAction/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
}

function schemaDescription(schema: Record<string, unknown> | undefined): string | null {
  if (!schema) return null;
  const desc = schema.description;
  return typeof desc === "string" && desc.trim() ? desc.trim() : null;
}

function catalogDetails(entry: FsmActionCatalogEntry | undefined): string | null {
  return schemaDetails(entry?.paramsSchema as Record<string, unknown> | undefined);
}

function collectRouteEventOptions(
  actions: Array<{ type: string; params?: Record<string, unknown> }>,
  catalog: FsmActionCatalogEntry[],
): string[] {
  const events = new Set<string>(["stay", "leave"]);
  for (const action of actions) {
    const entry = catalog.find((e) => e.type === action.type);
    const declared = entry?.paramsSchema?.["x-emitsRouteEvents"];
    if (Array.isArray(declared)) {
      for (const raw of declared) {
        if (typeof raw === "string" && raw.trim()) events.add(raw.trim());
      }
    }
    const guide = action.params?.routeGuide;
    if (!Array.isArray(guide)) continue;
    for (const row of guide) {
      if (!row || typeof row !== "object" || Array.isArray(row)) continue;
      const routeTo = (row as { routeTo?: unknown }).routeTo;
      if (typeof routeTo === "string" && routeTo.trim()) {
        events.add(routeTo.trim());
      }
    }
  }
  return [...events].sort((a, b) => a.localeCompare(b));
}

export type GraphEditorControllerOptions = {
  graphId: string;
  onBack: () => void;
};

type AiUndoSnapshot = {
  record: FsmGraphLibraryRecord;
  dirty: boolean;
  addedNodes: Set<string>;
  addedEdges: Set<string>;
  issueNodes: Set<string>;
};

function createEditorSessionId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `graph-editor-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatAiDiffSummary(diff: FsmEditorAiDiff): string {
  const parts: string[] = [];
  if (diff.netNodes !== 0) {
    const abs = Math.abs(diff.netNodes);
    parts.push(`${diff.netNodes > 0 ? "+" : ""}${diff.netNodes} ${abs === 1 ? "node" : "nodes"}`);
  } else if (diff.addedNodeIds.length > 0 || diff.removedNodeIds.length > 0) {
    const changed = diff.addedNodeIds.length + diff.removedNodeIds.length;
    parts.push(`${changed} ${changed === 1 ? "node" : "nodes"} replaced`);
  }
  if (diff.netEdges !== 0) {
    const abs = Math.abs(diff.netEdges);
    parts.push(`${diff.netEdges > 0 ? "+" : ""}${diff.netEdges} ${abs === 1 ? "edge" : "edges"}`);
  } else if (diff.addedEdges.length > 0 || diff.removedEdges.length > 0) {
    const changed = diff.addedEdges.length + diff.removedEdges.length;
    parts.push(`${changed} ${changed === 1 ? "edge" : "edges"} updated`);
  }
  return parts.join(", ");
}

function formatErrorMessage(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")
    .split(/\r?\n/)[0]
    ?.replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return fallback;
  return cleaned.length > 120 ? `${cleaned.slice(0, 117).trimEnd()}...` : cleaned;
}

export class GraphEditorController {
  private destroyed = false;
  private record: FsmGraphLibraryRecord | null = null;
  private selectedNodeId: string | null = null;
  private selectedWire: SelectedWire | null = null;
  private selectedActionIndex: number | null = null;
  private actionOverlayOpen = false;
  private actionCatalog: FsmActionCatalogEntry[] = [];
  private firstPaint = true;
  private saving = false;
  private dirty = false;
  private aiRunning = false;
  private readonly editorSessionId = createEditorSessionId();
  private aiBar: GraphEditorAiBar | null = null;
  private aiAskCard: GraphEditorAiAskCard | null = null;
  private aiTrace: GraphEditorAiTraceOverlay | null = null;
  private aiPendingAsks: UserAskRequestPayload[] = [];
  private aiDockObserver: ResizeObserver | null = null;
  private unsubAiStream: (() => void) | null = null;
  private aiBarRequested = false;
  private aiUndoSnapshot: AiUndoSnapshot | null = null;
  private aiAddedNodes = new Set<string>();
  private aiAddedEdges = new Set<string>();
  private aiIssueNodes = new Set<string>();
  private validationRequest = 0;
  private validationTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly paramsForm = new ParamsFormView();
  private lastAutoLayout: NodeLayoutMap | undefined;

  get graphId(): string {
    return this.options.graphId;
  }

  constructor(
    private readonly view: GraphEditorView,
    private readonly options: GraphEditorControllerOptions,
  ) {
    this.view.setCallbacks({
      onBack: () => this.options.onBack(),
      onSave: () => void this.save(),
      onValidate: () => void this.validateGraph(),
      onLocateIssue: issue => this.locateIssue(issue),
      onCommit: () => void this.save(true),
      onExport: () => this.exportJson(),
      onAddNode: () => void this.promptAddNode(),
      onNodeSelect: (id) => this.selectNode(id),
      onClearSelection: () => this.clearSelection(),
      onAutoArrange: () => this.tidy(),
      onWireSelect: (fromId, toId) => this.selectWire(fromId, toId),
      onDeleteSelection: () => this.deleteSelection(),
      onWireNodes: (fromId, toId) => {
        this.selectedNodeId = null;
        this.selectedWire = { from: fromId, to: toId };
        this.selectedActionIndex = null;
        this.actionOverlayOpen = false;
        this.mutate((c) => wireNodeToNode(c, fromId, toId));
        this.view.focusShell();
      },
      onNodeLayoutChange: (layout) => {
        if (!this.record || this.aiRunning) return;
        this.record = { ...this.record, nodeLayout: layout };
        this.setDirty(true);
      },
      onMetaChange: (patch) => {
        if (!this.record || this.aiRunning) return;
        this.setDirty(true);
        if (patch.color) {
          this.syncAiAccentColor(patch.color);
        }
      },
      onEscape: () =>
        this.aiBar?.escape() === true ||
        this.aiTrace?.escape() === true ||
        this.aiAskCard?.escape() === true,
      onNodeNameChange: (name) => this.patchNodeMeta({ name }),
      onSelfLoopChange: (enabled) => this.patchNodeMeta({ selfLoop: enabled }),
      onSelectAction: (index) => {
        this.selectedActionIndex = index;
        this.actionOverlayOpen = true;
        this.renderInspectorOnly();
      },
      onCloseActionOverlay: () => {
        this.actionOverlayOpen = false;
        this.selectedActionIndex = null;
        this.renderInspectorOnly();
      },
      onAddAction: (type) => {
        if (!this.selectedNodeId) return;
        const nodeId = this.selectedNodeId;
        this.mutate((c) => addAction(c, nodeId, type), undefined, {
          after: () => {
            const node = this.record?.config.nodes.find((n) => n.id === nodeId);
            const len = node?.actions?.length ?? 0;
            this.selectedActionIndex = len > 0 ? len - 1 : null;
          },
        });
      },
      onRemoveAction: (index) => {
        if (!this.selectedNodeId) return;
        this.mutate((c) => removeAction(c, this.selectedNodeId!, index));
        if (this.selectedActionIndex === index) {
          this.selectedActionIndex = null;
        } else if (
          this.selectedActionIndex !== null &&
          this.selectedActionIndex > index
        ) {
          this.selectedActionIndex -= 1;
        }
      },
      onReorderAction: (from, to) => {
        if (!this.selectedNodeId || from === to) return;
        const nodeId = this.selectedNodeId;
        this.mutate((c) => reorderAction(c, nodeId, from, to), undefined, {
          after: () => {
            const sel = this.selectedActionIndex;
            if (sel === null) return;
            if (sel === from) this.selectedActionIndex = to;
            else if (from < to && sel > from && sel <= to)
              this.selectedActionIndex = sel - 1;
            else if (from > to && sel >= to && sel < from)
              this.selectedActionIndex = sel + 1;
          },
        });
      },
      onRemoveNode: () => {
        if (!this.selectedNodeId || !this.record) return;
        const removedId = this.selectedNodeId;
        this.mutate(
          (c) => pruneUnwiredPins(removeNode(c, removedId)),
          {
            nodeLayout: dropNodeFromLayout(this.record!.nodeLayout, removedId),
          },
          {
            after: () => {
              this.selectedNodeId = null;
              this.selectedWire = null;
              this.selectedActionIndex = null;
              this.actionOverlayOpen = false;
            },
          },
        );
      },
    });
  }

  mount(): HTMLElement {
    if (
      !this.aiBar &&
      !this.aiBarRequested &&
      typeof window !== "undefined" &&
      typeof window.jellybot?.aiEditFsmGraph === "function" &&
      typeof this.view.mountCanvasOverlay === "function"
    ) {
      this.aiBarRequested = true;
      const supportsTrace = typeof window.jellybot?.onFsmGraphAiStream === "function";
      void Promise.all([
        import("./GraphEditorAiBar.js"),
        supportsTrace ? import("./GraphEditorAiTraceOverlay.js") : Promise.resolve(null),
        supportsTrace ? import("./GraphEditorAiAskCard.js") : Promise.resolve(null),
      ]).then(([{ GraphEditorAiBar }, traceMod, askMod]) => {
        if (this.destroyed || this.aiBar) return;
        const bar = new GraphEditorAiBar({
          onSubmit: (prompt) => void this.handleAiSubmit(prompt),
          onStop: () => this.cancelAiEdit(),
        });
        this.aiBar = bar;
        const accent = this.record?.color ?? DEFAULT_CUSTOM_GRAPH_COLOR;
        if (traceMod) {
          const trace = new traceMod.GraphEditorAiTraceOverlay({
            onVisibilityChange: () => this.aiBar?.syncDockedPosition(),
          });
          trace.setAccentColor(accent);
          this.aiTrace = trace;
          bar.attachPanel(trace.root);
          const drag = trace.getDragHandle();
          bar.bindDragHandle(drag.element, {
            dragTitle: drag.dragTitle,
            activeClassEl: drag.activeClassEl,
          });
        }
        if (askMod) {
          const askCard = new askMod.GraphEditorAiAskCard({
            onAnswer: (requestId, answer) => this.handleAiUserAskAnswer(requestId, answer),
          });
          askCard.setAccentColor(accent);
          this.aiAskCard = askCard;
          bar.attachPanel(askCard.root);
        }
        if (this.aiTrace || this.aiAskCard) {
          if (typeof ResizeObserver === "function") {
            this.aiDockObserver = new ResizeObserver(() => this.syncAiOverlayLayout());
            this.aiDockObserver.observe(bar.getDockStackElement());
            if (this.aiAskCard) {
              this.aiDockObserver.observe(this.aiAskCard.root);
            }
          }
          this.unsubAiStream =
            window.jellybot?.onFsmGraphAiStream?.((payload) => {
              if (payload.editorSessionId !== this.editorSessionId) return;
              this.aiTrace?.applyStream(payload);
              if (payload.kind === "snapshot") {
                this.applyAiPendingAsks(
                  payload.pendingAsks ?? [],
                  payload.status === "running",
                );
              }
            }) ?? null;
          if (this.aiRunning) {
            this.aiTrace?.beginRun();
            this.applyAiPendingAsks(this.aiPendingAsks, true);
            void window.jellybot
              ?.getFsmGraphAiTranscript?.(this.editorSessionId)
              .then((transcript) => {
                if (!this.destroyed && transcript) {
                  if (
                    transcript.messages.length > 0 ||
                    (transcript.pendingAsks?.length ?? 0) > 0
                  ) {
                    this.aiTrace?.setTranscript(transcript);
                  }
                  this.applyAiPendingAsks(
                    transcript.pendingAsks ?? [],
                    transcript.status === "running",
                  );
                }
              });
          }
        }
        this.view.mountCanvasOverlay(bar.root);
        this.syncAiAccentColor(accent);
        bar.setVisible(Boolean(this.record && !this.record.id.startsWith("builtin:")));
        bar.setTargetNode(this.selectedNodeId);
        bar.setRunning(this.aiRunning, true);
        bar.setAwaitingInput(this.aiRunning && this.aiPendingAsks.length > 0);
        this.syncAiOverlayLayout();
      });
    }
    void this.load();
    return this.view.root;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.validationTimer) clearTimeout(this.validationTimer);
    if (this.aiRunning) {
      void window.jellybot?.cancelFsmGraphAiEdit?.(this.editorSessionId);
    }
    if (this.unsubAiStream) {
      this.unsubAiStream();
      this.unsubAiStream = null;
    }
    if (this.aiDockObserver) {
      this.aiDockObserver.disconnect();
      this.aiDockObserver = null;
    }
    if (this.aiAskCard) {
      this.aiAskCard.destroy();
      this.aiAskCard = null;
    }
    this.aiPendingAsks = [];
    if (this.aiTrace) {
      this.aiTrace.destroy();
      this.aiTrace = null;
    }
    if (this.aiBar) {
      void window.jellybot?.disposeFsmGraphAiEdit?.(this.editorSessionId);
      this.aiBar.destroy();
      this.aiBar = null;
    }
    this.paramsForm.destroy();
    this.view.destroy();
  }

  private async load(): Promise<void> {
    this.view.clearFeedback();
    try {
      const [record, catalog] = await Promise.all([
        requireBridge().getFsmGraph(this.options.graphId),
        requireBridge().fsmActionCatalog(),
      ]);
      if (this.destroyed) return;
      if (!record) {
        this.view.showFeedback({ tone: "error", title: t("Graph not found"), description: t("This graph may have been deleted."), action: { label: t("Retry"), run: () => void this.load() } });
        return;
      }
      this.record = {
        ...record,
        config: structuredClone(record.config),
      };
      this.view.setDraftMode(!!record.draftContextId);
      this.view.setCommitEnabled(record.validation?.valid === true);
      this.view.setGraphKind?.(record.config.kind);
      this.actionCatalog = catalog;
      this.view.setGraphName(record.name);
      this.view.setGraphColor(record.color, DEFAULT_CUSTOM_GRAPH_COLOR);
      this.syncAiAccentColor(record.color ?? DEFAULT_CUSTOM_GRAPH_COLOR);
      const editable = !record.id.startsWith("builtin:");
      this.aiBar?.setVisible(editable);
      if (!editable) {
        this.aiTrace?.setOpen(false);
        this.applyAiPendingAsks([], false);
      }
      this.setDirty(false);
      this.clearAiHighlights();
      this.aiUndoSnapshot = null;
      this.selectedNodeId = null;
      this.selectedWire = null;
      this.selectedActionIndex = null;
      this.actionOverlayOpen = false;
      this.render();
      this.view.focusShell();
      void this.refreshValidation();
    } catch (err) {
      if (this.destroyed) return;
      const message =
        err instanceof Error ? err.message : "Failed to load graph.";
      this.view.showFeedback({ tone: "error", title: t("Couldn’t load the graph"), description: message, action: { label: t("Retry"), run: () => void this.load() } });
    }
  }

  private render(options?: { resetCamera?: boolean }): void {
    if (!this.record) return;
    const config = this.record.config as GraphConfigJson;
    const resetCamera = options?.resetCamera ?? this.firstPaint;
    const manual = this.record.nodeLayout;
    const layout = this.view.updateCanvas(
      config,
      manual,
      this.selectedNodeId,
      { resetCamera, selectedWire: this.selectedWire },
    );
    if (manual) {
      this.record = { ...this.record, nodeLayout: layout };
      this.lastAutoLayout = undefined;
    } else {
      this.lastAutoLayout = layout;
    }
    this.firstPaint = false;
    this.renderInspector(config);
    this.renderActionOverlay(config);
  }

  private tidy(): void {
    if (!this.record || this.aiRunning) return;
    const { nodeLayout: _drop, ...rest } = this.record;
    this.record = rest;
    this.setDirty(true);
    this.render({ resetCamera: true });
  }

  private renderInspectorOnly(): void {
    if (!this.record) return;
    const config = this.record.config as GraphConfigJson;
    this.renderInspector(config);
    this.renderActionOverlay(config);
  }

  private selectNode(nodeId: string): void {
    if (this.aiRunning) return;
    if (this.selectedNodeId === nodeId && !this.selectedWire) {
      this.actionOverlayOpen = true;
      this.renderInspectorOnly();
      return;
    }
    this.selectedNodeId = nodeId;
    this.selectedWire = null;
    this.selectedActionIndex = null;
    this.actionOverlayOpen = true;
    this.render();
  }

  private selectWire(fromId: string, toId: string): void {
    if (this.aiRunning) return;
    if (
      this.selectedWire?.from === fromId &&
      this.selectedWire?.to === toId
    ) {
      this.view.focusShell();
      return;
    }
    this.selectedWire = { from: fromId, to: toId };
    this.selectedNodeId = null;
    this.selectedActionIndex = null;
    this.actionOverlayOpen = false;
    this.render();
    this.view.focusShell();
  }

  private deleteSelection(): void {
    if (!this.record || !this.selectedWire || this.aiRunning) return;
    const { from, to } = this.selectedWire;
    this.selectedWire = null;
    this.mutate((c) => removeWire(c, from, to));
  }

  private clearSelection(): void {
    if (this.aiRunning) return;
    if (
      this.selectedNodeId === null &&
      this.selectedWire === null &&
      this.selectedActionIndex === null &&
      !this.actionOverlayOpen
    ) {
      return;
    }
    this.selectedNodeId = null;
    this.selectedWire = null;
    this.selectedActionIndex = null;
    this.actionOverlayOpen = false;
    this.render();
  }

  private renderActionOverlay(config: GraphConfigJson): void {
    const nodeId = this.selectedNodeId;
    if (!nodeId || !this.actionOverlayOpen) {
      this.view.hideActionOverlay();
      return;
    }
    const node = config.nodes.find((n) => n.id === nodeId);
    if (!node) {
      this.view.hideActionOverlay();
      return;
    }
    const isWorkflow = config.kind === "workflow";
    const allowedCatalog = this.actionCatalog.filter((entry) =>
      isWorkflow
        ? entry.type !== "NodeActionApplyControlIntent"
        : entry.type !== "NodeActionInjectUserPrompt",
    );
    this.view.setActionOverlay({
      nodeId,
      nodeLabel: node.name?.trim() || node.id,
      actions: (node.actions ?? []).map((a, index) => {
        const entry = this.actionCatalog.find((e) => e.type === a.type);
        return {
          type: a.type,
          index,
          label: actionLabel(a.type, this.actionCatalog),
          summary: schemaDescription(
            entry?.paramsSchema as Record<string, unknown> | undefined,
          ),
          details: catalogDetails(entry),
        };
      }),
      selectedIndex: this.selectedActionIndex,
      actionCatalog: allowedCatalog.map((e) => ({
        type: e.type,
        label: actionLabel(e.type, this.actionCatalog),
      })),
    });
  }

  private renderInspector(config: GraphConfigJson): void {
    const nodeId = this.selectedNodeId;
    this.aiBar?.setTargetNode(nodeId);
    if (!nodeId) {
      this.view.setInspector(document.createElement("div"));
      this.view.hideActionOverlay();
      this.syncAiOverlayLayout();
      return;
    }
    const node = config.nodes.find((n) => n.id === nodeId);
    if (!node) {
      this.syncAiOverlayLayout();
      return;
    }

    const wired = wiredPinNames(config, nodeId);
    const pins = [...wired]
      .map((name) => ({
        name,
        target: edgeTargetForPin(config, nodeId, name) ?? "?",
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    let selectedAction: {
      type: string;
      label: string;
      description: string | null;
      details: string | null;
    } | null = null;
    const actions = node.actions ?? [];
    if (
      this.selectedActionIndex !== null &&
      this.selectedActionIndex >= 0 &&
      this.selectedActionIndex < actions.length
    ) {
      const action = actions[this.selectedActionIndex]!;
      const catalog = this.actionCatalog.find((e) => e.type === action.type);
      selectedAction = {
        type: action.type,
        label: actionLabel(action.type, this.actionCatalog),
        description: schemaDescription(
          catalog?.paramsSchema as Record<string, unknown> | undefined,
        ),
        details: catalogDetails(catalog),
      };
    }

    const { shell, paramsFormHost } = this.view.buildInspectorShell({
      nodeId,
      nodeName: node.name ?? nodeId,
      selfLoop: node.selfLoop === true,
      pins,
      canRemoveNode:
        nodeId !== GRAPH_NODE_START && nodeId !== GRAPH_NODE_END,
      selectedAction,
    });

    if (
      paramsFormHost &&
      this.selectedActionIndex !== null &&
      actions[this.selectedActionIndex]
    ) {
      const action = actions[this.selectedActionIndex]!;
      const catalog = this.actionCatalog.find((e) => e.type === action.type);
      const pinNames = pinNamesOfNode(config, nodeId);
      const actionIndex = this.selectedActionIndex;
      if (catalog?.paramsSchema) {
        this.paramsForm.mount(
          paramsFormHost,
          catalog.paramsSchema as Record<string, unknown>,
          { ...(action.params ?? {}) },
          pinNames,
          (params) => {
            if (!this.record) return;
            const nextConfig = updateActionParams(
              this.record.config as GraphConfigJson,
              nodeId,
              actionIndex,
              params,
            );
            this.record = {
              ...this.record,
              config: nextConfig as FsmGraphLibraryRecord["config"],
            };
            this.setDirty(true);
            this.scheduleValidation();
          },
          {
            routeEventOptions: collectRouteEventOptions(
              actions,
              this.actionCatalog,
            ),
          },
        );
      } else {
        const note = document.createElement("p");
        note.className = "graph-editor-muted";
        note.textContent = t("No parameters.");
        paramsFormHost.append(note);
      }
    }

    this.view.setInspector(shell);
    this.syncAiOverlayLayout();
  }

  private patchNodeMeta(patch: {
    name?: string;
    selfLoop?: boolean;
  }): void {
    if (!this.selectedNodeId) return;
    this.mutate((c) => updateNodeMeta(c, this.selectedNodeId!, patch));
  }

  private mutate(
    mutator: (config: GraphConfigJson) => GraphConfigJson,
    patch?: { nodeLayout?: NodeLayoutMap | undefined },
    options?: { after?: () => void },
  ): void {
    if (!this.record || this.aiRunning) return;
    const nextConfig = mutator(this.record.config as GraphConfigJson);
    this.record = {
      ...this.record,
      config: nextConfig as FsmGraphLibraryRecord["config"],
    };
    if (patch && "nodeLayout" in patch) {
      if (patch.nodeLayout) {
        this.record = { ...this.record, nodeLayout: patch.nodeLayout };
      } else {
        const { nodeLayout: _drop, ...rest } = this.record;
        this.record = rest;
      }
    }
    this.setDirty(true);
    options?.after?.();
    this.render();
    this.scheduleValidation();
  }

  private setDirty(dirty: boolean): void {
    this.dirty = dirty;
    this.view.setDirty?.(dirty);
  }

  private syncAiHighlights(): void {
    const hasAny =
      this.aiAddedNodes.size > 0 ||
      this.aiAddedEdges.size > 0 ||
      this.aiIssueNodes.size > 0;
    this.view.setAiHighlights?.(
      hasAny
        ? {
            addedNodes: this.aiAddedNodes,
            addedEdges: this.aiAddedEdges,
            issueNodes: this.aiIssueNodes,
          }
        : null,
    );
  }

  private clearAiHighlights(): void {
    this.aiAddedNodes = new Set();
    this.aiAddedEdges = new Set();
    this.aiIssueNodes = new Set();
    this.view.setAiHighlights?.(null);
  }

  private syncAiAccentColor(color: string): void {
    this.aiBar?.setAccentColor(color);
    this.aiAskCard?.setAccentColor(color);
    this.aiTrace?.setAccentColor(color);
  }

  private syncAiOverlayLayout(): void {
    const askVisible = this.aiAskCard?.isVisible() === true;
    this.aiTrace?.setAboveAskCard(askVisible);
    this.aiBar?.syncDockedPosition();
  }

  private applyAiPendingAsks(
    asks: readonly UserAskRequestPayload[],
    running: boolean,
  ): void {
    this.aiPendingAsks = running ? [...asks] : [];
    this.aiAskCard?.setPendingAsks(this.aiPendingAsks, running);
    this.aiBar?.setAwaitingInput(running && this.aiPendingAsks.length > 0);
    this.syncAiOverlayLayout();
    if (running && this.aiPendingAsks.length > 0 && typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!this.destroyed) this.syncAiOverlayLayout();
      });
    }
  }

  private handleAiUserAskAnswer(
    requestId: string,
    answer: GraphEditorAiAskAnswer | null,
  ): void {
    this.applyAiPendingAsks(
      this.aiPendingAsks.filter((item) => item.requestId !== requestId),
      this.aiRunning,
    );
    void window.jellybot?.respondFsmGraphAiUserAsk?.(
      answer
        ? {
            requestId,
            ...(answer.selections && answer.selections.length > 0
              ? { selections: answer.selections }
              : { selected: answer.selected }),
            custom: answer.custom,
            ...(answer.comment ? { comment: answer.comment } : {}),
          }
        : { requestId, selected: null },
    );
  }

  private setAiRunning(running: boolean): void {
    this.aiRunning = running;
    this.view.setAiRunning?.(running);
    this.aiBar?.setRunning(running);
    if (!running) {
      this.applyAiPendingAsks([], false);
    }
  }

  private cancelAiEdit(): void {
    if (!this.aiRunning) return;
    void window.jellybot?.cancelFsmGraphAiEdit?.(this.editorSessionId);
  }

  private async handleAiSubmit(prompt: string): Promise<void> {
    const aiEdit = window.jellybot?.aiEditFsmGraph;
    if (
      !aiEdit ||
      !this.record ||
      this.aiRunning ||
      this.saving ||
      this.record.id.startsWith("builtin:")
    ) {
      return;
    }

    const trimmed = prompt.trim();
    if (!trimmed) return;

    const liveRects = this.view.readRenderedNodeLayout?.() ?? this.lastAutoLayout;
    const currentName = this.view.getGraphName() || this.record.name;
    const currentColor = this.view.getGraphColor() || this.record.color;
    const snapshotRecord: FsmGraphLibraryRecord = {
      ...structuredClone(this.record),
      name: currentName,
      ...(currentColor ? { color: currentColor } : {}),
    };
    const prevDirty = this.dirty;
    const prevAddedNodes = new Set(this.aiAddedNodes);
    const prevAddedEdges = new Set(this.aiAddedEdges);
    const prevIssueNodes = new Set(this.aiIssueNodes);
    const providerId = this.aiBar?.getSelectedProviderId() || undefined;
    const selectedNodeId = this.aiBar?.getTargetNodeId() ?? null;

    this.setAiRunning(true);
    this.applyAiPendingAsks([], true);
    this.aiTrace?.beginRun();
    this.view.clearFeedback();
    this.aiBar?.setPrompt("");

    try {
      const result = await aiEdit({
        editorSessionId: this.editorSessionId,
        graphId: snapshotRecord.id,
        record: snapshotRecord,
        prompt: trimmed,
        ...(providerId ? { providerId } : {}),
        selectedNodeId,
      });
      if (this.destroyed) return;

      this.setAiRunning(false);

      if (result.status === "cancelled") {
        this.aiBar?.setPrompt(trimmed, true);
        this.view.showFeedback({
          tone: "info",
          title: t("Stopped"),
          description: t("Graph unchanged · prompt restored"),
          source: "editor",
        });
        return;
      }

      if (!result.changed) {
        this.aiBar?.setPrompt(trimmed, true);
        this.view.showFeedback({
          tone: "info",
          title: t("No changes made"),
          description: result.summary.trim() || t("Graph unchanged."),
          source: "editor",
          persist: true,
          action: {
            label: t("Retry"),
            run: () => void this.handleAiSubmit(trimmed),
          },
        });
        return;
      }

      const mergedLayout = mergeLayoutPreservingManual(
        snapshotRecord.nodeLayout,
        result.record.config,
        liveRects,
      );
      const nextConfig = structuredClone(result.record.config);
      const { nodeLayout: _oldLayout, ...baseSnapshot } = snapshotRecord;
      this.record = {
        ...baseSnapshot,
        name: result.record.name || snapshotRecord.name,
        ...(result.record.description !== undefined
          ? { description: result.record.description }
          : {}),
        ...(result.record.color !== undefined
          ? { color: result.record.color }
          : {}),
        config: nextConfig,
        validation: result.validation,
        ...(mergedLayout ? { nodeLayout: mergedLayout } : {}),
      };

      this.aiUndoSnapshot = {
        record: snapshotRecord,
        dirty: prevDirty,
        addedNodes: prevAddedNodes,
        addedEdges: prevAddedEdges,
        issueNodes: prevIssueNodes,
      };
      this.aiAddedNodes = new Set(result.diff.addedNodeIds);
      this.aiAddedEdges = new Set(result.diff.addedEdges);
      this.aiIssueNodes = new Set(
        result.validation.issues
          .filter((issue) => issue.severity === "error" && Boolean(issue.nodeId))
          .map((issue) => issue.nodeId!),
      );

      if (this.selectedNodeId) {
        const selectedNode = nextConfig.nodes.find(
          (node) => node.id === this.selectedNodeId,
        );
        if (!selectedNode) {
          this.selectedNodeId = null;
          this.selectedActionIndex = null;
          this.actionOverlayOpen = false;
        } else if (
          this.selectedActionIndex !== null &&
          this.selectedActionIndex >= (selectedNode.actions?.length ?? 0)
        ) {
          this.selectedActionIndex = null;
        }
      }

      if (this.validationTimer) {
        clearTimeout(this.validationTimer);
        this.validationTimer = null;
      }
      this.validationRequest++;
      this.view.setValidating(false);
      this.view.setGraphName(this.record.name);
      this.view.setGraphColor(this.record.color, DEFAULT_CUSTOM_GRAPH_COLOR);
      this.view.setGraphKind?.(this.record.config.kind);
      this.syncAiAccentColor(this.record.color ?? DEFAULT_CUSTOM_GRAPH_COLOR);
      this.view.setCommitEnabled(result.validation.valid);
      this.setDirty(true);
      this.syncAiHighlights();
      this.render({ resetCamera: false });

      const diffText = formatAiDiffSummary(result.diff);
      const metaLine = diffText ? `${diffText} · ${t("Unsaved")}` : t("Unsaved");
      const summaryLine = result.summary.trim();
      const description = summaryLine ? `${summaryLine}\n${metaLine}` : metaLine;
      const firstError = result.validation.issues.find(
        (issue) => issue.severity === "error",
      );
      if (result.validation.errors > 0) {
        const count = result.validation.errors;
        this.view.showFeedback({
          tone: "warning",
          title:
            count === 1
              ? t("Updated · 1 issue to fix")
              : t("Updated · {count} issues to fix", { count }),
          description,
          source: "editor",
          persist: true,
          ...(firstError
            ? {
                action: {
                  label: t("Locate"),
                  run: () => {
                    this.locateIssue(firstError);
                  },
                },
                secondaryAction: {
                  label: t("Undo"),
                  run: () => this.undoAiEdit(),
                },
              }
            : {
                action: {
                  label: t("Undo"),
                  run: () => this.undoAiEdit(),
                },
              }),
        });
      } else {
        this.view.showFeedback({
          tone: "success",
          title: t("Graph updated"),
          description,
          source: "editor",
          persist: true,
          action: {
            label: t("Undo"),
            run: () => this.undoAiEdit(),
          },
        });
      }
    } catch (error) {
      if (this.destroyed) return;
      this.setAiRunning(false);
      this.aiTrace?.failRunIfRunning();
      this.aiBar?.setPrompt(trimmed, true);
      const detail = formatErrorMessage(error, t("Failed to edit graph."));
      this.view.showFeedback({
        tone: "error",
        title: t("Edit failed"),
        description: `${t("Graph unchanged")} · ${detail}`,
        source: "editor",
        action: {
          label: t("Retry"),
          run: () => void this.handleAiSubmit(trimmed),
        },
      });
    }
  }

  private undoAiEdit(): void {
    const snapshot = this.aiUndoSnapshot;
    if (!snapshot || this.aiRunning) return;
    this.aiUndoSnapshot = null;
    this.record = structuredClone(snapshot.record);
    this.aiAddedNodes = new Set(snapshot.addedNodes);
    this.aiAddedEdges = new Set(snapshot.addedEdges);
    this.aiIssueNodes = new Set(snapshot.issueNodes);
    if (
      this.selectedNodeId &&
      !this.record.config.nodes.some((node) => node.id === this.selectedNodeId)
    ) {
      this.selectedNodeId = null;
      this.selectedActionIndex = null;
      this.actionOverlayOpen = false;
    }
    this.view.setGraphName(this.record.name);
    this.view.setGraphColor(this.record.color, DEFAULT_CUSTOM_GRAPH_COLOR);
    this.view.setGraphKind?.(this.record.config.kind);
    this.syncAiAccentColor(this.record.color ?? DEFAULT_CUSTOM_GRAPH_COLOR);
    this.setDirty(snapshot.dirty);
    this.syncAiHighlights();
    this.render({ resetCamera: false });
    this.view.showFeedback({
      tone: "info",
      title: t("AI edit undone"),
      source: "editor",
    });
    void this.refreshValidation();
  }

  private scheduleValidation(): void {
    this.validationRequest++;
    this.view.setValidating(false);
    this.view.setCommitEnabled(false);
    this.view.clearFeedback("validation");
    if (this.validationTimer) clearTimeout(this.validationTimer);
    this.validationTimer = setTimeout(() => void this.refreshValidation(), 200);
  }

  private async promptAddNode(): Promise<void> {
    if (!this.record || this.aiRunning) return;
    const id = await showTextPromptDialog({
      title: t("Add node"),
      message: t("Enter a unique node id (not start or end)."),
      confirmLabel: t("Add"),
    });
    if (!id?.trim() || this.destroyed || !this.record) return;
    const trimmed = id.trim();
    if (trimmed === GRAPH_NODE_START || trimmed === GRAPH_NODE_END) {
      this.view.showFeedback({ tone: "error", title: t("Node ID is reserved"), description: t("Choose a node ID other than \"{trimmed}\".", { trimmed: trimmed }) });
      return;
    }
    const config = this.record.config as GraphConfigJson;
    if (config.nodes.some((n) => n.id === trimmed)) {
      this.view.showFeedback({ tone: "error", title: t("Node already exists"), description: t("Choose a unique node ID. \"{trimmed}\" is already in this graph.", { trimmed: trimmed }) });
      return;
    }

    const layout: NodeLayoutMap = {
      ...(this.record.nodeLayout ?? this.lastAutoLayout ?? {}),
    };
    const GRID = 16;
    let x = 80;
    let y = 80;
    if (this.selectedNodeId && layout[this.selectedNodeId]) {
      const base = layout[this.selectedNodeId]!;
      x = base.x + 200;
      y = base.y;
    } else {
      const positions = Object.values(layout);
      if (positions.length > 0) {
        x = Math.max(...positions.map((p) => p.x)) + 200;
        y = Math.min(...positions.map((p) => p.y));
      }
    }
    layout[trimmed] = {
      x: Math.round(x / GRID) * GRID,
      y: Math.round(y / GRID) * GRID,
    };

    this.selectedNodeId = trimmed;
    this.selectedActionIndex = null;
    this.actionOverlayOpen = true;
    this.mutate(
      (c) => addIntermediateNode(c, trimmed, trimmed),
      { nodeLayout: layout },
    );
    this.view.clearFeedback();
  }

  private locateIssue(issue: GraphIssue): boolean {
    if (!this.record) return false;
    const config = this.record.config;
    const edgeIndex = issue.path.match(/^edges\[(\d+)\]/)?.[1];
    const edge = issue.edgeId ? config.edges.find(candidate => candidate.id === issue.edgeId) : edgeIndex !== undefined ? config.edges[Number(edgeIndex)] : undefined;
    if (edge) {
      this.selectWire(edge.from, edge.to);
      this.view.revealNode(edge.from);
      return true;
    }
    const nodeIndex = issue.path.match(/^nodes\[(\d+)\]/)?.[1];
    const node = config.nodes.find(candidate => candidate.id === issue.nodeId) ?? (nodeIndex !== undefined ? config.nodes[Number(nodeIndex)] : undefined);
    if (!node) return false;
    this.selectedNodeId = node.id;
    this.selectedWire = null;
    const actionIndex = issue.path.match(/\.actions\[(\d+)\]/)?.[1];
    const stableIndex = issue.actionId ? (node.actions ?? []).findIndex(action => (action as { id?: string }).id === issue.actionId) : -1;
    const index = stableIndex >= 0 ? stableIndex : actionIndex !== undefined ? Number(actionIndex) : -1;
    this.selectedActionIndex = index >= 0 && index < (node.actions?.length ?? 0) ? index : null;
    this.actionOverlayOpen = true;
    this.render();
    this.view.revealNode(node.id);
    return true;
  }

  private async validateGraph(): Promise<void> {
    if (this.aiRunning) return;
    if (this.validationTimer) clearTimeout(this.validationTimer);
    this.validationTimer = null;
    await this.refreshValidation(true);
  }

  private async refreshValidation(notify = false): Promise<void> {
    if (!this.record) return;
    const config = this.record.config;
    const request = ++this.validationRequest;
    if (notify) {
      this.view.setValidating(true);
      this.view.showFeedback({ tone: "loading", title: t("Validating graph…"), description: t("Checking nodes, connections and action dependencies."), source: "validation" });
    }
    try {
      const validation = await requireBridge().analyzeFsmGraph(config);
      if (this.destroyed || request !== this.validationRequest || this.record.config !== config) return;
      this.view.setCommitEnabled(validation.valid);
      if (notify) this.view.showValidation(validation, issue => {
        const node = this.record?.config.nodes.find(candidate => candidate.id === issue.nodeId);
        if (!node) return issue.nodeId ?? issue.edgeId ?? issue.path;
        const index = issue.path.match(/\.actions\[(\d+)\]/)?.[1];
        const action = index !== undefined ? node.actions?.[Number(index)] : undefined;
        return action ? `${node.name || node.id} · ${actionLabel(action.type, this.actionCatalog)}` : node.name || node.id;
      });
    } catch (error) {
      if (this.destroyed || request !== this.validationRequest) return;
      this.view.setCommitEnabled(false);
      if (notify) this.view.showFeedback({ tone: "error", title: t("Couldn’t validate the graph"), description: error instanceof Error ? error.message : t("Try validating again."), source: "validation", action: { label: t("Retry"), run: () => void this.validateGraph() } });
    } finally {
      if (!this.destroyed && request === this.validationRequest) this.view.setValidating(false);
    }
  }

  private async save(commit = false): Promise<void> {
    if (!this.record || this.saving || this.aiRunning) return;
    this.saving = true;
    this.validationRequest++;
    this.view.setValidating(false);
    this.view.clearFeedback();
    const submittedConfig = this.record.config;
    const submittedLayout = this.record.nodeLayout;
    const name = this.view.getGraphName() || this.record.name;
    const color = this.view.getGraphColor();
    const payload: FsmGraphLibraryRecord = {
      ...this.record,
      name,
      color,
      config: structuredClone(submittedConfig),
    };
    try {
      const saved = await (commit ? requireBridge().commitFsmGraphDraft(payload) : requireBridge().saveFsmGraph(payload));
      if (this.destroyed) return;
      const current = this.record;
      const newerConfig = current.config !== submittedConfig;
      const newerLayout = current.nodeLayout !== submittedLayout;
      const newerName = this.view.getGraphName() !== name;
      const newerColor = this.view.getGraphColor() !== color;
      this.record = { ...saved, config: newerConfig ? current.config : saved.config };
      if (newerLayout) {
        const { nodeLayout: _savedLayout, ...rest } = this.record;
        this.record = { ...rest, ...(current.nodeLayout ? { nodeLayout: current.nodeLayout } : {}) };
      }
      if (!newerName) this.view.setGraphName(saved.name);
      if (!newerColor) {
        this.view.setGraphColor(saved.color, DEFAULT_CUSTOM_GRAPH_COLOR);
        this.syncAiAccentColor(saved.color ?? DEFAULT_CUSTOM_GRAPH_COLOR);
      }
      this.view.setGraphKind?.(this.record.config.kind);
      this.view.setCommitEnabled(!newerConfig && saved.validation?.valid === true);
      const hasNewerEdits = newerConfig || newerLayout || newerName || newerColor;
      this.setDirty(hasNewerEdits);
      if (!hasNewerEdits) {
        this.aiUndoSnapshot = null;
        this.clearAiHighlights();
      }
      this.view.showFeedback({
        tone: hasNewerEdits ? "info" : "success",
        title: commit ? t("Draft committed") : saved.draftContextId ? t("Draft saved") : t("Graph saved"),
        description: hasNewerEdits ? t("Newer edits are still unsaved.") : commit ? t("Enable the saved graph in Graphs when ready.") : saved.validation?.valid === false ? t("Your progress is saved. Fix the errors before enabling.") : t("All changes are saved."),
        source: "save",
      });
      this.render();
      if (newerConfig) this.scheduleValidation();
    } catch (error) {
      if (this.destroyed) return;
      this.view.showFeedback({ tone: "error", title: commit ? t("Couldn’t commit the draft") : t("Couldn’t save the graph"), description: error instanceof Error ? error.message : t("Your edits are still here. Try again."), source: "save", action: { label: t("Retry"), run: () => void this.save(commit) } });
      void this.refreshValidation();
    } finally {
      this.saving = false;
    }
  }

  private exportJson(): void {
    if (!this.record) return;
    try {
      const config = pruneUnwiredPins(this.record.config as GraphConfigJson);
      const blob = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${this.view.getGraphName() || "graph"}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.view.showFeedback({ tone: "success", title: t("Graph exported"), source: "editor" });
    } catch (error) {
      this.view.showFeedback({ tone: "error", title: t("Couldn’t export the graph"), description: error instanceof Error ? error.message : t("Try exporting again."), action: { label: t("Retry"), run: () => this.exportJson() } });
    }
  }
}
