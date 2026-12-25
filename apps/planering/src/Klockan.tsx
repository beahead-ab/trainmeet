import { locale } from "@trainmeet/design";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ClockLayers, handAngles, Problem } from "@trainmeet/hubben";
import { planning, reviewConflict, type ClockCheck, type ClockPackSeen, type ClockStamp, type Draft } from "./api";

// Egna urtavlor (F13, H75, SKARM-05): the organiser uploads a clock pack, confirms the right
// to use each face, and chooses it as the analog clock's style. The pack goes with the next
// version to the Pi, and the clock screen draws custom:<id> in light and in dark.

export type Language = "sv" | "en";

const TEXT = {
  sv: {
    title: "Klockan",
    under: "träffens egna urtavlor",
    empty: "Lägg till underlag i Data först.",
    note: "Ett klockpaket är bilder och en inställningsfil, ingen kod. Det följer med nästa version till Pi:n, och klockskärmen visar det utan internet.",
    readOnly: "Bara arrangören lägger in urtavlor.",
    style: "Klockans stil i utkastet",
    analog: "Analog, inbyggd",
    own: "egen urtavla",
    digital: "Digital väljs för en skärm i Klienter.",
    use: "Använd som klockans stil",
    using: "Vald i utkastet",
    back: "Tillbaka till analog",
    upload: "Lägg in klockpaket",
    none: "Inga egna urtavlor. Den analoga klockan är inbyggd.",
    remove: "Ta bort",
    approve: "Godkänn urtavlorna",
    sample: "Exempel kl. 10.10",
    ljust: "Ljust",
    morkt: "Mörkt",
    showFace: "Visa urtavla",
    hideFace: "Dölj urtavla",
    readingFace: "Hämtar urtavlan …",
    unavailable: "Det gick inte att visa urtavlan. Stäng och öppna den igen.",
    rights: "Jag intygar att jag har rätt att använda tavlan.",
    rightsNote: "Varje klocka godkänns för sig. Intyget loggas med vem och när.",
    save: "Lägg in de godkända",
    cancel: "Avbryt",
    warnings: "Varningar",
    noWarnings: "Inga varningar.",
    replaces: "Ersätter den som redan finns.",
    unchanged: "Samma urtavla finns redan.",
    changed: "Utkastet har ändrats. Granska urtavlorna och välj igen.",
    checked: "Jämfört med utkastets revision",
    current: "Visar utkastets revision",
    old: "Hubben behöver uppdateras innan det går att ändra urtavlor här.",
    readingStamps: "Hämtar intygen för urtavlorna …",
    noStamps: "Det gick inte att läsa intygen. Läs in sidan igen.",
    stale: "Intygen hör till en annan revision. Läs in sidan igen och granska utkastet.",
    incomplete: "Hubben kunde inte bekräfta vilken klockfil som granskades. Ladda om sidan.",
    stamp: "Godkänd att visas",
    byPin: "av den som har PIN",
    byId: "av en inloggad i TrainMeet ID",
    saved: "Urtavlan är inlagd i utkastet.",
    removed: "Urtavlan är borttagen.",
    chosen: "Stilen är vald i utkastet.",
  },
  en: {
    title: "Clock",
    under: "custom clock faces for this meet",
    empty: "Add a source in Data first.",
    note: "A clock pack is pictures and a settings file, no code. It goes with the next version to the Pi, and the clock screen shows it without internet.",
    readOnly: "Only the organiser adds clock faces.",
    style: "Clock style in the draft",
    analog: "Analogue, built in",
    own: "own clock face",
    digital: "Choose a digital clock for a display in Clients.",
    use: "Use as the clock's style",
    using: "Selected in the draft",
    back: "Back to analogue",
    upload: "Add a clock pack",
    none: "No custom clock faces. The analogue clock is built in.",
    remove: "Remove",
    approve: "Approve the faces",
    sample: "Sample at 10:10",
    ljust: "Light",
    morkt: "Dark",
    showFace: "Show clock face",
    hideFace: "Hide clock face",
    readingFace: "Loading the clock face …",
    unavailable: "Cannot show this clock face. Close it and open it again.",
    rights: "I confirm that I have the right to use the face.",
    rightsNote: "Each clock is approved on its own. The confirmation is logged, with who and when.",
    save: "Add the approved ones",
    cancel: "Cancel",
    warnings: "Warnings",
    noWarnings: "No warnings.",
    replaces: "Replaces the one already there.",
    unchanged: "This clock face is already in the draft.",
    changed: "The draft has changed. Check the faces and choose again.",
    checked: "Compared with draft revision",
    current: "Showing draft revision",
    old: "Update the Hub before changing clock faces here.",
    readingStamps: "Checking clock face approvals …",
    noStamps: "Could not read the confirmations. Reload the page.",
    stale: "The confirmations refer to a different revision. Reload and review the draft.",
    incomplete: "The Hub could not confirm which clock file was reviewed. Reload the page.",
    stamp: "Approved to be shown",
    byPin: "by the PIN holder",
    byId: "by someone logged in with TrainMeet ID",
    saved: "The face is in the draft.",
    removed: "The face is removed.",
    chosen: "The style is selected in the draft.",
  },
};

