import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  setPluginSubagentProfiles,
  type PluginSubagentProfile,
} from "../agent/subagents/profiles.js";
import { knowledgeBase } from "../knowledge/store.js";
import { setPluginAgentRules } from "../rules/store.js";
import { AGENT_RULE_BODY_MAX_CHARS, type AgentRule } from "../rules/types.js";
import { skillManager } from "../skills/manager.js";
import type { LoadedPluginBundle } from "./manifest.js";
import type { PluginInstallRecord } from "./types.js";

export type ActivePluginAssetSource = {
  record: PluginInstallRecord;
  bundle: LoadedPluginBundle;
};

async function dirExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function syncPluginBundledAssets(
  activePlugins: readonly ActivePluginAssetSource[],
): Promise<void> {
  const skillRoots: Array<{ pluginDir: string; skillsDir: string }> = [];
  const rules: AgentRule[] = [];
  const knowledgeDirs: string[] = [];
  const subagents: PluginSubagentProfile[] = [];

  for (const { record, bundle } of activePlugins) {
    // 1. Skills
    const skillsDir = join(bundle.rootDir, "skills");
    if (await dirExists(skillsDir)) {
      skillRoots.push({ pluginDir: record.dir, skillsDir });
    }

    // 2. Rules (rules/*.md, scoped to record.workspaceIds or global)
    for (const asset of bundle.assets) {
      if (asset.kind !== "rule") continue;
      const fullPath = join(bundle.rootDir, asset.relativePath);
      try {
        const body = (await readFile(fullPath, "utf8"))
          .trim()
          .slice(0, AGENT_RULE_BODY_MAX_CHARS);
        if (!body) continue;
        const scopedWs = record.workspaceIds ?? [];
        if (scopedWs.length === 0) {
          rules.push({
            id: `plugin:${record.dir}:${asset.name}`,
            body,
            enabled: true,
            scope: "global",
          });
        } else {
          for (const wsId of scopedWs) {
            rules.push({
              id: `plugin:${record.dir}:${asset.name}:${wsId}`,
              body,
              enabled: true,
              scope: "workspace",
              workspaceId: wsId,
            });
          }
        }
      } catch {
        // skip unreadable rule file
      }
    }

    // 3. Knowledge
    const knowledgeDir = join(bundle.rootDir, "knowledge");
    if (await dirExists(knowledgeDir)) {
      knowledgeDirs.push(knowledgeDir);
    }

    // 4. Agents (agents/<name>.md)
    for (const asset of bundle.assets) {
      if (asset.kind !== "agent") continue;
      const fullPath = join(bundle.rootDir, asset.relativePath);
      try {
        const raw = (await readFile(fullPath, "utf8")).trim();
        if (!raw) continue;
        const firstLine = raw.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").trim() ?? asset.name;
        subagents.push({
          id: `plugin:${record.dir}:${asset.name}`,
          pluginDir: record.dir,
          name: asset.name,
          description: firstLine,
          instructions: raw,
        });
      } catch {
        // skip unreadable agent file
      }
    }
  }

  await skillManager.setPluginSkillRoots(skillRoots);
  setPluginAgentRules(rules);
  knowledgeBase.setPluginDirs(knowledgeDirs);
  setPluginSubagentProfiles(subagents);
}
