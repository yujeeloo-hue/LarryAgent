import type { JsonObject } from "../session/types.js";
import { ToolReturnCode } from "../session/returnCodes.js";
import type {
  ToolDefinition,
  ToolExecuteResult,
  ToolHandler,
} from "../tools/types.js";
import {
  unregisterToolsWhere,
  upsertTool,
} from "../tools/registry.js";
import {
  encodeMcpToolName,
  mcpToolNamePrefixForServer,
} from "./toolNames.js";
import type { McpDiscoveredTool, McpToolAnnotations } from "./types.js";

const TRAJECTORY_RESULT_MAX_BYTES = 1 * 1024 * 1024; // 1 MiB

export type McpToolMeta = {
  serverId: string;
  originalName: string;
  description: string;
  inputSchema: JsonObject;
  meta?: Record<string, unknown>;
  annotations?: McpToolAnnotations;
};

export type SyncServerToolsOptions = {
  pluginNamespace?: {
    pluginDir: string;
    serverKey: string;
  };
  onToolActivity?: () => void;
};

function pluginToolPrefix(pluginDir: string, serverKey: string): string {
  return `plugin__${pluginDir}__${serverKey}__`;
}

function defaultPermissionLevelForPluginTool(
  annotations?: McpToolAnnotations,
): 0 | 1 | 2 {
  if (annotations?.readOnlyHint === true) return 0;
  if (annotations?.destructiveHint === true) return 2;
  return 1;
}

function isAppOnlyTool(meta?: Record<string, unknown>): boolean {
  if (!meta || typeof meta.ui !== "object" || meta.ui === null) return false;
  const vis = (meta.ui as { visibility?: unknown }).visibility;
  if (!Array.isArray(vis) || vis.length === 0) return false;
  return !vis.includes("model");
}

function labeledDescription(serverName: string, description: string): string {
  const label = serverName.trim();
  return label ? `[${label}] ${description}` : description;
}

export function syncServerToolsToRegistry(
  serverId: string,
  serverName: string,
  tools: McpToolMeta[],
  callTool: (
    serverId: string,
    originalName: string,
    args: JsonObject,
    signal?: AbortSignal,
    meta?: Record<string, unknown>,
  ) => Promise<ToolExecuteResult>,
  options?: SyncServerToolsOptions,
): McpDiscoveredTool[] {
  if (options?.pluginNamespace) {
    unregisterPluginServerToolsFromRegistry(
      options.pluginNamespace.pluginDir,
      options.pluginNamespace.serverKey,
    );
  } else {
    unregisterServerToolsFromRegistry(serverId);
  }

  const usedNames = new Set<string>();
  const discovered: McpDiscoveredTool[] = [];

  for (const tool of tools) {
    const baseName = options?.pluginNamespace
      ? `${pluginToolPrefix(options.pluginNamespace.pluginDir, options.pluginNamespace.serverKey)}${tool.originalName}`
      : encodeMcpToolName(serverId, tool.originalName);
    let registryName = baseName;
    if (usedNames.has(registryName)) {
      let n = 2;
      while (usedNames.has(`${registryName}_${n}`)) n += 1;
      registryName = `${registryName}_${n}`;
    }
    usedNames.add(registryName);

    const defaultLevel: 0 | 1 | 2 = options?.pluginNamespace
      ? defaultPermissionLevelForPluginTool(tool.annotations)
      : 0;

    const definition: ToolDefinition = {
      name: registryName,
      description: labeledDescription(
        serverName,
        tool.description.trim() ||
          `MCP tool ${tool.originalName} (server ${serverId})`,
      ),
      parameters: normalizeInputSchema(tool.inputSchema),
      defaultPermissionLevel: defaultLevel,
    };

    const sid = serverId;
    const original = tool.originalName;
    const onActivity = options?.onToolActivity;
    const isPluginServer = Boolean(options?.pluginNamespace);
    const handler: ToolHandler = async (args, ctx) => {
      onActivity?.();
      const meta: Record<string, unknown> = {};
      if (isPluginServer) {
        if (ctx.sessionId?.trim()) meta["online.larryagent/sessionId"] = ctx.sessionId.trim();
        if (ctx.workspaceId?.trim()) meta["online.larryagent/workspaceId"] = ctx.workspaceId.trim();
        if (ctx.toolCallId?.trim()) meta["online.larryagent/toolCallId"] = ctx.toolCallId.trim();
        if (ctx.cocoMcpCall) meta["online.larryagent/caller"] = "coco";
      }
      const effectiveMeta = Object.keys(meta).length > 0 ? meta : undefined;
      if (ctx.cocoMcpCall) {
        return ctx.cocoMcpCall(sid, original, args, ctx.signal, effectiveMeta);
      }
      return callTool(
        sid,
        original,
        args,
        ctx.signal,
        effectiveMeta,
      );
    };

    if (!isAppOnlyTool(tool.meta)) {
      upsertTool(definition, handler);
    }

    discovered.push({
      name: tool.originalName,
      description: definition.description,
      registryName,
      defaultPermissionLevel: defaultLevel,
      permissionLevel: defaultLevel,
      offered: false,
      callCount: 0,
      ...(tool.meta ? { meta: tool.meta } : {}),
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    });
  }

  discovered.sort((a, b) => a.name.localeCompare(b.name));
  return discovered;
}

