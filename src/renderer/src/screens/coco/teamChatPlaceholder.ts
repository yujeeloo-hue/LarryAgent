import { t } from "../../../../i18n/t.js";

/**
 * Composer hints from longest to shortest.
 *
 * The chat column can get narrow (280px, 220px on small windows) where the full
 * hint wraps and the second line is clipped away by the one-row composer, so the
 * view keeps the longest variant that still fits a single line.
 */
export function teamChatPlaceholderTiers(running: boolean, hasPeers: boolean): string[] {
  if (running) {
    return [
      ...(hasPeers ? [t("Queue a message for CoCo or @mention a teammate or device…")] : []),
      t("Queue a message for CoCo or @mention a teammate…"),
      t("Queue for CoCo or @mention…"),
      t("Queue for CoCo…"),
    ];
  }
  return [
    ...(hasPeers ? [t("Message CoCo or @mention a teammate or device…")] : []),
    t("Message CoCo or @mention a teammate…"),
    t("Message CoCo or @mention…"),
    t("Message CoCo…"),
  ];
}
