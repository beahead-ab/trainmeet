// The design system's own texts in English (ST10), with the Swedish text as the key.
import { texts } from "./sprak";

export const en = {
  // tokens.tsx
  "Saldot räcker inte.": "The balance is not enough.",
  "Köp fler tokens i TrainMeet ID": "Buy more tokens in TrainMeet ID",
  eller: "or",
  "koppla in egen AI": "connect your own AI",
  // NewVersion.tsx
  "TrainMeet har fått en ny version sedan du öppnade sidan. Spara det du håller på med och ladda om.":
    "TrainMeet has a new version since you opened this page. Save what you are working on and reload.",
  "Ladda om": "Reload",
  // TrackQuestions.tsx
  "Koppla planens spår": "Connect the tracks of the plan",
  "Det första svaret i TKL eller Klienter gäller hela träffen.": "The first answer in TKL or Clients applies to the whole meet.",
  "{place} · planens spår {track}": "{place} · track {track} of the plan",
  "Kopplat till {track} i träffen. Spåret saknas i den här stationen. Anslut med den stationsversion som har spåret.":
    "Connected to {track} in the meet. This station does not have the track. Connect with the station version that has it.",
  "Förra gången valdes {track}": "Last time {track} was chosen",
  "Välj spår i stationen": "Choose a track in the station",
  "Koppla {title}": "Connect {title}",
  Koppla: "Connect",
  // planChange.ts
  " (+{offset} dygn)": " (+{offset} days)",
  ankomst: "arrival",
  avgång: "departure",
  "ny {label} {next}": "new {label} {next}",
  "{label} {old} borttagen": "{label} {old} removed",
  "{label} {old} till {next}": "{label} {old} to {next}",
  "dygn {old} till {next}": "day {old} to {next}",
  "ej angivet": "not given",
  "spår {old} till {next}": "track {old} to {next}",
  "nytt spår {next}": "new track {next}",
  "kl. {at}, {track}": "at {at}, {track}",
} as const satisfies Record<string, string>;

export const t = texts(en);
