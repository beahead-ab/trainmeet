import { checkTranslations, setLanguage } from "@trainmeet/design";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import type { MeetSummary } from "./api";
import { days, KINDS, MODES, plural, sourceType } from "./data";
import { DAY_FULL } from "./graf";
import { en, one, tr } from "./i18n";
import { TraffarPage } from "./Traffar";

afterEach(() => setLanguage("sv"));

it("translates every placeholder, day and type without translating names or keys", () => {
  expect(checkTranslations(en)).toEqual([]);
  setLanguage("en");
  expect(tr("Station för {0}", "Öster {0}")).toBe("Station for Öster {0}");
  expect(days(["mon", "tue", "wed"])).toBe("Mon–Wed");
  expect(DAY_FULL.sun).toBe("Sunday");
  expect(KINDS.shadow_yard).toBe("Fiddle yard");
  expect(MODES.direct).toBe("Direct");
  expect(sourceType("station_lists").name).toBe("Station lists");
  expect(plural(1, one("tåg"), tr("tåg"))).toBe("1 train");
  expect(plural(25, one("tåg"), tr("tåg"))).toBe("25 trains");
  setLanguage("sv");
  expect(days(["mon", "tue", "wed"])).toBe("Mån–Ons");
  expect(DAY_FULL.sun).toBe("Söndag");
  expect(sourceType("station_lists").name).toBe("Stationslistor");
});

it("keeps the destinations, draft and name when the tabs and mobile counts change language", () => {
  const meet = { meet: { id: "varnamo", name: "Värnamo Moduldagar", country: "se", first_date: "2026-11-13" },
    places: 12, trains: 1234, questions: 2, level: 4, versions: [] } as unknown as MeetSummary;
  const show = () => renderToStaticMarkup(<TraffarPage admin meets={[meet]} navigate={() => {}} />);
  const sv = show();
  expect(sv).toContain('data-label="Platser"');
  expect(sv).toContain('href="/planering/varnamo/graf">Graf');
  setLanguage("en");
  const english = show();
  for (const word of ["Värnamo Moduldagar", 'data-label="Places"', 'data-label="Trains"', 'data-label="Questions"',
    "Sweden", "13 Nov 2026", "1,234", "Draft", 'href="/planering/varnamo/graf">Graph', "For drivers"]) expect(english).toContain(word);
  expect(english).not.toMatch(/>Bana<|>Klockan<|>Förarna<|>Versioner<|>Graf</);
  expect(english.match(/href="[^"]+"/g)).toEqual(sv.match(/href="[^"]+"/g));
});
