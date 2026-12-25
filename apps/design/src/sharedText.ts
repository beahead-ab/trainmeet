import { dictionary } from "./language";

export const en = {
  "Koppla planens spår": "Match the tracks in the plan",
  "Det första svaret i TKL eller Klienter gäller hela träffen.": "The first answer in TKL or Clients applies to the whole meet.",
  "{0} · planens spår {1}": "{0} · track {1} in the plan",
  "Kopplat till {0} i träffen. Spåret saknas i den här stationen. Anslut med den stationsversion som har spåret.":
    "Matched to {0} at this meet. This station has no such track. Connect using the station version that includes it.",
  "Förra gången valdes {0}": "Last choice: {0}",
  "Välj spår i stationen": "Choose a station track",
  "Koppla {0}": "Match {0}",
  "Koppla": "Match",
  "Saldot räcker inte.": "You don’t have enough tokens.",
  "Köp fler tokens i TrainMeet ID": "Buy more tokens in TrainMeet ID",
  "eller": "or",
  "koppla in egen AI": "connect your own AI",
  " (+{0} dygn)": " (+{0} days)",
  " (+1 dygn)": " (+1 day)",
  "ankomst": "arrival",
  "avgång": "departure",
  "ny {0} {1}": "new {0} {1}",
  "{0} {1} borttagen": "{0} {1} removed",
  "{0} {1} till {2}": "{0} {1} to {2}",
  "dygn {0} till {1}": "day {0} to {1}",
  "spår {0} till {1}": "track {0} to {1}",
  "ej angivet": "unassigned",
  "nytt spår {0}": "new track {0}",
  "kl. {0}, {1}": "at {0}, {1}",
} as const;

export const { tr } = dictionary(en);
