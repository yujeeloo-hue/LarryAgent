import { createHash } from "node:crypto";
import type { OpenAiCompatibleClientConfig } from "./types.js";
import { modelEndpoint, resolveLlmApiProtocol } from "./apiProtocol.js";

export function reasoningScopeForClient(client: OpenAiCompatibleClientConfig): string {
  const endpoint = modelEndpoint(client);
  const identity = [endpoint, client.model, client.apiKey];
  const protocol = resolveLlmApiProtocol(client);
  if (protocol !== "chat_completions") identity.push(protocol);
  return createHash("sha256")
    .update(JSON.stringify(identity))
    .digest("hex");
}
