import type { Session } from "./types.js";

export function partRenderSignature(part: unknown): string {
  const p = part as Record<string, unknown>;
  switch (p?.type) {
    case "text":
      return `t:${p.text ?? ""}#${p.edited ? 1 : 0}${p.error ? 1 : 0}`;
    case "reasoning":
      return `r:${p.text ?? ""}#${p.durationMs ?? 0}#${p.tokenCount ?? 0}`;
    case "tool_call":
      return `c:${p.id}|${p.name}|${p.status}|${p.argumentsRaw ?? ""}|${JSON.stringify(p.arguments ?? {})}`;
    case "tool_result":
      return `x:${p.toolCallId}|${p.returnCode ?? 0}|${JSON.stringify(p.content ?? [])}`;
    case "attachment":
      return `a:${p.uri}|${p.name ?? ""}|${p.mimeType ?? ""}`;
    case "context_compaction":
      return `f:${p.id}|${p.summary ?? ""}|${p.usedTokensBefore ?? 0}|${p.usedTokensAfter ?? 0}`;
    case "context_clear":
      return `w:${p.id}`;
    case "hosted_tool":
      return `h:${p.id}|${p.name}|${p.status}|${JSON.stringify(p.item ?? {})}`;
    case "model_response":
      return `m:${p.providerScope}|${p.responseId}|${p.stored ? 1 : 0}`;
    default:
      return `?:${JSON.stringify(stableValue(p))}`;
  }
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) out[key] = stableValue(src[key]);
    return out;
  }
  return value;
}

export function messageRenderSignature(msg: unknown): string {
  const record = msg as Record<string, unknown>;
  const parts = Array.isArray(record.parts) ? (record.parts as unknown[]) : [];
  return `${record.role}|${record.id}|${parts.map(partRenderSignature).join(",")}`;
}

function planSig(plan: Session["plan"], sessionPlanDoc: Session["planDoc"]): string {
  if (!plan) return sessionPlanDoc ? `#|${docSig(sessionPlanDoc as DocLike)}` : "-";
  const steps = plan.steps
    .map((s) => `${s.id}:${s.title}:${s.status}:${(s.dependsOn ?? []).join(">")}`)
    .join(",");
  const doc = (sessionPlanDoc ?? plan.planDoc) as DocLike | null | undefined;
  return `${plan.id}|${plan.status}|${steps}|${plan.cardVisible ? 1 : 0}|${plan.updatedAt}|${docSig(doc ?? null)}`;
}

type DocLike = Record<string, unknown>;

function docSig(doc: DocLike | null): string {
  if (!doc) return "-";
  return [
    String(doc.path ?? ""),
    String(doc.summary ?? ""),
    String(doc.updatedAt ?? ""),
    String(doc.revision ?? ""),
    String(doc.approvedRevision ?? ""),
    doc.approvalPending ? "1" : "0",
  ].join("|");
}

export function sessionChromeSignature(session: Session): string {
  return [
    session.id,
    session.status,
    session.progressText ?? "",
    session.reasoningEffort ?? "",
    session.composerInfinite == null ? "" : String(session.composerInfinite),
    session.providerId ?? "",
    session.model ?? "",
    planSig(session.plan, session.planDoc),
    session.pendingUserAsk?.requestId ?? "",
    Boolean(session.pendingUserAsk?.handoffQrPng),
  ].join("\n");
}

export function sessionRenderFingerprint(session: Session): string {
  const msgs = Array.isArray(session.messages) ? session.messages : [];
  return [
    sessionChromeSignature(session),
    msgs.length.toString(),
    ...msgs.map((m) => messageRenderSignature(m)),
  ].join("\n");
}

export class RenderRelevance {
  private fp: string | null = null;

  rendered(snapshot: Session): void {
    this.fp = sessionRenderFingerprint(snapshot);
  }

  reset(): void {
    this.fp = null;
  }

  matches(snapshot: Session): boolean {
    return this.fp !== null && this.fp === sessionRenderFingerprint(snapshot);
  }
}
