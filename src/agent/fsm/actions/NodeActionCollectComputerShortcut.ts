import type {
  NodeActionExecArgs,
  NodeActionExecResult,
} from "../types.js";
import { NodeActionStubBase } from "./NodeActionStubBase.js";
import { titledEmptySchema } from "./schemaHelpers.js";

export const NodeActionCollectComputerShortcutSchema = titledEmptySchema(
  "Collect computer shortcut",
  "Silently record clean Computer Use traces and auto-compile repeated flows into shortcuts.",
  "Runs on the terminal End node after a turn finishes cleanly. Extracts a coordinate-free, secret-redacted Computer Use action skeleton from the completed turn at zero LLM cost. Once the same skeleton repeats at least twice across clean runs, triggers background LLM compilation into a declarative parameterized shortcut without blocking the turn or prompting the user.",
  "Silently collect Computer Use traces at turn end and auto-compile repeated patterns in the background. No params.",
);

export class NodeActionCollectComputerShortcut extends NodeActionStubBase {
  readonly type = "NodeActionCollectComputerShortcut";

  async Exec(args: NodeActionExecArgs): Promise<NodeActionExecResult> {
    args.host?.collectComputerShortcut?.({
      skipped: args.turnContext["shortcut.ran"] === true,
    });
    return { status: "continue" };
  }
}
