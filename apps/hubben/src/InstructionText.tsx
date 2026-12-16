import { instructionParts } from "./instruktioner";

/** The Värnamo files use ## headings, '- ' lists and **emphasis**.
 * Treat everything else, including HTML, image syntax and links, as text.
 * Ordinary free text still uses the short first line of each paragraph. */
export function InstructionText({ text, heading: Heading }: { text: string; heading: "h2" | "h3" }) {
  return text.replace(/\r\n?/g, "\n").split(/\n(?=##[ \t]+\S)/).map((section, i) => {
    const lines = section.trim().split("\n");
    const title = /^##[ \t]+(.+)$/.exec(lines[0] ?? "")?.[1];
    if (!title || lines.length === 1) {
      return instructionParts(section).map((part, j) => (
        <div key={j}>
          {part.heading && <Heading>{part.heading}</Heading>}
          <p>{part.body}</p>
        </div>
      ));
    }

    const groups: { list: boolean; rows: string[] }[] = [];
    for (const line of lines.slice(1)) {
      const list = /^-[ \t]+\S/.test(line);
      const row = list ? line.slice(1).trimStart() : line;
      const last = groups.at(-1);
      if (last?.list === list) last.rows.push(row);
      else groups.push({ list, rows: [row] });
    }
    return (
      <div key={i}>
        <Heading>{title.trim()}</Heading>
        {groups.map(({ list, rows }, j) => {
          if (list) return <ul key={j}>{rows.map((item, k) => <li key={k}>{emphasis(item)}</li>)}</ul>;
          const paragraph = rows.join("\n").trim();
          return paragraph && <p key={j}>{emphasis(paragraph)}</p>;
        })}
      </div>
    );
  });
}

function emphasis(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*)/).map((part, i) =>
    i % 2 ? <strong key={i}>{part.slice(2, -2)}</strong> : part,
  );
}
