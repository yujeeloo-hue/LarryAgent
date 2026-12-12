const MULTIMODAL_MODEL =
  /(^|[-_/])(gpt-4o|gpt-5|vision|vl|pixtral|gemini|claude-3|claude-4|kimi|glm-4v|qwen-vl|minimax-m4)([-_/.:]|$)/i;

export function modelSupportsVision(modelId: string): boolean {
  return MULTIMODAL_MODEL.test(modelId.trim());
}
