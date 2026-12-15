// A cloud save includes the station in use. These drafts stay in the local working copy.
import type { State } from "./api";

export function draftNote(account: State["account"]): string {
  if (!account?.drawing_draft && !account?.parts_draft) return "";
  const where = [account.drawing_draft && "Rita", account.parts_draft && "Dela stationen"].filter(Boolean).join(" och ");
  return `Du har utkast i ${where}. Spara i molnet tar bara med det du har tagit i bruk. Utkast försvinner om du byter station, läser in den igen eller loggar ut.`;
}

export function leaveQuestion(state: State): string {
  const drafts = draftNote(state.account);
  if (!drafts && !state.account?.changed) return "";
  const name = state.station?.name ?? "stationen";
  const changes = state.account?.changed ? "Ändringar som du inte sparat i molnet försvinner." : "";
  return [`Vill du lämna arbetskopian av ${name}?`, drafts, changes].filter(Boolean).join("\n\n");
}
