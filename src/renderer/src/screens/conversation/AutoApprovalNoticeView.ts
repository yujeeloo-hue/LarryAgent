import { Ban, Check } from "lucide";
import { t } from "../../../../i18n/t.js";
import { createLucideIcon } from "../../ui/originalIcons.js";

type Verdict = "approved" | "denied";

type AutoApprovalDecision = {
  requestId: string;
  toolName: string;
  verdict: Verdict;
  reason: string;
};

type DecisionGroup = {
  latest: AutoApprovalDecision;
  requestIds: Set<string>;
  timer: ReturnType<typeof setTimeout>;
};

const NOTICE_LIFETIME_MS: Record<Verdict, number> = { approved: 4000, denied: 7000 };
const FADE_OUT_MS = 150;

export class AutoApprovalNoticeView {
  readonly root = document.createElement("div");
  private readonly groups = new Map<Verdict, DecisionGroup>();
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.root.className = "conversation-auto-decisions";
    this.root.setAttribute("role", "status");
    this.root.setAttribute("aria-atomic", "true");
  }

  show(decision: AutoApprovalDecision): void {
    const { verdict } = decision;
    const previous = this.groups.get(verdict);
    clearTimeout(previous?.timer);
    const requestIds = previous?.requestIds ?? new Set<string>();
    requestIds.add(decision.requestId);
    const timer = setTimeout(() => {
      this.groups.delete(verdict);
      this.render();
    }, NOTICE_LIFETIME_MS[verdict]);
    this.groups.set(verdict, { latest: decision, requestIds, timer });
    this.render();
  }

  destroy(): void {
    for (const group of this.groups.values()) clearTimeout(group.timer);
    this.groups.clear();
    clearTimeout(this.fadeTimer);
    this.root.replaceChildren();
  }

  private render(): void {
    clearTimeout(this.fadeTimer);
    const approvals = this.groups.get("approved");
    const denials = this.groups.get("denied");
    const group = denials ?? approvals;
    if (!group) {
      this.root.classList.add("is-leaving");
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        this.root.replaceChildren();
      } else {
        this.fadeTimer = setTimeout(() => this.root.replaceChildren(), FADE_OUT_MS);
      }
      return;
    }

    const decision = group.latest;
    const approved = decision.verdict === "approved";
    const row = document.createElement("div");
    row.className = "conversation-auto-decision";
    row.dataset.verdict = decision.verdict;

    const tool = document.createElement("span");
    tool.className = "conversation-auto-decision-tool";
    tool.textContent = decision.toolName;

    const verdict = document.createElement("span");
    verdict.className = "conversation-auto-decision-verdict";
    const count = group.requestIds.size;
    if (approvals && denials) {
      const approvedLabel = t("{count} approved", { count: approvals.requestIds.size });
      const deniedLabel = t("{count} denied", { count: denials.requestIds.size });
      verdict.textContent = `${approvedLabel} · ${deniedLabel}`;
    } else if (count > 1) {
      verdict.textContent = approved ? t("{count} approved", { count }) : t("{count} denied", { count });
    } else {
      verdict.textContent = approved ? t("Approved") : t("Denied");
    }

    const reason = document.createElement("span");
    reason.className = "conversation-auto-decision-reason";
    reason.textContent = decision.reason;
    row.append(createLucideIcon(approved ? Check : Ban, { size: 12 }), tool, verdict, reason);
    this.root.classList.remove("is-leaving");
    this.root.replaceChildren(row);
  }
}
