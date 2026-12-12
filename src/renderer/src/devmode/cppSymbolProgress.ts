import { t } from "../../../i18n/t.js";
export function formatCppSymbolIndexProgress(
  filesDone: number,
  filesTotal: number,
): string {
  if (!Number.isFinite(filesTotal) || filesTotal <= 0) {
    return t("Scanning symbols…");
  }
  const done = Math.max(0, Math.floor(filesDone));
  const total = Math.floor(filesTotal);
  return t("Scanning symbols… {done} / {total}", { done: done.toLocaleString("en-US"), total: total.toLocaleString("en-US") });
}
