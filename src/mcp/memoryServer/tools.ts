import type { JsonObject } from "../../shared/jsonTypes.js";
import { loadUserMemory } from "../../memory/store.js";
import { loadProjectDoc } from "../../projectMemory/docsStore.js";
import {
  composeProjectMemoryWrite,
  loadProjectMemory,
  setProjectMemoryBody,
} from "../../projectMemory/store.js";
import type { ProjectDocId } from "../../projectMemory/types.js";

function isProjectDocId(value: string): value is ProjectDocId {
  return value === "worklog" || value === "handoff" || value === "pitfalls";
}

export type SharedMemoryHistoryHit = {
  sessionId: string;
  title: string;
  engine: string;
  updatedAt: number;
  snippet: string;
};

export type LarryMemoryMcpDeps = {
  searchHistory?: (query: string, workspacePath: string) => SharedMemoryHistoryHit[];
  loadUserMemory?: typeof loadUserMemory;
  loadProjectMemory?: typeof loadProjectMemory;
  loadProjectDoc?: typeof loadProjectDoc;
  saveProjectNote?: (workspacePath: string, note: string) => Promise<void>;
};

export type McpToolDefinition = {
  name: string;
  description: string;
  inputSchema: JsonObject;
};

export const LARRY_MEMORY_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "larry_memory_get_context",
    description:
      "Read Larry Agent's shared user profile and project memory for the current workspace.",
    inputSchema: {
      type: "object",
      properties: {
        workspacePath: {
          type: "string",
          description: "Optional workspace root path override; defaults to current session directory.",
        },
      },
    },
  },
  {
    name: "larry_memory_read_doc",
    description:
      "Read a Larry shared project memory document (worklog, handoff, or pitfalls) for the workspace.",
    inputSchema: {
      type: "object",
      properties: {
        doc: {
          type: "string",
          enum: ["worklog", "handoff", "pitfalls"],
          description: "Document identifier to read.",
        },
        workspacePath: {
          type: "string",
          description: "Optional workspace root path override.",
        },
      },
      required: ["doc"],
    },
  },
  {
    name: "larry_memory_save_note",
    description:
      "Persist an architectural decision, pitfall, or handoff summary into Larry Agent's shared project memory so Larry and other local CLI agents share it.",
    inputSchema: {
      type: "object",
      properties: {
        note: {
          type: "string",
          description: "Concise markdown note to merge into project memory.",
        },
        workspacePath: {
          type: "string",
          description: "Optional workspace root path override.",
        },
      },
      required: ["note"],
    },
  },
  {
    name: "larry_memory_search_history",
    description:
      "Search recent Larry Agent and CLI agent session summaries in this workspace by keyword.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Keyword or phrase to search for.",
        },
        workspacePath: {
          type: "string",
          description: "Optional workspace root path override.",
        },
      },
      required: ["query"],
    },
  },
];

export type McpToolCallResult = {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
};

export async function handleLarryMemoryToolCall(
  name: string,
  args: Record<string, unknown>,
  defaultWorkspacePath: string,
  deps: LarryMemoryMcpDeps = {},
): Promise<McpToolCallResult> {
  const workspacePath =
    typeof args.workspacePath === "string" && args.workspacePath.trim()
      ? args.workspacePath.trim()
      : defaultWorkspacePath;

  const readUser = deps.loadUserMemory ?? loadUserMemory;
  const readProject = deps.loadProjectMemory ?? loadProjectMemory;
  const readDoc = deps.loadProjectDoc ?? loadProjectDoc;

  try {
    if (name === "larry_memory_get_context") {
      const [user, project] = await Promise.all([
        readUser().catch(() => ({ profile: "", updatedAt: 0, empty: true })),
        workspacePath
          ? readProject(workspacePath).catch(() => ({
              workspacePath,
              body: "",
              updatedAt: 0,
              empty: true,
              filePath: "",
            }))
          : Promise.resolve({
              workspacePath: "",
              body: "",
              updatedAt: 0,
              empty: true,
              filePath: "",
            }),
      ]);
      const sections: string[] = [];
      if (!user.empty) {
        sections.push(`## User Profile\n${user.profile.trim()}`);
      }
      if (!project.empty) {
        sections.push(`## Project Memory (${workspacePath})\n${project.body.trim()}`);
      }
      const text =
        sections.length > 0
          ? sections.join("\n\n")
          : "No shared Larry memory recorded yet for this workspace.";
      return { content: [{ type: "text", text }] };
    }

    if (name === "larry_memory_read_doc") {
      const doc = typeof args.doc === "string" ? args.doc.trim() : "";
      if (!isProjectDocId(doc)) {
        return {
          isError: true,
          content: [{ type: "text", text: `Invalid doc id "${doc}". Expected worklog, handoff, or pitfalls.` }],
        };
      }
      if (!workspacePath) {
        return {
          isError: true,
          content: [{ type: "text", text: "workspacePath is required." }],
        };
      }
      const body = await readDoc(workspacePath, doc as ProjectDocId);
      return {
        content: [
          {
            type: "text",
            text: body.trim() || `No ${doc} entries recorded yet for ${workspacePath}.`,
          },
        ],
      };
    }

    if (name === "larry_memory_save_note") {
      const note = typeof args.note === "string" ? args.note.trim() : "";
      if (!note) {
        return {
          isError: true,
          content: [{ type: "text", text: "note must be a non-empty string." }],
        };
      }
      if (!workspacePath) {
        return {
          isError: true,
          content: [{ type: "text", text: "workspacePath is required." }],
        };
      }
      if (deps.saveProjectNote) {
        await deps.saveProjectNote(workspacePath, note);
      } else {
        const composed = await composeProjectMemoryWrite(workspacePath, note, "merge", null);
        if (composed) {
          await setProjectMemoryBody(workspacePath, composed.nextBody);
        }
      }
      return {
        content: [{ type: "text", text: `Saved shared note to Larry project memory (${workspacePath}).` }],
      };
    }

    if (name === "larry_memory_search_history") {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) {
        return {
          isError: true,
          content: [{ type: "text", text: "query must be a non-empty string." }],
        };
      }
      const hits = deps.searchHistory?.(query, workspacePath) ?? [];
      if (hits.length === 0) {
        return {
          content: [{ type: "text", text: `No matching session history for "${query}".` }],
        };
      }
      const lines = hits.slice(0, 10).map(
        (h) => `- [${h.engine}] ${h.title} (${new Date(h.updatedAt).toISOString()}): ${h.snippet}`,
      );
      return { content: [{ type: "text", text: lines.join("\n") }] };
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: err instanceof Error ? err.message : String(err),
        },
      ],
    };
  }
}
