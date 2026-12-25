export type MapFocus = { target: Element; top: number; y: number; width: number };

/** Keep the same visible keyboard target when the map replaces a retry
 * message. If the reader has scrolled away, leave the page where it is. */
export function keepMapFocus(page: Element, controls: string, reading: { current: MapFocus | null }) {
  const header = () => document.querySelector(".tm-sidhuvud")?.getBoundingClientRect().bottom ?? 0;
  const bottomEdge = () => {
    const menu = document.querySelector(".tm-bottenmeny")?.getBoundingClientRect();
    return menu?.height ? menu.top : window.innerHeight;
  };
  // While the line is missing, a retry notice can change the page height.
  // Once it arrives, only follow the map as it fits the available space.
  const layout = page.querySelector(".nu-bana, .deltagare-bana") ?? page;
  let layoutHeight = 0;
  const position = (target: Element, top: number) => ({
    target, top, y: window.scrollY, width: window.innerWidth,
  });
  const remember = () => {
    const target = document.activeElement;
    reading.current = null;
    if (!target?.closest(controls) || target.closest("dialog") || !page.contains(target)) return;
    const { top, height } = target.getBoundingClientRect();
    if (top < bottomEdge() && top + height > header()) reading.current = position(target, top);
  };
  // WebKit can deliver focusin before scrolling the field into view.
  // Read its position after focus() and scrollIntoView() have both run.
  const focus = () => queueMicrotask(remember);
  const scroll = () => {
    // The browser may scroll to its own anchor before it reports a
    // resize. Keep the prior reading position until the layout settles.
    const prior = reading.current;
    if (prior && (layout.clientHeight !== layoutHeight || prior.width !== window.innerWidth)) return;
    if (reading.current?.y !== window.scrollY) remember();
  };
  const restore = () => {
    layoutHeight = layout.clientHeight;
    const prior = reading.current;
    if (!prior || document.hidden || prior.target !== document.activeElement || prior.target.matches(":active")) return;
    const box = prior.target.getBoundingClientRect();
    // The reader can scroll away in the same frame as the resize.
    // A tall map can also move the button across the entire viewport.
    // On rotation the browser can adjust scrollY as text reflows, and
    // both positions can be below the new, shorter viewport.
    const y = window.scrollY;
    const oldTop = prior.top + prior.y - y;
    const above = Math.max(oldTop, box.top) + box.height <= header();
    const below = Math.min(oldTop, box.top) >= bottomEdge();
    if (prior.width === window.innerWidth && prior.y !== y && (above || below)) {
      reading.current = null;
      return;
    }
    const desired = Math.max(header() + 8, Math.min(prior.top, bottomEdge() - box.height - 8));
    if (Math.abs(box.top - desired) >= 1) window.scrollBy({ top: box.top - desired, behavior: "instant" });
    reading.current = position(prior.target, box.top + y - window.scrollY);
  };
  restore();
  const resize = new ResizeObserver(restore);
  resize.observe(layout, { box: "border-box" });
  page.addEventListener("focusin", focus);
  window.addEventListener("scroll", scroll);
  window.addEventListener("resize", restore);
  return () => {
    resize.disconnect();
    page.removeEventListener("focusin", focus);
    window.removeEventListener("scroll", scroll);
    window.removeEventListener("resize", restore);
  };
}
