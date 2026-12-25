import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { helpHref, Shell, switcherApps, type ShellProps } from "./App";
import { routeFor } from "./routes";
import { LIST, SESSION } from "./testdata";

const LIBRARIES = [
  { id: "mine", name: "Mitt modulbibliotek", kind: "mine" as const, club: null, may_add: true },
  { id: "club:5a1f0c3e-89a0-4d2b-9e1f-7a6b5c4d3e2f", name: "Provklubben", kind: "club" as const, club: "5a1f0c3e-89a0-4d2b-9e1f-7a6b5c4d3e2f", may_add: true },
  { id: "all", name: "Alla moduler jag ser", kind: "all" as const, club: null, may_add: false },
];

function render(overrides: Partial<ShellProps> = {}): string {
  return renderToStaticMarkup(
    <Shell
      route={routeFor("/moduler")}
      host="cad.trainmeet.se"
      path="/moduler"
      session={SESSION}
      version={{ product: "TrainMeet CAD", version: "0.1.0", commit: "abcdef1234", pr: 301, title: "CAD", built: null }}
      libraries={LIBRARIES}
      library="mine"
      scale="H0"
      list={LIST}
      {...overrides}
    />,
  );
}

describe("the header", () => {
  it("has the sign, CAD in dots, the library with its chooser and the three tabs", () => {
    const html = render();
    expect(html).toContain('aria-label="TrainMeet CAD"');
    expect(html).toContain('class="tm-skylt"');
    expect(html).toContain("Mitt modulbibliotek</option>");
    expect(html).toContain("Provklubben</option>");
    expect(html).toContain("Alla moduler jag ser</option>");
    expect(html).toMatch(/<select class="cad-skala">.*H0.*N.*0/);
    for (const tab of ["Moduler", "Anläggningar", "Gavelprofiler"]) expect(html).toContain(`>${tab}</a>`);
    expect(html).toContain('href="/moduler" aria-current="page"');
  });

  it("then the token balance, the app switcher and the account", () => {
    const html = render();
    expect(html).toContain('<a class="cad-saldo" href="https://id.trainmeet.se/tokens">◎ 86 tokens</a>');
    expect(html).toContain('aria-label="Byt app"');
    expect(html).toContain('aria-label="PA, Kontomenyn, Provkonto A"');
    expect(html).toContain("Provinloggning i testmiljön");
    expect(html).toContain("Hjälp och fel");
    expect(html).toContain(helpHref(SESSION.help_url!, "/moduler", { product: "TrainMeet CAD", version: "0.1.0", commit: "abcdef1234", pr: 301, title: "CAD", built: null }).replaceAll("&", "&amp;"));
    expect(html).toContain("Logga ut");
    expect(html).toContain("TrainMeet CAD · Version 0.1.0");
  });

  it("links to Lokföraren on the Hub only with the role from ID (KONTO-38)", () => {
    const driver = (apps: ReturnType<typeof switcherApps>) => apps.find((a) => a.product === "LOKFÖRAREN");
    expect(driver(switcherApps("cad.trainmeet.se", ["driver"]))?.href).toBe("https://hub.trainmeet.se/lokforaren/");
    expect(driver(switcherApps("cad.trainmeet.se", ["catalog", "id"]))).toBeUndefined();
    expect(driver(switcherApps("cad.trainmeet.se", null))?.href).toBeUndefined();
    expect(driver(switcherApps("private.example.org", ["driver"]))?.href).toBeUndefined();
  });

  it("puts CAD in the app switcher, with the public addresses", () => {
    const apps = switcherApps("cad.trainmeet.se", ["hub", "catalog", "id"]);
    expect(apps.map((a) => a.product)).toEqual(["HUB", "CAD", "CATALOG", "ID"]);
    expect(apps.find((a) => a.product === "CATALOG")?.href).toBe("https://catalog.trainmeet.se");
    expect(apps.find((a) => a.product === "CAD")?.href).toBeUndefined();
    expect(apps[0]?.href).toBe("https://hub.trainmeet.se");
    expect(switcherApps("cad.trainmeet.se").find((a) => a.product === "TKL")?.href).toBe("https://tkl.trainmeet.se");
    expect(switcherApps("cad.trainmeet.app").every((a) => a.href === undefined)).toBe(true);
  });
});

describe("logging in", () => {
  it("lists the trial accounts", () => {
    const html = render({ session: { ...SESSION, account: null }, trialAccounts: [SESSION.account!] });
    expect(html).toContain("Logga in i TrainMeet CAD");
    expect(html).toContain("Välj ett provkonto");
    expect(html).toContain(">Provkonto A</button>");
  });

  it("goes to TrainMeet ID and back to the page, never to another site", () => {
    const id = { ...SESSION, account: null, login: "id" as const };
    const html = render({ route: routeFor("/logga-in"), session: id, search: "?next=%2Fgavelprofiler&inloggning=fel" });
    expect(html).toContain('href="/api/cad/1/id/login?next=%2Fgavelprofiler&amp;lang=sv"');
    expect(html).toContain('role="alert"');
    const elsewhere = render({ route: routeFor("/logga-in"), session: id, search: "?next=%2F%2Felak.example" });
    expect(elsewhere).toContain('href="/api/cad/1/id/login?next=%2Fmoduler&amp;lang=sv"');
  });
});

describe("Anläggningar", () => {
  it("fetches the assemblies under its own tab, and so do an assembly and Till TKL Studio", () => {
    const html = render({ route: routeFor("/anlaggningar") });
    expect(html).toContain("Hämtar anläggningarna …");
    expect(html).toContain('href="/anlaggningar" aria-current="page"');
    const id = "3c9d7e10-2a4b-4c5d-8e6f-708192a3b4c5";
    expect(routeFor(`/anlaggningar/${id}`)).toEqual({ page: "assembly", id });
    expect(routeFor(`/anlaggningar/${id}/studio`)).toEqual({ page: "studio", id });
    expect(render({ route: routeFor(`/anlaggningar/${id}/studio`) })).toContain('href="/anlaggningar" aria-current="page"');
  });
});
