// STD-03, #979. Fields are cuts on the engine's grid. Follow the actual
// window, including when the operator scrolls or goes to a train.
import { useLayoutEffect, useState, type KeyboardEvent, type RefObject } from "react";
import type { Panel } from "./api";
import type { Say } from "./texter";

export type Field = NonNullable<Panel["fields"]>[number];

type Props = {
  fields: Field[];
  dx: number;
  closeUp: boolean;
  frame: RefObject<HTMLDivElement | null>;
  say: Say;
  onChoose: (field: Field) => void;
};

export function Falt({ fields, dx, closeUp, frame, say, onChoose }: Props) {
  const [here, setHere] = useState(-1);
  useLayoutEffect(() => {
    const div = frame.current;
    const svg = div?.querySelector<SVGSVGElement>("svg.stv-panel");
    if (!div || !svg || !closeUp) return;
    const sync = () => {
      const m = svg.getScreenCTM();
      if (!m?.a) return;
      const room = div.scrollWidth - div.clientWidth;
      const x = (div.getBoundingClientRect().left + div.clientLeft + div.clientWidth / 2 - m.e) / m.a / dx;
      // A short end field may never reach the centre of the viewport.
      setHere(room < 1 ? -1 : div.scrollLeft < 1 ? 0 : div.scrollLeft >= room - 1 ? fields.length - 1 :
        fields.findIndex(f => f.start <= x && x < f.end));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(div);
    observer.observe(svg);
    div.addEventListener("scroll", sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      div.removeEventListener("scroll", sync);
    };
  }, [frame, fields, dx, closeUp]);

  const move = (event: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = event.key === "ArrowLeft" ? i - 1 : event.key === "ArrowRight" ? i + 1 :
      event.key === "Home" ? 0 : event.key === "End" ? fields.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const field = fields[next];
    if (!field) return;
    const button = event.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined;
    button?.focus();
    onChoose(field);
  };

  return (
    <div className="stv-falt" role="group" aria-label={say("fields")}>
      {fields.map((field, i) => (
        <button type="button" key={field.start} aria-current={closeUp && here === i ? "location" : undefined}
          onClick={() => onChoose(field)} onKeyDown={e => move(e, i)}>
          {field.name === `Fält ${i + 1}` ? say("panelField", { n: i + 1 }) : field.name}
        </button>
      ))}
    </div>
  );
}