type Text = (typeof TEXT)["sv"];

export function chosenStyle(styles: string[] | undefined): string {
  return styles?.find((style) => style === "analog" || style.startsWith("custom:")) ?? "analog";
}

function when(stamp: ClockStamp): string {
  const at = stamp.at ? new Date(stamp.at) : null;
  if (!at || Number.isNaN(at.getTime())) return "";
  return at.toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
}

/** The approval, one clock at a time, before anything is saved. */
export function Godkann({
  preview,
  text,
  busy = false,
  onSave,
  onCancel,
}: {
  preview: ClockCheck;
  text: Text;
  busy?: boolean;
  onSave: (approved: string[]) => void;
  onCancel: () => void;
}) {
  const packs = preview.packs ?? [];
  const [picked, setPicked] = useState<string[]>([]);
  const [rights, setRights] = useState(false);
  const toggle = (id: string) => setPicked((now) => (now.includes(id) ? now.filter((item) => item !== id) : [...now, id]));
  return (
    <section id="godkann-klocka" className="kort" aria-labelledby="godkann-rubrik" inert={busy}>
      <h2 id="godkann-rubrik" tabIndex={-1}>{text.approve}</h2>
      <p className="liten">{text.checked} {preview.revision}.</p>
      <p className="liten">{text.rightsNote}</p>
      <p className="liten">{text.sample}</p>
      <ul className="klockor">
        {packs.map((pack) => (
          <FaceRow key={pack.id} pack={pack} text={text} picked={picked.includes(pack.id)} onToggle={() => toggle(pack.id)} />
        ))}
      </ul>
      <label className="valj intyg">
        <input id="ratt" type="checkbox" checked={rights} onChange={(event) => setRights(event.target.checked)} /> {text.rights}
      </label>
      <div className="rad">
        <button type="button" className="tm-knapp primar" disabled={busy || !rights || picked.length === 0} onClick={() => onSave(picked)}>
          {text.save}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          {text.cancel}
        </button>
      </div>
    </section>
  );
}

// At a whole minute every supported motion has the same hand positions.
const sample = handAngles(10 * 3600 + 10 * 60);

function Samples({ pack, text }: { pack: ClockPackSeen; text: Text }) {
  return (
    <div className="forhands">
      {(["ljust", "morkt"] as const).map(theme => (
        <figure key={theme} className={theme}>
          <svg viewBox="0 0 200 200" role="img" aria-label={`${pack.name} · ${text[theme]} · ${text.sample}`}>
            <ClockLayers layers={pack.layers ?? {}} dark={pack.dark} theme={theme} angles={sample} />
          </svg>
          <figcaption>{text[theme]}</figcaption>
        </figure>
      ))}
    </div>
  );
}

/** Fetch only the face the planner asked to see. Closing it or changing draft
 * cancels the read, including any delayed refresh after a revision conflict. */
function SavedFace({ meet, face, revision, text, onReview }: {
  meet: string;
  face: string;
  revision: number;
  text: Text;
  onReview: (fresh: Draft) => void;
}) {
  const [pack, setPack] = useState<ClockPackSeen | null>(null);
  const [error, setError] = useState(false);
  const samplePanel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = samplePanel.current;
    if (!panel || !pack) return;
    // A late picture must never pull the planner back from another control.
    const button = panel.closest("li")?.querySelector('button[aria-expanded="true"]');
    if (button === document.activeElement) panel.scrollIntoView({ block: "nearest" });
  }, [pack]);
  const review = useEffectEvent(onReview);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      try {
        const result = await planning.previewClock(meet, face, revision, signal);
        if (signal.aborted) return;
        if (result.id === face && result.layers?.dial) setPack(result);
        else setError(true);
      } catch (problem) {
        if (signal.aborted) return;
        await reviewConflict(problem, meet, fresh => { if (!signal.aborted) review(fresh); });
        if (!signal.aborted) setError(true);
      }
    }
    void read();
    return () => controller.abort();
  }, [meet, face, revision]);
  return (
    <div className="sparad-urtavla" ref={samplePanel}>
      {pack ? (
        <>
          <Samples pack={pack} text={text} />
          <p className="liten">{text.sample} · {text.checked} {revision}.</p>
        </>
      ) : <p role="status">{error ? text.unavailable : text.readingFace}</p>}
    </div>
  );
}

