import { FSMConfigError } from "./FSMConfigError.js";
import { NodeActionBase } from "./NodeActionBase.js";
import type { NodeActionExecArgsBase, NodeActionExecResult } from "./graphTypes.js";

export abstract class CompositeNodeActionBase<
  THost = unknown,
  TInput = unknown,
> extends NodeActionBase<THost, TInput> {
  private children: readonly NodeActionBase<THost, TInput>[] | undefined;

  constructor(
    private readonly childSource:
      | readonly NodeActionBase<THost, TInput>[]
      | (() => readonly NodeActionBase<THost, TInput>[]),
  ) {
    super();
  }

  override getChildren(): readonly NodeActionBase<THost, TInput>[] {
    this.children ??= Object.freeze([
      ...(typeof this.childSource === "function"
        ? this.childSource()
        : this.childSource),
    ]);
    return this.children;
  }

  async Exec(
    args: NodeActionExecArgsBase<THost, TInput>,
  ): Promise<NodeActionExecResult> {
    let children: readonly NodeActionBase<THost, TInput>[];
    try {
      children = this.getChildren();
    } catch (error) {
      if (error instanceof FSMConfigError) {
        return { status: "halt", errorMessage: error.message };
      }
      throw error;
    }
    const turnContext = { ...args.turnContext };
    const nodeContext = { ...args.nodeContext };
    for (const child of children) {
      const result = await child.Exec({ ...args, turnContext, nodeContext });
      if (result.turnContextPatch) Object.assign(turnContext, result.turnContextPatch);
      if (result.nodeContextPatch) Object.assign(nodeContext, result.nodeContextPatch);
      if (result.status === "halt") {
        return {
          ...result,
          turnContextPatch: turnContext,
          nodeContextPatch: nodeContext,
        };
      }
    }
    return {
      status: "continue",
      turnContextPatch: turnContext,
      nodeContextPatch: nodeContext,
    };
  }
}
