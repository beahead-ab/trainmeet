// Buttons for the actual numbers shown in this view of the station.
// No command, route selection, or setting on any other screen.
import type { Say } from "./texter";

type Position = { train: number; number: string | null };

/** An explicit click can change both the controls and the frame height.
 * Do not depend on focus (a tap in Safari may leave it elsewhere). */
export function revealAfterChange(button: HTMLButtonElement) {
  const screen = button.closest(".stv");
  if (!screen) return;
  requestAnimationFrame(() => {
    const frame = screen.querySelector<HTMLElement>(".stv-ram:has(svg.stv-panel)");
    if (frame?.isConnected) revealPanel(frame);
  });
}

/** On a phone the frame itself may sit below the fold. Keep the
 * buttons and the train between the two menus after an explicit jump. */
export function revealPanel(frame: HTMLElement, target: Element = frame) {
  const top = (document.querySelector(".tm-sidhuvud")?.getBoundingClientRect().bottom ?? 0) + 6;
  const bottom = window.innerHeight - (document.querySelector(".tm-bottenmeny")?.getBoundingClientRect().height ?? 0) - 6;
  const box = frame.getBoundingClientRect();
  const start = frame.parentElement?.querySelector(".stv-foto-rad")?.getBoundingClientRect().top ?? box.top;
  if (start >= top && box.bottom <= bottom) return;
  const here = target.getBoundingClientRect();
  const y = here.top + here.height / 2;
  const pad = Math.min(64, (bottom - top) / 4);
  const shift = Math.max(y + pad - bottom, Math.min(y - pad - top, start - top));
  if (Math.abs(shift) >= 1) window.scrollBy({ top: shift, behavior: "instant" });
}

export function HittaTag({ trains, say, onChoose }: { trains: Position[]; say: Say; onChoose: (id: number) => void }) {
  const choices = new Map<number, string>();
  for (const t of trains) {
    if (t.number?.trim()) choices.set(t.train, t.number);
  }
  if (!choices.size) return null;
  return (
    <div className="stv-hitta" role="group" aria-label={say("findTrain")}>
      <span>{say("trains")}</span>
      <div className="stv-tagval">
        {Array.from(choices, ([id, name]) => (
          <button key={id} type="button" data-jump-train={id} aria-label={say("nearTrain", { name })} onClick={() => onChoose(id)}>
            {name}
          </button>
        ))}
      </div>
    </div>
  );
}
