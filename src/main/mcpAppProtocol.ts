import { protocol } from "electron";
import {
  MCP_APP_HOST,
  MCP_APP_SCHEME,
  MCP_APP_SCHEME_PRIVILEGES,
  clearMcpAppDocuments,
  registerMcpAppDocument,
  resolveMcpAppDocumentResponse,
} from "./mcpAppProtocolGate.js";

export {
  MCP_APP_HOST,
  MCP_APP_SCHEME,
  MCP_APP_SCHEME_PRIVILEGES,
  clearMcpAppDocuments,
  registerMcpAppDocument,
  resolveMcpAppDocumentResponse,
};

export function installMcpAppProtocolHandler(): void {
  protocol.handle(MCP_APP_SCHEME, (request) => {
    const res = resolveMcpAppDocumentResponse(request.url, request.method);
    return new Response(res.body, { status: res.status, headers: res.headers });
  });
}
