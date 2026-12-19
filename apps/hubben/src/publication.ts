import type { components } from "../../../contracts/types";

type Published = components["schemas"]["trainmeet.planning-1.published-version"];
const name = (text: unknown) => typeof text === "string" && !!text.trim();

// H83. Keep the version itself even if its optional, private details are
// incomplete. Old versions and public responses do not carry these fields.
export function publicationOf(version?: Published) {
  const row = version?.publication;
  return row && name(row.author) && name(row.hub_name) &&
    (row.change_note == null || typeof row.change_note === "string") ? row : null;
}
