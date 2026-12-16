/** The text in parts: a short first line of a part is its heading (instruktioner.jpg). */
export function instructionParts(text: string): { heading: string | null; body: string }[] {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [first, ...rest] = part.split("\n");
      const heading = rest.length && first && first.length <= 40 && !/[.!?:]$/.test(first.trim()) ? first.trim() : null;
      return { heading, body: heading ? rest.join("\n").trim() : part };
    });
}
