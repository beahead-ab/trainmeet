import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Account, TransferOffer, TransferState } from "./api";
import type { Ctx } from "./common";
import { text } from "./i18n";
import { OffersView, TransferView } from "./Transfer";

const ctx = (language: "sv" | "en" = "sv"): Ctx => ({ t: (key, vars) => text(language, key, vars), language });
const b: Account = { id: "8a3e1f0c-2222-5222-8333-944455556666", name: "Provkonto B", initials: "PB" };
const pending: TransferState = {
  id: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
  status: "pending",
  to_name: "Provkonto B",
  created_at: "2026-11-23T12:00:00Z",
};

describe("the transfer", () => {
  it("tells the owner what follows and what does not, and waits for a yes", () => {
    const html = renderToStaticMarkup(
      <TransferView
        ctx={ctx()}
        vehicleName="Rc6 1340"
        state={pending}
        accounts={[b]}
        emailMode={false}
        open={false}
        email=""
        chosen={null}
        busy={false}
        error={null}
      />,
    );
    expect(html).toContain("Överlåt");
    expect(html).toContain("Kortet och bilderna följer med");
    expect(html).toContain("Anteckningen, platsen och taggen följer inte med");
    expect(html).toContain("Väntar på att Provkonto B tackar ja.");
    expect(html).toContain("Avbryt erbjudandet");
  });

  it("asks for an e-mail address when the login is TrainMeet ID", () => {
    const html = renderToStaticMarkup(
      <TransferView
        ctx={ctx()}
        vehicleName="Rc6 1340"
        state={null}
        accounts={null}
        emailMode
        open
        email=""
        chosen={null}
        busy={false}
        error={null}
      />,
    );
    expect(html).toContain("E-postadress");
    expect(html).toContain("Adressen sparas inte.");
    expect(html).toContain("Skicka erbjudandet");
  });

  it("shows the new owner the mini card and who offers", () => {
    const offer: TransferOffer = {
      id: "2b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
      from_name: "Provkonto A",
      litt: "Rc6",
      number: "1340",
      kind: "locomotive",
      operator: "SJ",
      scale: "H0",
      thumbnail: null,
      created_at: "2026-11-23T12:00:00Z",
    };
    const html = renderToStaticMarkup(<OffersView ctx={ctx()} offers={[offer]} />);
    expect(html).toContain("Fordon som erbjuds dig");
    expect(html).toContain("Provkonto A vill överlåta Rc6 1340 till dig.");
    expect(html).toContain("Tacka ja");
    expect(html).toContain("Tacka nej");
  });
});
