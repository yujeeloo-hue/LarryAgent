import type { OpenAiChatMessage } from "../../llm/types.js";
import type { Session } from "../../session/types.js";
import {
  buildIdentitySystemPrompt,
  buildProjectSystemPrompt,
  buildRoleSystemPrompt,
  buildRulesSystemPrompt,
  buildSoulSystemPrompt,
  buildUserSystemPrompt,
  wrapPersonaPrompt,
} from "../systemPrompt.js";
import { clampSystemPrompt } from "../../settings/promptDefaults.js";
import { tagSystemPrefixMessage } from "../contextMessageCategory.js";
import { buildEnvironmentContextPrompt } from "../environmentContext.js";
import { getUserMemoryCached } from "../../memory/store.js";
import { getAgentRulesCached } from "../../rules/store.js";
import { selectAgentRules } from "../../rules/types.js";
import { getProjectMemoryCached } from "../../projectMemory/store.js";
import {
  resolveProjectPrompt,
  resolveUserPrompt,
} from "../../settings/types.js";

import type { PersonaOverride } from "../types.js";

export type { PersonaOverride };
export type PersonaSlot = "agent" | "subagent";

export type SystemPrefixBuildInput = {
  session: Session;
  personaSlot?: PersonaSlot;
  roleTemplate?: string;
  personaLabel?: string;
  roleSystemPrompt?: string;
  environmentContext?: {
    flags: import("../../settings/types.js").EnvironmentContextFlags;
    workspace: import("../environmentContext.js").EnvironmentWorkspaceSnapshot;
    locale: import("../environmentContext.js").EnvironmentLocaleSnapshot;
  };
  browserContextNote?: string | null;
  turnHookContext?: string;
  extraSystemPrompt?: string;
  persona?: PersonaOverride;
  skillCatalog?: string;
  knowledgeCatalog?: string;
  collaborative?: string;
};

export function buildSystemPrefix(
  input: SystemPrefixBuildInput,
): OpenAiChatMessage[] {
  const systemPrefix: OpenAiChatMessage[] = [];
  const lean = input.persona?.lean === true;
  if (input.environmentContext) {
    const envPrompt = buildEnvironmentContextPrompt({
      flags: lean ? { ...input.environmentContext.flags, workspace: false } : input.environmentContext.flags,
      workspace: input.environmentContext.workspace,
      locale: input.environmentContext.locale,
      ...(input.session.id?.trim() ? { sessionId: input.session.id.trim() } : {}),
      ...(input.browserContextNote ? { browserNote: input.browserContextNote } : {}),
    });
    if (envPrompt) {
      systemPrefix.push(tagSystemPrefixMessage({ role: "system", content: envPrompt }, "environment"));
    }
  } else if (input.browserContextNote && input.browserContextNote.trim()) {
    systemPrefix.push(
      tagSystemPrefixMessage(
        {
          role: "system",
          content: [
            "Environment context for this model iteration (live; not part of the chat transcript):",
            input.browserContextNote.trim(),
          ].join("\n"),
        },
        "environment",
      ),
    );
  }
  const persona = input.persona;
  if (!persona) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: buildIdentitySystemPrompt() }, "identity"),
    );
  }
  systemPrefix.push(
    tagSystemPrefixMessage(
      {
        role: "system",
        content: buildSoulSystemPrompt(persona ? { template: persona.soul } : undefined),
      },
      "soul",
    ),
  );
  systemPrefix.push(
    tagSystemPrefixMessage(
      {
        role: "system",
        content: buildUserSystemPrompt({
          template: resolveUserPrompt(getUserMemoryCached().profile),
        }),
      },
      "user",
    ),
  );

  const rulesPrompt = buildRulesSystemPrompt(
    selectAgentRules(
      getAgentRulesCached().rules,
      input.session.workspaceId?.trim() || null,
    ),
  );
  if (rulesPrompt) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: rulesPrompt }, "rules", "rules"),
    );
  }

  const workspacePath = input.session.workspacePath?.trim() ?? "";
  if (persona) {
    systemPrefix.push(
      tagSystemPrefixMessage(
        {
          role: "system",
          content: wrapPersonaPrompt(persona.memory.label, clampSystemPrompt(persona.memory.body)),
        },
        "persona_memory",
      ),
    );
    if (persona.roster?.body.trim()) {
      systemPrefix.push(
        tagSystemPrefixMessage(
          {
            role: "system",
            content: wrapPersonaPrompt(persona.roster.label, clampSystemPrompt(persona.roster.body)),
          },
          "persona_roster",
        ),
      );
    }
  } else if (workspacePath) {
    systemPrefix.push(
      tagSystemPrefixMessage(
        {
          role: "system",
          content: buildProjectSystemPrompt({
            template: resolveProjectPrompt(
              getProjectMemoryCached(workspacePath).body,
            ),
          }),
        },
        "project",
      ),
    );
  }

  const personaSlot = input.personaSlot ?? "agent";
  systemPrefix.push(
    tagSystemPrefixMessage(
      {
        role: "system",
        content: buildRoleSystemPrompt({
          role: personaSlot,
          workspacePath: input.session.workspacePath,
          ...(persona ? { template: persona.agent } : input.roleTemplate ? { template: input.roleTemplate } : {}),
          ...(input.personaLabel ? { personaLabel: input.personaLabel } : {}),
        }),
      },
      personaSlot === "subagent" ? "subagent" : "agent",
    ),
  );

  const skillCatalog = input.skillCatalog?.trim() ?? "";
  if (skillCatalog) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: skillCatalog }, "skill_catalog", "skillPrompts"),
    );
  }

  const knowledgeCatalog = input.knowledgeCatalog?.trim() ?? "";
  if (knowledgeCatalog) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: knowledgeCatalog }, "knowledge_catalog"),
    );
  }

  const collaborative = input.collaborative?.trim() ?? "";
  if (collaborative) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: collaborative }, "collaborative"),
    );
  }

  if (persona?.scenario?.body.trim()) {
    systemPrefix.push(
      tagSystemPrefixMessage(
        {
          role: "system",
          content: wrapPersonaPrompt(persona.scenario.label, clampSystemPrompt(persona.scenario.body)),
        },
        "persona_scenario",
      ),
    );
  }

  const planRole = input.roleSystemPrompt?.trim() ?? "";
  if (planRole) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: planRole }, "plan_role"),
    );
  }

  const extras = [input.extraSystemPrompt?.trim()].filter(
    (s): s is string => Boolean(s),
  );
  if (extras.length > 0) {
    systemPrefix.push(
      tagSystemPrefixMessage({ role: "system", content: extras.join("\n\n") }, "extra_system"),
    );
  }

  if (input.turnHookContext) {
    systemPrefix.push(
      tagSystemPrefixMessage(
        {
          role: "system",
          content: `[Hook context]\n${input.turnHookContext}`,
        },
        "hook_context",
      ),
    );
  }

  return systemPrefix;
}
