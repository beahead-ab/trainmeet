import { describe, expect, it } from "vitest";
import { contactNotice, failureNotice } from "./resa-fel.mjs";

describe("failure annotations for the two-box exercise", () => {
  it("only includes the step, known code and first local line", () => {
    const error = {
      name: "TimeoutError",
      stack: "TimeoutError: /api/hub/login?pin=EXAMPLE\n    at page.click (/var/library:1:3)\n    at send (file:///work/apps/trafikledning/e2e/resa-version.mjs:21:7)\n    at async /work/apps/trafikledning/e2e/resa.mjs:300:2",
    };
    expect(failureNotice("Extratåg", error)).toBe("::error file=apps/trafikledning/e2e/resa-version.mjs,line=21,title=Resan med två webboxar::Extratåg · Tidsgränsen nåddes");
  });

  it("never copies an unknown path, exception name, message or arbitrary output", () => {
    const error = { name: "untrusted", message: "sensitive", code: "ERR_ASSERTION", stack: "    at /tmp/apps/trafikledning/e2e/secret.mjs:1:2" };
    expect(failureNotice("Logg", error)).toBe("::error title=Resan med två webboxar::Logg · Kontrollen stämde inte");
    expect(failureNotice("Klienter", undefined)).toBe("::error title=Resan med två webboxar::Klienter · Provet avbröts");
  });
});

describe("failure annotations for the participant clock", () => {
  it("names the width and local line without exposing the browser error", () => {
    const error = {
      code: "ERR_ASSERTION",
      message: "private response",
      stack: "Error: private response\n    at /tmp/apps/trafikledning/e2e/resa.mjs:2:7\n    at async file:///work/apps/trafikledning/e2e/kontakt.mjs:121:3",
    };
    expect(contactNotice("390 px", error)).toBe("::error file=apps/trafikledning/e2e/kontakt.mjs,line=121,title=Hubbens klocka vid kontaktavbrott::390 px · Kontrollen stämde inte");
    expect(contactNotice("Två fönster", { stack: "    at /tmp/other.mjs:1:2" })).toBe("::error title=Hubbens klocka vid kontaktavbrott::Två fönster · Provet avbröts");
  });
});
