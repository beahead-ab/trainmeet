// A cloud save includes the station in use. These drafts stay in the local working copy.
import type { State } from "./api";
import { t } from "./i18n";

export function draftNote(account: State["account"]): string {
  if (!account?.drawing_draft && !account?.parts_draft) return "";
  const where = [account.drawing_draft && t("Rita"), account.parts_draft && t("Dela stationen")].filter(Boolean).join(t(" och "));
  return t("Du har utkast i {where}. Spara i molnet tar bara med det du har tagit i bruk. Utkast försvinner om du byter station, läser in den igen eller loggar ut.", { where });
}

export function leaveQuestion(state: State): string {
  const drafts = draftNote(state.account);
  if (!drafts && !state.account?.changed) return "";
  const name = state.station?.name ?? t("stationen");
  const changes = state.account?.changed ? t("Ändringar som du inte sparat i molnet försvinner.") : "";
  return [t("Vill du lämna arbetskopian av {name}?", { name }), drafts, changes].filter(Boolean).join("\n\n");
}
