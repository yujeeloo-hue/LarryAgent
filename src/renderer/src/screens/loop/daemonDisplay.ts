import type { DaemonDisplay } from "./LoopView.js";
import { t } from "../../../../i18n/t.js";

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, { hour12: false });
}

export function daemonToDisplay(status: LoopsDaemonView): DaemonDisplay {
  if (status.inApp) {
    if (status.state === "running") {
      const parts: string[] = [];
      if (status.pid != null) parts.push(`pid ${status.pid}`);
      if (status.daemonVersion) parts.push(`v${status.daemonVersion}`);
      if (status.heartbeatAt != null) {
        parts.push(`heartbeat ${formatClock(status.heartbeatAt)}`);
      } else {
        parts.push(t("no heartbeat yet"));
      }
      return {
        tone: status.heartbeatStale ? "stale" : "running",
        label: status.heartbeatStale ? t("Heartbeat stale") : t("Running"),
        detail: parts.join(" · "),
        action: "stop",
        actionLabel: t("Stop"),
      };
    }
    return {
      tone: "stopped",
      label: t("Stopped"),
      detail: status.stoppedByUser
        ? t("Stopped from the app — loops only run while the scheduler is started.")
        : t("Scheduler not running — loops will start when Larry Agent is open."),
      action: "ensure",
      actionLabel: t("Start"),
    };
  }
  if (status.state === "running") {
    const parts: string[] = [];
    if (status.pid != null) parts.push(`pid ${status.pid}`);
    if (status.daemonVersion) parts.push(`v${status.daemonVersion}`);
    if (status.heartbeatAt != null) {
      parts.push(`heartbeat ${formatClock(status.heartbeatAt)}`);
    } else {
      parts.push(t("no heartbeat yet"));
    }
    if (status.heartbeatStale) {
      return {
        tone: "stale",
        label: t("Heartbeat stale"),
        detail: parts.join(" · "),
        action: "stop",
        actionLabel: t("Stop"),
      };
    }
    return {
      tone: "running",
      label: t("Running"),
      detail: parts.join(" · "),
      action: "stop",
      actionLabel: t("Stop"),
    };
  }
  if (status.plistExists) {
    if (status.stoppedByUser) {
      return {
        tone: "stopped",
        label: t("Stopped"),
        detail:
          t("Stopped from the app — loops only run while the daemon is started."),
        action: "ensure",
        actionLabel: t("Start"),
      };
    }
    const parts: string[] = [];
    if (status.state) parts.push(`launchd: ${status.state}`);
    if (status.lastError) parts.push(`last error: ${status.lastError}`);
    return {
      tone: "stopped",
      label: t("Stopped"),
      detail: parts.length > 0 ? parts.join(" · ") : t("Installed but not running"),
      action: "ensure",
      actionLabel: t("Start"),
    };
  }
  return {
    tone: "missing",
    label: t("Not installed"),
    detail:
      t("The background scheduler is not installed. Install it to keep loops running while Larry Agent is closed."),
    action: "ensure",
    actionLabel: t("Install & Enable"),
  };
}
