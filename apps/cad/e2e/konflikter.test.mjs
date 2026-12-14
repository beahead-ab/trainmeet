import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { conflicts, operation, unexpectedConflicts } from "./konflikter.mjs";

const base = "http://127.0.0.1:8095";
const root = base + "/api/cad/1";
const req = {
  method: () => "PUT",
  url: () => root + "/modules/dold?code=hemlig#privat",
};

test("Bara metod och den fasta mallen skrivs ut", () => {
  assert.equal(operation(req.url(), "PUT", base), "PUT /api/cad/1/modules/{module}");
  assert.equal(operation(root + "/anyrail/intern/files/namn%2Ffil.pdf?kod=123", "GET", base),
    "GET /api/cad/1/anyrail/{import}/files/{name}");
  assert.equal(operation(root + "/mobile/exchange?code=gammal", "POST", base),
    "POST /api/cad/1/mobile/exchange");
  assert.equal(operation(req.url(), "HEMLIG", base), "okänd metod /api/cad/1/modules/{module}");
  assert.equal(operation(root + "/privat", "POST", base), "okänt anrop");
  assert.equal(operation(req.url(), "PUT", base + "1"), "annan tjänst");
});

test("Sent konfliktsvar hör till delprovet som startade anropet", () => {
  const page = new EventEmitter();
  const messages = [];
  let part = "foto";
  conflicts(page, base, () => part, message => messages.push(message));
  page.emit("request", req);
  part = "anyrail";
  const other = { ...req };
  page.emit("request", other);
  for (const status of [200, 404, 409]) {
    page.emit("response", { status: () => status, request: () => req });
  }
  assert.deepEqual(messages, ["foto · HTTP 409 · PUT /api/cad/1/modules/{module}"]);
});

test("Även utan konsolfel stoppas provet och GitHub får ett avidentifierat fel", t => {
  const page = new EventEmitter();
  const problems = [];
  const output = t.mock.method(console, "error", () => {});
  const previous = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = "true";
  t.after(() => {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  });
  unexpectedConflicts(page, base, () => "mobil", problems);
  page.emit("request", req);
  page.emit("response", { status: () => 409, request: () => req });
  const expected = "mobil · HTTP 409 · PUT /api/cad/1/modules/{module}";
  assert.deepEqual(problems, [expected]);
  assert.deepEqual(output.mock.calls.map(c => c.arguments), [["::error title=CAD::" + expected]]);
});
