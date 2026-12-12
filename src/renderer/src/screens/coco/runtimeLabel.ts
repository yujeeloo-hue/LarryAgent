import type { CocoJob, CocoSnapshot } from "../../../../coco/types.js";
import { t } from "../../../../i18n/t.js";

type RuntimeSnapshot = Pick<CocoSnapshot, "state" | "activeJob" | "planningJob" | "executionJob" | "chatJob" | "chat" | "pendingPlans" | "backgroundTasks" | "work">;

const JOB_LABELS: Record<CocoJob["kind"], string> = {
  chat: t("CoCo is responding"),
  greet: t("CoCo is responding"),
  plan: t("CoCo is planning"),
  execute: t("CoCo is executing"),
  recover: t("CoCo is recovering"),
  verify: t("CoCo is verifying"),
  inspect: t("CoCo is inspecting"),
  report: t("CoCo is reporting"),
  cleanup: t("CoCo is summarizing"),
  followup: t("CoCo is updating"),
  decision: t("CoCo is reviewing"),
  project: t("CoCo is reading projects"),
  autonomous: t("CoCo is following up"),
};
const CHECK_LABELS: Record<string, string> = { plan: JOB_LABELS.plan, recover: JOB_LABELS.recover, verify: JOB_LABELS.verify, inspect: JOB_LABELS.inspect, report: JOB_LABELS.report, retention: JOB_LABELS.cleanup, decide: JOB_LABELS.decision, project: JOB_LABELS.project };

export function cocoRuntimeLabel(snapshot: RuntimeSnapshot): string {
  if (snapshot.state === "blocked") return t("CoCo needs attention");
  if (snapshot.state === "stopping") return t("CoCo is stopping");
  if (snapshot.state === "paused") return t("Automatic work is paused");
  if (snapshot.state === "cooldown") return t("Automatic work is cooling down");

  const job = [snapshot.planningJob, snapshot.activeJob, snapshot.executionJob]
    .find(job => job?.status === "running" && !["chat", "greet", "autonomous"].includes(job.kind));
  if (job) return JOB_LABELS[job.kind];
  if (snapshot.pendingPlans?.some(plan => plan.status === "running")) return JOB_LABELS.plan;
  const check = snapshot.backgroundTasks?.find(task => task.status === "running" && task.purpose !== "greet");
  if (check) return CHECK_LABELS[check.purpose] ?? t("CoCo is checking");
  if (snapshot.state === "working") {
    const work = snapshot.work.find(work => !work.waitingForSession && !work.budgetHold && ["executing", "recovering", "verifying"].includes(work.status));
    if (work) return work.status === "verifying" ? JOB_LABELS.verify : work.status === "recovering" ? JOB_LABELS.recover : JOB_LABELS.execute;
  }

  if (snapshot.chat?.approval) return t("Awaiting tool approval");
  if (snapshot.chat?.question) return t("Awaiting your answer");
  const chatJob = snapshot.chatJob ?? snapshot.activeJob;
  if (chatJob?.status === "running" && chatJob.kind === "autonomous") return JOB_LABELS.autonomous;
  if (snapshot.chat ? snapshot.chat.status === "running" : chatJob?.status === "running" && ["chat", "greet"].includes(chatJob.kind)) return JOB_LABELS.chat;
  return snapshot.state === "working" ? t("CoCo is preparing") : t("Ready for your next goal");
}
