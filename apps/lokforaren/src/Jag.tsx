import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { InstructionText } from "@trainmeet/hubben";
import { idLoginAddress, LEVELS, refKey, trainsOf, type DriverState, type Instructions, type Level } from "./api";
import { shrinkPhoto } from "./photo";
import type { Lok, LokState, Theme } from "./store";
import { LANGUAGES, LANGUAGE_NAMES, type Language } from "./text";
import { driverText } from "./trainText";
import { Avatar, chooseWithArrow, Icon, PageHead, Problem } from "./ui";

// Jag (LOK-27, LOK-32, LOK-34, LOK-41; jag.jpg, instruktioner.jpg): the name and the photo icon,
// the service, Paus or Inväntar start, the reminders, the level, the language and the theme, the
// general instructions, and leaving the meet. A driver without an account stays on the phone as
// long as the meet runs (LOK-41).

// Changing between the switch and Hämta kartvalet replaces a control and
// changes the height of the card. Remember the focus just before removal.
function useMapChoiceFocus({ mapFeedback, busy }: LokState) {
  const control = useRef<HTMLElement | null>(null);
  const before = useRef<{ target: HTMLElement; replace: boolean; visible: boolean } | null>(null);
  const start = useRef<number | null>(null);
  useLayoutEffect(() => {
    start.current = busy ? window.scrollY : null;
  }, [busy]);
  const bind = useCallback((node: HTMLElement | null) => {
    control.current = node;
    if (!node) return;
    return () => {
      control.current = null;
      const target = document.activeElement;
      if (!(target instanceof HTMLElement) || !node.closest(".lok-min-sida")?.contains(target)) return;
      const box = target.getBoundingClientRect();
      const top = document.querySelector(".tm-sidhuvud")?.getBoundingClientRect().bottom ?? 0;
      const menu = document.querySelector(".tm-bottenmeny")?.getBoundingClientRect();
      const bottom = menu?.height ? menu.top : window.innerHeight;
      // Respect a driver who has scrolled away while waiting. Someone
      // who tabbed to another control may still need it kept in view.
      const scrolled = target === node && start.current !== null && start.current !== window.scrollY;
      before.current = { target, replace: target === node, visible: !scrolled && box.bottom > top && box.top < bottom };
    };
  }, []);
  useLayoutEffect(() => {
    const prior = before.current;
    before.current = null;
    if (!prior || !control.current) return;
    const target = prior.replace ? control.current : prior.target;
    if (prior.replace && document.activeElement === document.body) target.focus({ preventScroll: true });
    if (prior.visible && document.activeElement === target) {
      target.scrollIntoView({ block: "nearest", behavior: "instant" });
      // The first reply can be followed immediately by a fresh read.
      if (start.current !== null) start.current = window.scrollY;
    }
  }, [mapFeedback]);
  return bind;
}

