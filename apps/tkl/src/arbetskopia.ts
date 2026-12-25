import { tr } from "./i18n";
// A cloud save includes the station in use. These drafts stay in the local working copy.
import type { State } from "./api";

export function draftNote(account: State["account"]): string {
  if (!account?.drawing_draft && !account?.parts_draft) return "";
  const where = [account.drawing_draft && tr("Rita"), account.parts_draft && tr("Dela stationen")].filter(Boolean).join(tr(" och "));
  return tr("Du har utkast i {0}. Spara i molnet tar bara med det du har tagit i bruk. Utkast försvinner om du byter station, läser in den igen eller loggar ut.", where);
}

export function leaveQuestion(state: State): string {
  const drafts = draftNote(state.account);
  if (!drafts && !state.account?.changed) return "";
  const name = state.station?.name ?? tr("stationen");
  const changes = state.account?.changed ? tr("Ändringar som du inte sparat i molnet försvinner.") : "";
  return [tr("Vill du lämna arbetskopian av {0}?", name), drafts, changes].filter(Boolean).join("\n\n");
}
