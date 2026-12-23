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
  private readonly rowEl = document.createElement("div");
  private readonly iconSlot = document.createElement("span");
  private readonly toolEl = document.createElement("span");
  private readonly verdictEl = document.createElement("span");
  private readonly reasonEl = document.createElement("span");
  private readonly groups = new Map<Verdict, DecisionGroup>();
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.root.className = "conversation-auto-decisions";
    this.root.setAttribute("role", "status");
    this.root.setAttribute("aria-atomic", "true");
    this.rowEl.className = "conversation-auto-decision";
    this.iconSlot.className = "conversation-auto-decision-icon";
    this.toolEl.className = "conversation-auto-decision-tool";
    this.verdictEl.className = "conversation-auto-decision-verdict";
    this.reasonEl.className = "conversation-auto-decision-reason";
    this.rowEl.append(this.iconSlot, this.toolEl, this.verdictEl, this.reasonEl);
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
    this.rowEl.remove();
  }

  private render(): void {
    clearTimeout(this.fadeTimer);
    const approvals = this.groups.get("approved");
    const denials = this.groups.get("denied");
    const group = denials ?? approvals;
    if (!group) {
      this.root.classList.add("is-leaving");
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        this.rowEl.remove();
      } else {
        this.fadeTimer = setTimeout(() => this.rowEl.remove(), FADE_OUT_MS);
      }
      return;
    }

    const decision = group.latest;
    const approved = decision.verdict === "approved";
    this.rowEl.dataset.verdict = decision.verdict;
    if (this.iconSlot.dataset.verdict !== decision.verdict) {
      this.iconSlot.dataset.verdict = decision.verdict;
      this.iconSlot.replaceChildren(createLucideIcon(approved ? Check : Ban, { size: 12 }));
    }
    this.toolEl.textContent = decision.toolName;

    const count = group.requestIds.size;
    if (approvals && denials) {
      const approvedLabel = t("{count} approved", { count: approvals.requestIds.size });
      const deniedLabel = t("{count} denied", { count: denials.requestIds.size });
      this.verdictEl.textContent = `${approvedLabel} · ${deniedLabel}`;
    } else if (count > 1) {
      this.verdictEl.textContent = approved ? t("{count} approved", { count }) : t("{count} denied", { count });
    } else {
      this.verdictEl.textContent = approved ? t("Approved") : t("Denied");
    }

    this.reasonEl.textContent = decision.reason;
    this.root.classList.remove("is-leaving");
    if (this.rowEl.parentElement !== this.root) {
      this.root.append(this.rowEl);
    }
  }
}
