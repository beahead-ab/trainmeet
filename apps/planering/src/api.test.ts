import { afterEach, describe, expect, it, vi } from "vitest";
import { planning, reviewConflict } from "./api";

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

  it("rejects a truncated response to a saved change and a PDF", async () => {
    const send = answer('{"meet":');
    await expect(planning.change("m", { revision: 2, changes: [] })).rejects.toMatchObject({ status: 502 });
    await expect(planning.original("m", "train", 2, null)).rejects.toMatchObject({ status: 502 });
    expect(send).toHaveBeenCalledTimes(2);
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