function FaceRow({ pack, text, picked, onToggle }: { pack: ClockPackSeen; text: Text; picked: boolean; onToggle: () => void }) {
  const warnings = pack.warnings ?? [];
  return (
    <li>
      <label className="valj">
        <input type="checkbox" checked={picked} onChange={onToggle} /> <b>{pack.name}</b> <span className="liten">{pack.id} · {pack.version}</span>
      </label>
      {pack.layers?.dial && <Samples pack={pack} text={text} />}
      {pack.replaces && <p className="liten">{pack.unchanged ? text.unchanged : text.replaces}</p>}
      {warnings.length > 0 ? (
        <ul className="punkter">
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : (
        <p className="liten">{text.noWarnings}</p>
      )}
    </li>
  );
}

export function KlockanPage({
  admin,
  meet,
  draft,
  stamps,
  preview = null,
  language = "sv",
  onDraft,
  onTell,
  onFail,
}: {
  admin: boolean;
  meet: string;
  draft: Draft | null;
  stamps?: ClockStamp[];
  preview?: ClockCheck | null;
  language?: Language;
  onDraft: (draft: Draft) => void;
  onTell: (text: string, good?: boolean) => void;
  onFail: (error: unknown) => void;
}) {
  const text = TEXT[language];
  const [pending, setPending] = useState<{ file: File | null; review: ClockCheck } | null>(
    preview ? { file: null, review: preview } : null,
  );
  const [busy, setBusy] = useState(false);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const panel = useRef<HTMLParagraphElement>(null);
  const revision = draft?.revision;
  const [known, setKnown] = useState<{ at?: number; faces: ClockStamp[]; problem?: string } | null>(
    stamps ? { at: revision, faces: stamps } : null,
  );
  const current = known?.at === revision ? known : null;
  const verified = !!current && !current.problem;
  useLayoutEffect(() => { setInspecting(null); }, [meet, revision, admin]);
  useLayoutEffect(() => {
    if (busy) return;
    if (notice) {
      panel.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: "center" });
    } else if (pending) {
      const title = document.getElementById("godkann-rubrik");
      title?.focus({ preventScroll: true });
      const card = document.getElementById("godkann-klocka");
      const header = document.querySelector(".hubbhuvud")?.getBoundingClientRect().bottom ?? 0;
      if (card && card.offsetHeight + header + 16 <= innerHeight) card.scrollIntoView({ block: "end" });
      else title?.scrollIntoView({ block: "center" });
    }
  }, [notice, pending, busy]);
  useEffect(() => {
    if (revision === undefined) return;
    let live = true;
    void planning.clockFaces(meet).then(
      (found) => {
        if (!live) return;
        // An older Hub may ignore the revision on a remove or style request.
        const problem = found.revision === undefined ? text.old : found.revision !== revision ? text.stale : undefined;
        setKnown({ at: revision, problem, faces: problem ? [] : found.faces ?? [] });
      },
      () => { if (live) setKnown({ at: revision, faces: [], problem: text.noStamps }); },
    );
    return () => {
      live = false;
    };
  }, [meet, revision, text]);
  const pkg = draft?.package;
  const faces = (pkg?.attachments ?? []).filter((item) => item.kind === "clock_face");
  const style = chosenStyle(pkg?.clock?.styles);
  const stampOf = (id: string) => current?.faces.find((stamp) => stamp.id === id);
  /** The chosen face by its name, as the list below calls it. */
  const ownName = (chosen: string) => {
    const id = chosen.startsWith("custom:") ? chosen.slice("custom:".length) : null;
    const face = faces.find((item) => item.id === id);
    return id === null ? null : (stampOf(id)?.name ?? face?.filename ?? null);
  };

  // Keep the file together with the exact preview the organiser approved.
  // Never reuse an earlier confirmation, even when both files have the same ids.
  const act = async (perform: (revision: number) => Promise<void>) => {
    if (!admin || busy || !verified || !draft || draft.meet.id !== meet) return;
    setInspecting(null);
    setBusy(true);
    setNotice(null);
    try {
      await perform(draft.revision);
    } catch (error) {
      setPending(null);
      const reason = await reviewConflict(error, meet, (fresh) => {
        onDraft(fresh);
        setNotice(`${text.changed} ${text.current} ${fresh.revision}.`);
      });
      if (reason instanceof Problem && (reason.status !== 412 || reason !== error)) setNotice(reason.message);
      onFail(reason);
    } finally {
      setBusy(false);
    }
  };
  const read = (file: File) => act(async (revision) => {
    setPending(null);
    const review = await planning.checkClock(meet, file);
    if (!Number.isInteger(review.revision) || !/^[0-9a-f]{64}$/.test(review.fingerprint)) {
      throw new Problem(text.incomplete, 409);
    }
    if (review.revision !== revision) throw new Problem(text.changed, 412);
    setPending({ file, review });
  });
  const save = (approved: string[]) => act(async (revision) => {
    if (!pending?.file) return;
    if (pending.review.revision !== revision) throw new Problem(text.changed, 412);
    onDraft(await planning.uploadClock(meet, pending.file, approved, pending.review));
    setPending(null);
    onTell(text.saved, true);
  });
  const remove = (id: string) => act(async (revision) => {
    onDraft(await planning.removeClock(meet, id, revision));
    onTell(text.removed, true);
  });
  const choose = (next: string) => act(async (revision) => {
    onDraft(await planning.clockStyle(meet, next, revision));
    onTell(text.chosen, true);
  });
  const locked = busy || !verified || pending !== null;

  return (
    <>
      <header className="sidrubrik klockrubrik">
        <h1>{text.title}</h1>
        <p className="under">{draft && <><b>{draft.meet.name}</b> · </>}{text.under}</p>
      </header>
      {notice && !busy && <p id="klockbesked" ref={panel} tabIndex={-1} className="att-kolla">{notice}</p>}
      {current?.problem && <p id="klockintyg" className="att-kolla" role="status">{current.problem}</p>}
      {!pkg ? (
        <p className="tom">{text.empty}</p>
      ) : (
        <>
          <section id="klockans-stil" className="kort">
            <h2>{text.style}</h2>
            <p id="vald-stil">{style === "analog" ? text.analog : `${ownName(style) ?? style}, ${text.own}`}</p>
            <p className="liten">{text.digital}</p>
            {admin && style !== "analog" && (
              <button type="button" disabled={locked} onClick={() => void choose("analog")}>
                {text.back}
              </button>
            )}
          </section>
          <section id="egna-klockor" className="kort">
            <h2>{text.title}</h2>
            <p className="liten">{admin ? text.note : text.readOnly}</p>
            {!current && revision !== undefined && <p id="klockintyg" role="status">{text.readingStamps}</p>}
            {faces.length === 0 ? (
              <p className="tom">{text.none}</p>
            ) : (
              <ul className="klockor">
                {faces.map((face) => {
                  const stamp = stampOf(face.id);
                  const shown = style === `custom:${face.id}`;
                  const open = inspecting === face.id && !locked;
                  return (
                    <li key={face.id} id={`klocka-${face.id}`}>
                      <div>
                        <b>{stamp?.name ?? face.filename}</b> <span className="liten">{`custom:${face.id}`}</span>
                        {shown && <p className="liten">{text.using}</p>}
                        {stamp && (
                          <p className="stampel">
                            {text.stamp} {stamp.by === "pin" ? text.byPin : text.byId} · {when(stamp)}
                          </p>
                        )}
                        {admin && (
                          <div className="rad">
                            {stamp && (
                              <button type="button" aria-expanded={open} disabled={locked}
                                aria-label={`${open ? text.hideFace : text.showFace} · ${stamp.name}`}
                                onClick={() => setInspecting(open ? null : face.id)}>
                                {open ? text.hideFace : text.showFace}
                              </button>
                            )}
                            {!shown && (
                              <button type="button" disabled={locked} onClick={() => void choose(`custom:${face.id}`)}>
                                {text.use}
                              </button>
                            )}
                            <button type="button" disabled={locked} className="fara" onClick={() => void remove(face.id)}>
                              {text.remove}
                            </button>
                          </div>
                        )}
                      </div>
                      {admin && open && stamp && revision !== undefined && (
                        <SavedFace key={revision} meet={meet} face={face.id} revision={revision} text={text}
                          onReview={fresh => {
                            setInspecting(null);
                            onDraft(fresh);
                            setNotice(`${text.changed} ${text.current} ${fresh.revision}.`);
                          }} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {admin && (
              <label className="tm-knapp klockfil">
                {text.upload}
                <input id="klockfil" type="file" accept=".tmclock,.zip,application/zip" className="osynlig" disabled={busy || !verified} onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void read(file);
                }} />
              </label>
            )}
          </section>
          {admin && pending && <Godkann key={pending.review.fingerprint} preview={pending.review} text={text} busy={busy || !verified} onSave={(approved) => void save(approved)} onCancel={() => setPending(null)} />}
        </>
      )}
    </>
  );
}
