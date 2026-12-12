import { describeWithKnowledgeGuide } from "../knowledge/toolGuides.js";
import { knowledgeBase } from "../knowledge/store.js";
import type { OpenAiToolDefinition } from "../llm/types.js";
import { resolveEffectiveToolDefinition } from "../tools/effectiveDoc.js";
import { listTools } from "../tools/registry.js";

export function toolsToOpenAi(
  predicate?: (name: string) => boolean,
): OpenAiToolDefinition[] {
  const guides = knowledgeBase.isConfigured() ? knowledgeBase.guideMap() : null;
  return listTools()
    .filter(({ definition }) =>
      predicate ? predicate(definition.name) : true,
    )
    .map(({ definition }) => {
      const effective = resolveEffectiveToolDefinition(definition);
      const tool: OpenAiToolDefinition = {
        type: "function",
        function: {
          name: effective.name,
          parameters: effective.parameters,
          strict: false,
        },
      };
      const description = describeWithKnowledgeGuide(
        effective.description ?? "",
        guides?.get(effective.name),
      );
      if (description) {
        tool.function.description = description;
      }
      return tool;
    });
}
