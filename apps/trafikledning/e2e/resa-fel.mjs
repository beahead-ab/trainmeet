// The job log and screenshots can be inaccessible from a restricted network.
// Only include a fixed step label, a known failure type and a local line number.
// Browser error messages may contain response bodies, URLs and login details.
export function failureNotice(step, error) {
  return notice("Resan med två webboxar", step, error, /\/apps\/trafikledning\/e2e\/(resa(?:-version|-andringar)?\.mjs):(\d{1,6}):\d+\)?$/);
}

export function contactNotice(step, error) {
  return notice("Hubbens klocka vid kontaktavbrott", step, error, /\/apps\/trafikledning\/e2e\/(kontakt\.mjs):(\d{1,6}):\d+\)?$/);
}

function notice(title, step, error, file) {
  const frames = typeof error?.stack === "string" ? error.stack.split("\n") : [];
  const frame = frames.filter(line => /^\s+at /.test(line)).map(line => file.exec(line)).find(Boolean);
  const where = frame ? `file=apps/trafikledning/e2e/${frame[1]},line=${frame[2]},` : "";
  const kind = error?.name === "TimeoutError" ? "Tidsgränsen nåddes"
    : error?.code === "ERR_ASSERTION" ? "Kontrollen stämde inte" : "Provet avbröts";
  return `::error ${where}title=${title}::${step} · ${kind}`;
}
