// Test diagnostics only (#538). Emit strings from the checked-in contract, never
// the actual address, request/response body, headers, keys or browser messages.
import { readFileSync } from "node:fs";

const api = JSON.parse(readFileSync(new URL("../../../contracts/cad.openapi.json", import.meta.url), "utf8"));
const routes = Object.keys(api.paths).map(template => ({ template, parts: template.split("/") }));

export function operation(url, method, origin) {
  const target = new URL(url);
  if (target.origin !== origin) return "annan tjänst";
  const parts = target.pathname.split("/");
  for (const route of routes) {
    if (route.parts.length === parts.length &&
        route.parts.every((part, i) => part.startsWith("{") ? Boolean(parts[i]) : part === parts[i])) {
      const verbs = Object.keys(api.paths[route.template]);
      const verb = verbs.find(name => name.toUpperCase() === method);
      return (verb?.toUpperCase() ?? "okänd metod") + " " + route.template;
    }
  }
  return "okänt anrop";
}

// A slow response may arrive during the next part of the trial. Keep the name
// of the part that started the request.
export function conflicts(page, base, step, report) {
  const started = new WeakMap();
  const origin = new URL(base).origin;
  page.on("request", request => started.set(request, step()));
  page.on("response", response => {
    if (response.status() !== 409) return;
    const request = response.request();
    const name = started.get(request) ?? "okänt delprov";
    report(`${name} · HTTP 409 · ${operation(request.url(), request.method(), origin)}`);
  });
}

export function unexpectedConflicts(page, base, step, problems) {
  conflicts(page, base, step, message => {
    problems.push(message);
    // The annotation remains visible without downloading the whole log.
    if (process.env.GITHUB_ACTIONS === "true") console.error("::error title=CAD::" + message);
  });
}
