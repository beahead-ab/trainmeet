// Display names keyed by the contract's stable IDs. Do not translate a club,
// a user-defined profile, a module name, a download filename or a URL.
import { language } from "@trainmeet/design";
import type { GableProfile, Library, PhotoConsent, PhotoMeasure } from "./api";
import type { Surface } from "./landskapapi";
import { tr } from "./i18n";

export function libraryName(library: Library) {
  if (language() === "sv" || library.kind === "club") return library.name;
  if (library.kind === "mine") return tr("Mitt modulbibliotek");
  if (library.kind === "all") return tr("Alla moduler jag ser");
  if (library.kind === "shared") return tr("Delade med mig");
  return library.name;
}

const builtIn: Record<string, string> = {
  "h0-fremo-enkelspar": "FREMO single track",
  "h0-fremo-dubbelspar": "FREMO double track",
  "h0-mmm-enkelspar": "MMM single track",
  "h0-mmm-dubbelspar": "MMM double track",
  "h0-mmm-fyrspar": "MMM four tracks",
  "h0-usms-enkelspar": "USMS single track",
  "n-fremo-enkelspar": "FREMO N single track",
  "n-fremo-dubbelspar": "FREMO N double track",
  "0-fremo-spur-0-enkelspar": "FREMO Spur 0 single track",
};

function preset(id: string): string | undefined {
  if (/^(h0|n|0)-enkelspar$/.test(id)) return tr("Enkelspår");
  if (/^(h0|n|0)-dubbelspar$/.test(id)) return tr("Dubbelspår");
  return Object.hasOwn(builtIn, id) ? builtIn[id] : undefined;
}

export function profileName(profile: Pick<GableProfile, "id" | "name" | "kind">) {
  if (profile.kind === "own" || language() === "sv") return profile.name;
  return preset(profile.id) ?? profile.name;
}

export function profileNote(profile: GableProfile) {
  if (language() === "sv" || profile.kind === "own" || !profile.note) return profile.note;
  if (profile.kind === "general") return tr("Läge och spåravstånd anges per modul.");
  if (!preset(profile.id)) return profile.note;
  if (profile.id === "h0-mmm-enkelspar") return tr("Spåret 140 mm från Kant 1.");
  if (profile.id === "h0-mmm-dubbelspar") return tr("Dubbelspår: 140 mm från Kant 1 + 57 mm.");
  if (profile.id === "h0-mmm-fyrspar" && !profile.read) return tr("140 / 197 / 283 / 340 mm från Kant 1, läses in före lanseringen.");
  if (profile.read) return profile.note;
  return profile.tracks === 1
    ? tr("Normmått läses in före lanseringen. Kant 1 → spår 1 per modul.")
    : tr("Normmått läses in före lanseringen. Lägena per modul.");
}

export function endLabel(gable: { label: string; profile?: string | null } | undefined): string {
  if (!gable) return "";
  if (language() === "sv") return gable.label;
  if (gable.profile) return preset(gable.profile) ?? gable.label;
  if (gable.label === "Utan spår") return tr("Utan spår");
  const count = /^Egen gavel · (\d+) spår$/.exec(gable.label)?.[1];
  if (count === "1") return tr("Egen gavel · 1 spår");
  return count ? tr("Egen gavel · {0} spår", count) : gable.label;
}

export function downloadName(name: string) {
  if (name === "DXF, hela stationen") return tr("DXF, hela stationen");
  if (name === "Gavelprofiler (CSV)") return tr("Gavelprofiler (CSV)");
  if (name === "Växellista (CSV)") return tr("Växellista (CSV)");
  return name.startsWith("DXF, modul ") ? tr("DXF, modul {0}", name.slice("DXF, modul ".length)) : name;
}

export function versionLabel(version: { version: number; label: string }) {
  if (version.label === `Godkänd version ${version.version}`) return tr("Godkänd version {0}", version.version);
  if (version.label === `Utkastet, version ${version.version}`) return tr("Utkastet, version {0}", version.version);
  return version.label;
}

const surfaces: Record<Surface, string> = {
  grass: "Grass", ballast: "Ballast", ground: "Ground and roads", platform: "Platform",
  water: "Water", building: "Building", trees: "Bushes and trees", path: "Path", unknown: "Unknown surface",
};

export function surfaceName(surface: Surface, original: string) {
  return language() === "en" ? surfaces[surface] ?? original : original;
}

export function measureLabel(measure: PhotoMeasure) {
  if (language() === "sv") return measure.label;
  if (measure.key === "langd") return tr("Längd");
  if (measure.key === "bredd") return tr("Bredd");
  if (measure.key === "proportion") return tr("Proportion längd/bredd");
  if (measure.gable && measure.track) return tr("Gavel {0} · spår {1}", measure.gable, measure.track);
  return measure.label;
}

type Recipient = Pick<PhotoConsent, "sent_to" | "own_ai">;
export function recipient(consent?: Recipient | null) {
  if (!consent || language() === "sv") return consent?.sent_to;
  if (consent.sent_to === "TrainMeets AI: Claude hos Anthropic, utanför EU") {
    return tr("TrainMeets AI: Claude hos Anthropic, utanför EU");
  }
  if (consent.own_ai && consent.sent_to === `din egen AI (${consent.own_ai})`) return tr("din egen AI ({0})", consent.own_ai);
  return consent.sent_to;
}

// The server owns the terms. If the disclosure changes, show the full new text
// rather than promising anything based on a previous version.
export function disclosure(consent?: (Recipient & Pick<PhotoConsent, "text">) | null) {
  if (!consent || language() === "sv") return consent?.text;
  const original = `Mätbilden av modulen, utan platsuppgifter och annan metadata, skickas till ${consent.sent_to}. AI:n svarar bara på vilka spår som hänger ihop; alla mått räknar CAD fram själv.`;
  return consent.text === original
    ? tr("Mätbilden av modulen, utan platsuppgifter och annan metadata, skickas till {0}. AI:n svarar bara på vilka spår som hänger ihop; alla mått räknar CAD fram själv.", recipient(consent))
    : consent.text;
}
