import { afterEach, describe, expect, it, vi } from "vitest";
import { planning, reviewConflict, reviewWrite } from "./api";

function answer(body: string, status = 200) {
  const send = vi.fn(async () => new Response(body, { status }));
  vi.stubGlobal("fetch", send);
  return send;
}

afterEach(() => vi.unstubAllGlobals());

const draft = { meet: { id: "m", name: "Grimslöv" }, revision: 2 };
const version = { meet: "m", number: 4, published: "2026-12-18T10:00:00Z", checksum: "a".repeat(64) };

describe("Planering only acts on answers for the meet it asked for", () => {
  it.each(['{"meet":', "null", "{}", "[]", "<html>Vänta</html>",
    '{"meet":{"id":"m","name":{}},"revision":2}', '{"meet":{"id":"ny","name":"Annan"},"revision":2}'])(
    "rejects a broken draft or a foreign one: %s", async body => {
      const send = answer(body);
      await expect(planning.draft("m")).rejects.toMatchObject({ status: 502 });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['[{"meet":', "null", "{}", "[null]", '[{"meet":{}}]', '[{"id":"m","name":"x"}]'])(
    "never substitutes an empty list when rereading after create: %s", async body => {
      answer(body);
      await expect(planning.meets()).rejects.toMatchObject({ status: 502 });
      await expect(planning.idMeets()).rejects.toMatchObject({ status: 502 });
    },
  );

  it("accepts the empty list, linked and unlinked choices, but not a damaged version", async () => {
    answer("[]");
    expect(await planning.meets()).toEqual([]);
    expect(await planning.idMeets()).toEqual([]);
    const choices = ["plan", null].map((hub_meet, i) => ({
      id: String(i), name: "Höstträff", club_name: "Klubben", starts_on: "2027-11-13", ends_on: "2027-11-15", hub_meet,
    }));
    answer(JSON.stringify(choices));
    expect(await planning.idMeets()).toEqual(choices);
    answer(JSON.stringify([{ meet: draft.meet, versions: [version] }]));
    expect(await planning.meets()).toHaveLength(1);
    answer(JSON.stringify([{ meet: draft.meet, versions: [version], start_days: { 4: "fre" } }]));
    await expect(planning.meets()).rejects.toMatchObject({ status: 502 });
    answer(JSON.stringify([{ meet: draft.meet, versions: [null] }]));
    await expect(planning.meets()).rejects.toMatchObject({ status: 502 });
  });

  it("keeps a new empty draft and a published version readable", async () => {
    answer(JSON.stringify({ ...draft, revision: 0, package: null }));
    expect((await planning.draft("m")).revision).toBe(0);
    answer(JSON.stringify([version]));
    expect(await planning.versions("m")).toEqual([version]);
    answer("[]");
    expect(await planning.versions("m")).toEqual([]);
    answer(JSON.stringify(version), 201);
    expect(await planning.publish("m", 2)).toEqual(version);
  });

  it.each([[412, false], [502, true], [504, true]] as const)(
    "reads exactly once after write status %d, without repeating the decision", async (status, uncertain) => {
      const post = answer("{}", status);
      const problem = await planning.change("m", { revision: 1, changes: [] }).catch(e => e);
      expect(post).toHaveBeenCalledTimes(1);
      const read = answer(JSON.stringify(draft));
      expect(await reviewWrite(problem, "m")).toEqual({ fresh: draft, uncertain });
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(expect.stringMatching(/\/meets\/m$/), expect.not.objectContaining({ method: "POST" }));
    },
  );

  it("leaves an invalid choice for correction", async () => {
    const send = answer("{}", 422);
    const problem = await planning.change("m", { revision: 1, changes: [] }).catch(e => e);
    expect(await reviewWrite(problem, "m")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await reviewWrite(new Error(), "m")).toBeNull();
  });

  it("does not replace a stale draft by a broken reply to the second read", async () => {
    const send = answer('{"detail":"Utkastet har ändrats."}', 412);
    const problem = await planning.change("m", { revision: 2, changes: [] }).catch(e => e);
    expect(problem.status).toBe(412);
    expect(send).toHaveBeenCalledTimes(1);
    const read = answer('{"meet":');
    const show = vi.fn();
    expect(await reviewConflict(problem, "m", show)).toMatchObject({ status: 412, message: expect.stringContaining("Ladda om") });
    expect(read).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
  });

  it("rejects a truncated response to a saved change, a PDF and a new route", async () => {
    const send = answer('{"meet":');
    await expect(planning.change("m", { revision: 2, changes: [] })).rejects.toMatchObject({ status: 502 });
    await expect(planning.original("m", "train", 2, null)).rejects.toMatchObject({ status: 502 });
    await expect(planning.addSections("m", { revision: 2, places: ["a","b"], tracks: ["single"] })).rejects.toMatchObject({ status: 502 });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it.each(['{"number":', "null", "{}", '{"number":4}', JSON.stringify({ ...version, meet: "other" }), JSON.stringify({ ...version, number: 0 })])(
    "never acknowledges or repeats a publication with an invalid receipt: %s", async body => {
      const send = answer(body, 201);
      await expect(planning.publish("m", 2)).rejects.toMatchObject({ status: 502 });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("requires a withdrawal receipt for the selected, withdrawn version", async () => {
    const withdrawn = { ...version, withdrawn: "2026-12-18T12:00:00Z" };
    const send = answer(JSON.stringify(withdrawn));
    await expect(planning.withdraw("m", 3)).rejects.toMatchObject({ status: 502 });
    await expect(planning.publish("m", 3)).rejects.toMatchObject({ status: 502 });
    expect(await planning.withdraw("m", 4)).toEqual(withdrawn);
    expect(send).toHaveBeenCalledTimes(3);
    answer(JSON.stringify(version));
    await expect(planning.withdraw("m", 4)).rejects.toMatchObject({ status: 502 });
    answer(JSON.stringify([{ ...version, withdrawn: "saknas" }]));
    await expect(planning.versions("m")).rejects.toMatchObject({ status: 502 });
  });

  it("does not replace an existing history with an invalid list or a version from another meet", async () => {
    answer("[");
    await expect(planning.versions("m")).rejects.toMatchObject({ status: 502 });
    answer(JSON.stringify([version, { ...version, meet: "other", number: 5 }]));
    await expect(planning.versions("m")).rejects.toMatchObject({ status: 502 });
  });
});

describe("Read a source before inserting it in the draft (#403, #408)", () => {
  const file = new File(["bild"], "Listor.pdf", { type: "application/pdf" });
  const preview = {
    source: { id: "u", kind: "station_lists", filename: file.name },
    report: { source: "u", level: 3 }, first: false,
    review: { revision: 0, fingerprint: "f".repeat(64) },
  };
  const offer = { payer: "Klubben", available: 36, price: 12, where: "Mottagaren" };
  const pages = { filename: file.name, pages: 3, saved: 2, trainmeet_ai: offer };
  const quote = "b".repeat(64);
  const headers = {
    "X-TrainMeet-Quote": quote,
    "X-TrainMeet-Quote-For": "lists",
    // Page 2 and 3 are identical. There are three distinct pages in the four-page file.
    "X-TrainMeet-Page-Count": "4",
  };
  function reply(body: string, extra = {}) {
    const send = vi.fn(async () => new Response(body, { status: 202, headers: { ...headers, ...extra } }));
    vi.stubGlobal("fetch", send);
    return send;
  }

  it.each(['{"source":', "null", "{}", JSON.stringify({ ...preview, report: { source: "other", level: 3 } }),
    JSON.stringify({ ...preview, review: { revision: 1 } })])(
    "keeps a broken comparison out of the drawer: %s", async body => {
      const send = answer(body);
      await expect(planning.read("m", file)).rejects.toMatchObject({ status: 502 });
      await expect(planning.readCad("m", "cad")).rejects.toMatchObject({ status: 502 });
      expect(send).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps a complete review usable with revision zero", async () => {
    answer(JSON.stringify(preview));
    expect(await planning.read("m", file)).toEqual({ preview });
    answer(JSON.stringify({ ...preview, source: { ...preview.source, kind: "cad_assembly" } }));
    await expect(planning.readCad("m", "cad")).rejects.toMatchObject({ status: 502 });
  });

  it.each(['{"pages":', "null", "{}", JSON.stringify({ ...pages, saved: 4 }),
    JSON.stringify({ ...pages, pages: -1 }), JSON.stringify({ ...pages, trainmeet_ai: { ...offer, price: -12 } }),
    JSON.stringify({ ...pages, trainmeet_ai: { ...offer, payer: null } }),
    JSON.stringify({ ...pages, trainmeet_ai: { ...offer, where: null } })])(
    "does not offer transcription on the strength of the headers alone: %s", async body => {
      const send = reply(body);
      await expect(planning.read("m", file)).rejects.toMatchObject({ status: 502 });
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("checks the format, page limits and expired pages before offering to rewrite", async () => {
    const body = JSON.stringify(pages);
    reply(body, { "X-TrainMeet-Quote-For": "graph" });
    await expect(planning.read("m", file)).rejects.toMatchObject({ status: 409 });
    for (const invalid of ["2", "-1", "99999999999", "okänd"]) {
      reply(body, { "X-TrainMeet-Page-Count": invalid });
      await expect(planning.read("m", file)).rejects.toMatchObject({ status: 502 });
    }
    reply(body, { "X-TrainMeet-Expired": "2,5" });
    await expect(planning.read("m", file)).rejects.toMatchObject({ status: 502 });
    reply(body, { "X-TrainMeet-Expired": "4" });
    expect(await planning.read("m", file)).toEqual({ pages: { ...pages, format: "lists", pageCount: 4, expired: [4], quote } });
    reply(JSON.stringify({ ...pages, saved: 3, trainmeet_ai: null }));
    expect(await planning.read("m", file)).toMatchObject({ pages: { saved: 3, pages: 3 } });
  });

  it("never automatically resends an accepted transcription when its reply breaks", async () => {
    const send = answer('{"report":');
    await expect(planning.read("m", file, "lists", "trainmeet", undefined, quote)).rejects.toMatchObject({ status: 502 });
    expect(send).toHaveBeenCalledTimes(1);
  });
});
