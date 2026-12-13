// Reuse the isolated App and draft from the Data test. No files leave the browser.
import "./data.jsx";
import { planning } from "../src/api";

planning.cadAssemblies = async () => ({ available: false, reason: "CAD är inte anslutet.", assemblies: [] });
const pending = new Map();
planning.read = (_, file, kind, by, quoteFor, quote, rewrite) => new Promise((resolve, reject) => {
  window.lastRequest = { kind, by, quoteFor, quote, rewrite };
  pending.set(file.name, { resolve, reject, kind, by, quoteFor, rewrite });
});
planning.apply = (_, id) => new Promise((_, reject) => {
  window.applied = id;
  window.failApply = () => reject(new Error("Kunde inte lägga in"));
});
window.ready = name => pending.has(name);
window.finish = (name, action) => {
  const request = pending.get(name);
  pending.delete(name);
  if (action === "error") return request.reject(new Error("Läsfel"));
  if (action) {
    const own = action === "account";
    const format = request.kind ?? request.quoteFor ?? "lists";
    const pages = format === "picture" ? 1 : 12;
    const saved = action === "saved" ? pages : request.rewrite ? pages - request.rewrite.length : 0;
    return request.resolve({ pages: {
      filename: name, pages, format, quote: format+"-"+action, saved,
      pageCount: pages, expired: action === "expired" ? [2, 4] : undefined, rewrite: request.rewrite,
      model: action === "local" ? "lokal" : null,
      trainmeet_ai: { available: 1380, price: own ? 0 : (pages - saved) * 12, payer: "Klubben",
        where: "Claude hos Anthropic, utanför EU", own_ai: own ? "kontomodell" : null },
    } });
  }
  window.chosen = request.by;
  request.resolve({ preview: {
    source: { kind: request.kind ? "track_picture" : "planning_json", id: name },
    report: { level: 4, trains: 64, places: { manned: 8 }, sections: 5 },
    first: false, trains: { added: 3 }, times: 12, questions: 1,
  } });
};
