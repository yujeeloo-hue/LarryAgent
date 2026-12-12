import type { CocoSnapshot } from "../../../../coco/types.js";
import { t } from "../../../../i18n/t.js";
import { button, el } from "./dom.js";

type Budget = CocoSnapshot["budget"];
const count = new Intl.NumberFormat("en-US");
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

export class CocoBudgetView {
  readonly root = el("div", "coco-budget");
  readonly actions = el("div", "coco-overview-actions");
  private readonly used = el("span", "coco-budget-used");
  private readonly limit = el("span", "coco-budget-limit");
  private readonly bar = el("progress", "coco-budget-bar");
  private readonly status = el("span", "coco-budget-status", t("Limit reached"));

  constructor(budget: Budget, dailyLimit: number, onReset?: () => void) {
    const title = el("div", "coco-budget-title");
    title.append(el("h3", "coco-budget-heading", t("Daily token usage")), this.status);
    const amounts = el("span", "coco-budget-amounts");
    amounts.append(this.used, document.createTextNode(" / "), this.limit);
    const header = el("div", "coco-budget-header");
    header.append(title, amounts);
    this.bar.setAttribute("aria-label", t("Daily token usage"));
    this.root.append(header, this.bar, this.actions);
    if (onReset) {
      const reset = button(t("Reset budget"), onReset);
      reset.classList.add("coco-budget-reset");
      this.actions.append(reset);
    }
    this.update(budget, dailyLimit);
  }

  update(budget: Budget, dailyLimit: number): void {
    const ratio = budget.daily / dailyLimit;
    const reached = ratio >= 1;
    const percentage = percent.format(reached ? ratio : Math.min(ratio, .999));
    const used = count.format(budget.daily), limit = count.format(dailyLimit);
    const amounts = t("{used} / {limit} tokens", { used, limit });
    const description = budget.estimated ? t("{amounts} · includes estimates", { amounts }) : amounts;
    this.root.dataset.level = reached ? "reached" : ratio >= .9 ? "near" : "normal";
    this.status.hidden = !reached;
    this.used.textContent = used;
    this.limit.textContent = limit;
    this.bar.setAttribute("max", String(dailyLimit));
    this.bar.setAttribute("value", String(Math.max(0, Math.min(budget.daily, dailyLimit))));
    this.bar.title = description;
    this.bar.setAttribute("aria-valuetext", t("{percentage} used · {description}", { percentage, description }));
  }
}