export function JagTab({ lok, state }: { lok: Lok; state: LokState }) {
  const text = driverText(state);
  const me = state.me;
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const rename = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) rename.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const mapChoice = useMapChoiceFocus(state);
  if (!me) return null;
  const driver = me.driver;
  const service = me.service;
  const trains = service?.service.kind === "train";
  const paper = lok.paperOf(service);
  const choose = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setPhotoProblem(null);
    try {
      await lok.photo(shrinkPhoto(file));
    } catch {
      setPhotoProblem(text.photoBad);
    }
  };
  const states: [DriverState | null, string][] = [
    [null, text.stateNone],
    ["pause", text.states.pause],
    ["waiting_start", text.states.waiting_start],
  ];
  return (
    <main className="lok-sida lok-min-sida" id="innehall">
      <PageHead title={text.meTitle} sub={state.meetName ?? ""} />
      <Problem text={state.problem ?? photoProblem} />
      <div className="lok-jag-val">
        <div>
          <section className="lok-kort lok-jag">
            <div className="lok-jag-rad">
              <Avatar driver={driver} size="stor" />
              <span>
                <b>{driver.name ?? text.driver}</b>
                <span>{driver.linked ? text.linked : text.guest}</span>
              </span>
              <label className="lok-lank lok-byt-foto">
                {driver.photo ? text.changePhoto : text.addPhoto}
                <input className="lok-dold" type="file" accept="image/*" aria-describedby="lok-fotorad" disabled={state.busy}
                  onChange={(event) => {
                    void choose(event.target.files);
                    event.target.value = "";
                  }} />
              </label>
            </div>
            {driver.photo && (
              <button type="button" className="lok-lank" disabled={state.busy} onClick={() => void lok.removePhoto()}>
                {text.removePhoto}
              </button>
            )}
            <p id="lok-fotorad" className="lok-not">{text.photoNote}</p>
            {driver.linked && (state.cardError || !state.card
              ? <p className="lok-upplysning" role="status">{text.localOnly}</p>
              : <p className="lok-not">{text.cardNote}</p>)}
            {driver.linked && state.card && !state.card.profile && (
              <button type="button" className="lok-knapp mjuk" disabled={state.busy} onClick={() => void lok.keepCard(true)}>
                {text.saveCard}
              </button>
            )}
            {!driver.linked && state.hub?.id_login && (
              <a className="lok-knapp mjuk" href={idLoginAddress("/lokforaren/jag", state.language)}>
                {text.linkId}
              </a>
            )}
            {state.hub?.help_url && state.hub.person ? (
              <a className="lok-knapp mjuk" href={`${state.hub.help_url}?${new URLSearchParams({ app: "driver", sida: "/lokforaren/jag", version: "" })}`}>
                {text.help}
              </a>
            ) : null}
            {editing ? (
              <form
                className="lok-namnrad"
                onKeyDown={event => {
                  if (event.key === "Escape" && !state.busy) setEditing(false);
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!name.trim()) return;
                  void lok.profile({ name: name.trim() }).then((done) => done && setEditing(false));
                }}
              >
                <label className="lok-falt">
                  <span>{text.name}</span>
                  <input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={40} required />
                </label>
                <div className="lok-knappar">
                  <button type="submit" className="lok-knapp primar" disabled={state.busy || !name.trim()}>{text.save}</button>
                  <button type="button" className="lok-knapp" disabled={state.busy} onClick={() => setEditing(false)}>{text.cancel}</button>
                </div>
              </form>
            ) : (
              <button type="button" className="lok-lank lok-byt-namn" ref={rename} onClick={() => {
                setName(driver.name ?? "");
                setEditing(true);
              }}>
                {text.changeName}
              </button>
            )}
          </section>

          {service && (
            <>
              <h2 className="lok-avsnitt">{trains ? text.train : text.service}</h2>
              <section className="lok-kort">
                <p>
                  {[trains ? text.trainNumber(service.number) : text.serviceNumber(service.number), !trains && trainsOf(service).length ? text.trains(trainsOf(service).join(", ")) : null, paper && paper !== service.number ? text.onPaper(paper) : null, service.paper ? text.afterPaper.toLowerCase() : null].filter(Boolean).join(" · ")}
                </p>
                <div className="lok-knappar">
                  <button type="button" className="lok-knapp" onClick={() => lok.navigate("tag")}>
                    {text.change}
                  </button>
                  <button type="button" className="lok-knapp" onClick={() => lok.open("release")}>
                    {text.release}
                  </button>
                </div>
              </section>
            </>
          )}

          <h2 className="lok-avsnitt">{text.myState}</h2>
          <section className="lok-kort lok-val" role="radiogroup" aria-label={text.myState}
            onKeyDown={state.busy ? undefined : chooseWithArrow}>
            {states.map(([value, label]) => (
              <button
                key={value ?? "inget"}
                type="button"
                role="radio"
                className="lok-chip"
                aria-checked={(driver.state ?? null) === value}
                tabIndex={(driver.state ?? null) === value ? 0 : -1}
                aria-disabled={state.busy}
                onClick={() => {
                  if (!state.busy) void lok.profile(value ? { state: value } : { clear_state: true });
                }}
              >
                {label}
              </button>
            ))}
          </section>
        </div>
        <div>
          {(state.mapFeedback === "unknown" || (typeof me.show_on_map === "boolean" && me.assignment)) && (
            <>
              <h2 className="lok-avsnitt">{text.onTrack}</h2>
              <section className="lok-kort">
                {state.mapFeedback === "unknown" ? (
                  <>
                    <strong>{text.showOnMap}</strong>
                    <p id="lok-kartfel" className="lok-varning" role="alert">{text.mapUncertain}</p>
                    <button ref={mapChoice} type="button" className="lok-knapp mjuk" aria-describedby="lok-kartfel"
                      aria-disabled={state.busy} onClick={() => {
                        if (!state.busy) void lok.readMapChoice();
                      }}>{text.readMapChoice}</button>
                  </>
                ) : (
                  <label className="lok-vaxel">
                    <span>{text.showOnMap}</span>
                    <input ref={mapChoice} type="checkbox" role="switch" aria-describedby="lok-kartval"
                      checked={me.show_on_map} aria-disabled={state.busy}
                      onChange={event => {
                        if (!state.busy) void lok.profile({ show_on_map: event.target.checked });
                      }} />
                  </label>
                )}
                {state.mapFeedback === "reread" && <p role="status" className="lok-upplysning">{text.mapRead}</p>}
                <p id="lok-kartval" className="lok-not">{text.mapNote}</p>
              </section>
            </>
          )}

          <h2 className="lok-avsnitt">{text.reminders}</h2>
          <section className="lok-kort">
            <label className="lok-vaxel">
              <span>{text.remindersNote}</span>
              <input type="checkbox" role="switch" checked={state.remindersOn} onChange={(event) => lok.setReminders(event.target.checked)} />
            </label>
            {state.remindersOn && !lok.notificationsAllowed() && !lok.notificationsAskable() && <p className="lok-not">{text.notificationsBlocked}</p>}
          </section>

          <h2 className="lok-avsnitt">{text.display}</h2>
          <section className="lok-kort lok-installningar">
            <label className="lok-installning">
              <span>{text.myLevel}</span>
              <select value={driver.level} disabled={state.busy} onChange={(event) => void lok.profile({ level: event.target.value as Level })}>
                {LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {text.levels[level]}
                  </option>
                ))}
              </select>
            </label>
            <label className="lok-installning">
              <span>{text.language}</span>
              <select value={state.language} onChange={(event) => void lok.changeLanguage(event.target.value as Language)}>
                {LANGUAGES.map((language) => (
                  <option key={language} value={language} lang={language}>
                    {LANGUAGE_NAMES[language]}
                  </option>
                ))}
              </select>
            </label>
            <label className="lok-installning">
              <span>{text.theme}</span>
              <select value={state.theme} onChange={(event) => lok.setTheme(event.target.value as Theme)}>
                {(["morkt", "ljust", "auto"] as Theme[]).map((theme) => (
                  <option key={theme} value={theme}>
                    {text.themes[theme]}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <ul className="lok-lankar">
            <li>
              <button type="button" onClick={() => lok.navigate("instruktioner")}>
                <span>{text.instructionsTitle}</span>
                {Icon.chevron}
              </button>
            </li>
          </ul>

          <section className="lok-kort lok-lamna">
            {leaving ? (
              <>
                <p>{state.hub?.person ? text.leaveIdNote : text.leaveNote}</p>
                <div className="lok-knappar">
                  <button type="button" className="lok-knapp fara" disabled={state.busy} onClick={() => void lok.leave()}>
                    {text.leaveConfirm}
                  </button>
                  <button type="button" className="lok-knapp" onClick={() => setLeaving(false)}>
                    {text.cancel}
                  </button>
                </div>
              </>
            ) : (
              <button type="button" className="lok-knapp fara" onClick={() => setLeaving(true)}>
                {text.leave}
              </button>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}

/** De allmänna instruktionerna (LOK-34): the text in the driver's language, or the other, and
 * the organiser's PDF. Lokföraren shows what there is. */
export function Instruktioner({ lok, state, instructions }: { lok: Lok; state: LokState; instructions: Instructions | null }) {
  const text = driverText(state);
  const texts = instructions?.text;
  const language = texts?.[state.language] != null ? state.language : Object.keys(texts ?? {})[0];
  const said = language && texts?.[language];
  const card = state.selected ?? state.me?.service;
  const fromCard = card && state.instructionsFor === refKey(card.service);
  return (
    <main className="lok-sida lok-anvisningar" id="innehall">
      <PageHead title={text.instructionsTitle} sub={state.meetName ?? ""} back
        onBack={() => lok.navigate(fromCard ? "tjanst" : state.me?.service ? "korplan" : "jag")} backLabel={text.back} />
      <p className="lok-not">{text.instructionsNote}</p>
      {state.instructionsUnavailable && (
        <div role="status">
          <p>{text.offline}</p>
          <button type="button" className="lok-knapp" onClick={() => void lok.loadInstructions()}>{text.tryAgain}</button>
        </div>
      )}
      {said ? (
        <section className="lok-kort lok-instruktioner" lang={language}>
          <InstructionText text={said} heading="h2" />
        </section>
      ) : (
        instructions && !instructions.pdf && <p className="lok-upplysning">{text.noInstructions}</p>
      )}
      <ul className="lok-lankar">
        {instructions?.pdf && (
          <li>
            <a href={instructions.planRevision ? instructions.pdf + "?revision=" + encodeURIComponent(instructions.planRevision) : instructions.pdf} target="_blank" rel="noopener">
              {Icon.paper}
              <span>
                {text.pdf}
                {instructions.filename ? ` · ${instructions.filename}` : ""}
              </span>
              {Icon.chevron}
            </a>
          </li>
        )}
        {state.me?.service && (
          <li>
            <button type="button" onClick={() => lok.open("messages")}>
              {Icon.message}
              <span>{text.sayToDispatch}</span>
              {Icon.chevron}
            </button>
          </li>
        )}
      </ul>
      {fromCard ? (
        <button type="button" className="lok-knapp stor" onClick={() => lok.navigate("tjanst")}>
          {text.backToCard}
        </button>
      ) : state.me?.service && (
        <button type="button" className="lok-knapp stor" onClick={() => lok.navigate("korplan")}>
          {text.backToService}
        </button>
      )}
    </main>
  );
}
