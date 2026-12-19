import type { NodeActionExecArgsBase, NodeActionExecResult } from "./graphTypes.js";

export abstract class NodeActionBase<THost = unknown, TInput = unknown> {
  abstract readonly type: string;

  abstract Exec(
    args: NodeActionExecArgsBase<THost, TInput>,
  ): NodeActionExecResult | Promise<NodeActionExecResult>;

  declaredRouteEvents?(): readonly string[];

  getChildren(): readonly NodeActionBase<THost, TInput>[] {
    return [];
  }
}

export function* walkNodeActions(
  actions: readonly NodeActionBase[],
): IterableIterator<NodeActionBase> {
  const seen = new Set<NodeActionBase>();
  function* walk(list: readonly NodeActionBase[]): IterableIterator<NodeActionBase> {
    for (const action of list) {
      if (seen.has(action)) continue;
      seen.add(action);
      yield action;
      yield* walk(action.getChildren());
    }
  }
  yield* walk(actions);
}
