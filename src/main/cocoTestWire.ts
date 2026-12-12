type OfferedTools = { tools?: readonly { function?: { name?: string } }[] };

export function isCocoConversationRequest(request: OfferedTools): boolean {
  return request.tools?.some(tool => tool.function?.name === "coco_context") === true;
}