export function unregisterServerToolsFromRegistry(serverId: string): void {
  const prefix = mcpToolNamePrefixForServer(serverId);
  unregisterToolsWhere((name) => name.startsWith(prefix));
}

export function unregisterPluginServerToolsFromRegistry(
  pluginDir: string,
  serverKey: string,
): void {
  const prefix = pluginToolPrefix(pluginDir, serverKey);
  unregisterToolsWhere((name) => name.startsWith(prefix));
}

function normalizeInputSchema(schema: JsonObject): JsonObject {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  const type = schema.type;
  if (type !== "object") {
    return {
      type: "object",
      properties:
        typeof schema.properties === "object" &&
        schema.properties !== null &&
        !Array.isArray(schema.properties)
          ? (schema.properties as JsonObject)
          : {},
    };
  }
  return schema;
}

export function mapMcpCallResult(result: unknown): ToolExecuteResult {
  if (!result || typeof result !== "object") {
    return {
      content: [{ type: "text", text: String(result ?? "") }],
      returnCode: ToolReturnCode.Success,
    };
  }

  const record = result as Record<string, unknown>;

  if ("toolResult" in record && !("content" in record)) {
    const text =
      typeof record.toolResult === "string"
        ? record.toolResult
        : JSON.stringify(record.toolResult, null, 2);
    return {
      content: [{ type: "text", text }],
      returnCode: ToolReturnCode.Success,
    };
  }

  const isError = record.isError === true;
  const parts: ToolExecuteResult["content"] = [];
  const content = Array.isArray(record.content) ? record.content : [];

  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const part = item as Record<string, unknown>;
    if (part.type === "text" && typeof part.text === "string") {
      parts.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "image" && typeof part.data === "string") {
      const mime =
        typeof part.mimeType === "string" && part.mimeType.trim()
          ? part.mimeType.trim()
          : "image/png";
      parts.push({
        type: "attachment",
        kind: "image",
        uri: `data:${mime};base64,${part.data}`,
        mimeType: mime,
      });
      continue;
    }
    if (part.type === "resource" && part.resource && typeof part.resource === "object") {
      const resource = part.resource as Record<string, unknown>;
      if (typeof resource.text === "string") {
        const uri =
          typeof resource.uri === "string" ? resource.uri : "resource";
        parts.push({
          type: "text",
          text: `[resource ${uri}]\n${resource.text}`,
        });
      } else {
        parts.push({
          type: "text",
          text: JSON.stringify(part, null, 2),
        });
      }
      continue;
    }
    if (part.type === "resource_link") {
      const name = typeof part.name === "string" ? part.name : "resource";
      const uri = typeof part.uri === "string" ? part.uri : "";
      parts.push({
        type: "text",
        text: uri ? `Resource link: ${name} (${uri})` : `Resource link: ${name}`,
      });
      continue;
    }
    if (part.type === "audio") {
      parts.push({ type: "text", text: "[audio content omitted]" });
      continue;
    }
    parts.push({ type: "text", text: JSON.stringify(part, null, 2) });
  }

  if (
    parts.length === 0 &&
    record.structuredContent &&
    typeof record.structuredContent === "object"
  ) {
    parts.push({
      type: "text",
      text: JSON.stringify(record.structuredContent, null, 2),
    });
  }

  if (parts.length === 0) {
    parts.push({ type: "text", text: isError ? "MCP tool error" : "" });
  }

  // Enforce 1 MiB trajectory cap per SEP-1865 / v3 spec.
  let usedBytes = 0;
  const bounded: ToolExecuteResult["content"] = [];
  for (const p of parts) {
    if (p.type === "text") {
      const len = Buffer.byteLength(p.text, "utf8");
      if (usedBytes + len <= TRAJECTORY_RESULT_MAX_BYTES) {
        usedBytes += len;
        bounded.push(p);
      } else {
        const remaining = Math.max(0, TRAJECTORY_RESULT_MAX_BYTES - usedBytes);
        const clipped = Buffer.from(p.text, "utf8")
          .subarray(0, remaining)
          .toString("utf8");
        bounded.push({
          type: "text",
          text: `${clipped}\n…[truncated at 1 MiB trajectory cap]`,
        });
        break;
      }
    } else {
      bounded.push(p);
    }
  }

  return {
    content: bounded,
    returnCode: isError
      ? ToolReturnCode.GenericFailure
      : ToolReturnCode.Success,
  };
}
