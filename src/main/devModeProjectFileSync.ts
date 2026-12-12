import type { WebContents } from "electron";
import { findUprojects, type UprojectHit } from "../unreal/uproject.js";
import { resolveUeEngineSourceRoot } from "../unreal/engineRoot.js";
import { findDotnet, invalidateUnrealWorkspace } from "../unreal/workspace.js";
import { GENERATE_PROJECT_FILES_TASK, generateProjectFilesCommand, generateProjectFilesCwd } from "../unreal/generateProjectFiles.js";
import { UNREAL_UBT_TIMEOUT_MS } from "../unreal/launchContext.js";
import { readDevTasksConfig } from "./devTaskConfig.js";
import { awaitDevTaskRun, runDevTask } from "./devTasks.js";

export async function syncDevModeProjectFiles(sender: WebContents, workspace: string, project: UprojectHit): Promise<void> {
  const engineRoot = await resolveUeEngineSourceRoot(project.projectRoot, project.uproject);
  const config = await readDevTasksConfig(workspace);
  if (!config.ok) throw new Error(config.message);
  let definition = findUprojects(workspace).length === 1 ? config.tasks[GENERATE_PROJECT_FILES_TASK] : undefined;
  if (!definition) {
    if (!engineRoot) throw new Error("The Unreal Engine associated with this project could not be found.");
    const dotnet = await findDotnet(engineRoot);
    if (!dotnet) throw new Error("Could not find .NET for Unreal Build Tool.");
    definition = {
      command: generateProjectFilesCommand({ engineRoot, uproject: project.uproject, dotnet, os: process.platform }),
      cwd: generateProjectFilesCwd(engineRoot),
      timeoutMs: UNREAL_UBT_TIMEOUT_MS,
      env: {},
    };
  }

  for (;;) {
    const started = await runDevTask(sender, workspace, GENERATE_PROJECT_FILES_TASK, {
      definition,
      ...(engineRoot ? { engineRoot } : {}),
    });
    if (!started.ok) {
      if (!started.runId) throw new Error(started.message);
      // Run again after an existing build or generation. It may have scanned
      // the source tree before these files were created.
      if (!await awaitDevTaskRun(started.runId)) throw new Error(started.message);
      continue;
    }
    const finished = await awaitDevTaskRun(started.runId);
    if (finished?.status !== "done") {
      throw new Error(finished?.failureHint || "Project-file generation did not complete. See the Build panel for details.");
    }
    invalidateUnrealWorkspace(workspace);
    return;
  }
}
