import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { planning, reviewWrite, type Changes, type Draft, type TrackPicture } from "./api";
import { CERTAINTY, Facts, KINDS, MODES, TRACKS, areaPlaces, mappedExit, modelLength, partOf, plural, prototypeLength, remoteFrom, sourceKind, type Package, type Place, type Section } from "./data";
import { WholeMap } from "./WholeMap";
import { NewRoute } from "./NyStracka";
import { LayerControls, layers, SourceDrawing, type Layer, type Mode, type View } from "./Kartlager";
import { crossings, layout, links, sectionLabel, STEP_X, STEP_Y } from "./karta";
import { t } from "./i18n";

// Bana (S6): the map with the places and the clearance sections, with their parts under. Choose
// a section or a place to see it beside; logged in, a section's tracks and clearance mode are
// changed there and saved at once, as on the old page. What the import derived is confirmed
// here, one at a time or all at once (IMPORT-04), and with a track picture among the sources the
// map stands where the picture has the places, with the picture's lines under it (PLAN-02).
// With CAD's assembly among the sources, a section has its length along the track from the
// modules' real geometry, with its origin, and the map stands where the assembly has the places
// when it has them all (CAD-11, K4).

export type Choice = { kind: "section" | "place"; id: string } | null;

export type BanaProps = {
  admin: boolean;
  meet: string;
  draft: Draft | null;
  initialChoice?: Choice;
  onDraft?: (draft: Draft) => void;
  onTell?: (text: string, good?: boolean) => void;
  onFail?: (error: unknown) => void;
  refreshHome?: () => void;
  stale?: boolean;
  onUnavailable?: () => void;
};

export function BanaPage({ admin: allowed, meet, draft, initialChoice = null, onDraft, onTell, onFail, refreshHome, stale, onUnavailable }: BanaProps) {
  const [review, setReview] = useState<{
    all: boolean; unavailable: boolean; uncertain?: boolean; route?: boolean;
    found?: { meet: string; revision: number; sections: Section[] };
  } | null>(null);
  const reviewBox = useRef<HTMLParagraphElement>(null);
  const saving = useRef(false);
  const admin = allowed && !stale && !review?.unavailable;
  useLayoutEffect(() => {
    // The old control can still be under a held Enter even though its value has changed.
    if (!review) return;
    reviewBox.current?.focus({ preventScroll: true });
    reviewBox.current?.scrollIntoView({ block: "start" });
  }, [review]);
  const [choice, setChoice] = useState<Choice>(initialChoice);
  const select = (next: Choice) => {
    if (!review?.unavailable && !review?.all) setReview(null);
    setChoice(next);
  };
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const details = useRef<HTMLElement>(null);
  const [background, setBackground] = useState<{ meet: string; picture: TrackPicture } | null>(null);
  const drawn = draft?.sources?.find((source) => source.kind === "track_picture")?.id;
  const request = JSON.stringify([meet, drawn]);
  const picture = failed !== request && background?.meet === meet && background.picture.source === drawn ? background.picture : null;
  useEffect(() => {
    setFailed(null);
    setBackground(null);
    if (!drawn) return;
    let live = true;
    planning
      .picture(meet)
      .then(found => {
        if (!live) return;
        if (found?.source === drawn) setBackground({ meet, picture: found });
        else setFailed(request);
      })
      .catch(() => live && setFailed(request));
    return () => {
      live = false;
    };
  }, [meet, drawn, request]);
  if (!draft) return <p className="liten">{t("Hämtar träffen …")}</p>;
  const pkg = draft.package;
  const recovered = admin && review?.found?.meet === meet && review.found.revision === draft.revision
    ? review.found.sections : null;
  const showDetails = (kind: "section" | "place", id: string) => {
    setView(current => current?.mode === "only" ? { ...current, mode: "sections" } : current);
    select({ kind, id });
    details.current?.focus();
    details.current?.scrollIntoView({ block: "start" });
  };
  const notice = review && (
    <p ref={reviewBox} id="bana-review" className="notis" role="alert" tabIndex={-1}>
      {review.uncertain
        ? <b>{t("Sparningen kunde inte bekräftas.")}</b>
        : <><b>{t("Utkastet har ändrats.")}</b> {t("Ditt val sparades inte.")}</>}{" "}
      {review.unavailable
        ? t("Det gick inte att hämta det nya underlaget. Ladda om sidan innan du ändrar något.")
        : recovered && pkg
          ? <>{t("I det omlästa utkastet finns samma väg och spårval.")}
              <span className="aterfunnen-vag">
                {recovered.map(s => (
                  <button className="sekundar" type="button" key={s.id} onClick={() => showDetails("section", s.id)}>
                    {nameOf(pkg, s.place_a)} – {nameOf(pkg, s.place_b)} · {TRACKS[s.tracks]}{t("spår")}
                  </button>
                ))}
              </span>
            </>
          : review.uncertain
            ? review.route ? t("Kontrollera sträckorna i Bana innan du försöker igen.") : t("Kontrollera uppgifterna i Bana innan du försöker igen.")
            : t("Granska det nya underlaget innan du väljer igen.")}
    </p>
  );
  const heading = (
    <div className="sidrubrik banrubrik">
      <div>
        <p className="overrubrik">{draft.meet.name}</p>
        <h1>{t("Bana")}</h1>
      </div>
      <span className="under">{t("Klareringssträckor och delsträckor")}</span>
      {stale && !review && (
        <p className="notis" role="status">{t("Utkastet gick inte att hämta. Ladda om sidan innan du ändrar något.")}</p>
      )}
      {admin && pkg && (
        <NewRoute key={JSON.stringify([meet, draft.revision])} meet={meet} draft={draft} pkg={pkg}
          saved={(next, id) => {
            setReview(null);
            setChoice({ kind: "section", id });
            setView(current => current?.mode === "only" ? { ...current, mode: "sections" } : current);
            onDraft?.(next);
            const n = (next.added_sections?.length ?? 0) - (draft.added_sections?.length ?? 0);
            onTell?.(plural(n, t("sträcka sparad"), t("sträckor sparade")) + t(" i utkastet."), true);
          }}
          fail={(error, latest, found) => {
            if (latest) onDraft?.(latest);
            else onUnavailable?.();
            if (error.status === 412 || error.status === 0) {
              onTell?.("");
              setReview({
                all: true, unavailable: !latest, uncertain: error.status === 0, route: true,
                found: found && latest?.revision != null ? { meet, revision: latest.revision, sections: found } : undefined,
              });
              refreshHome?.();
            } else {
              onFail?.(error);
            }
          }} />
      )}
    </div>
  );
  if (!pkg) {
    return (
      <>
        {heading}
        {notice}
        <section className="kort" id="empty">
          <p className="liten">{t("Lägg till underlag under Data först.")}</p>
        </section>
      </>
    );
  }
  const facts = new Facts(draft.facts ?? []);
  // CAD has priority when the assembly is matched. The planner and the
  // reader can both switch the map without changing the package (#420).
  const cadMap = Boolean(draft.assembly && facts.byRef.get("display:map")?.origins.some((origin) => origin.source === draft.assembly?.source));
  const unsure = new Set((draft.facts ?? []).filter((fact) => fact.certainty === "unsure").map((fact) => fact.ref));
  const confirmable = [...unsure].filter((ref) => /^(place|section|part):/.test(ref));
  const sections = pkg.sections ?? [];
  const labels = new Map<string, string>();
  if (confirmable.length) {
    const names = new Map(pkg.places.map(place => [place.id, place.name]));
    for (const [id, name] of names) labels.set(`place:${id}`, name);
    for (const item of sections) {
      labels.set(`section:${item.id}`, t("Sträcka {v} – {v2}", { v: names.get(item.place_a) ?? item.place_a, v2: names.get(item.place_b) ?? item.place_b }));
      for (const part of item.parts ?? []) {
        labels.set(`part:${part.id}`, t("Delsträcka {v} – {v2}", { v: names.get(part.from_place) ?? part.from_place, v2: names.get(part.to_place) ?? part.to_place }));
      }
    }
  }
  const section = choice?.kind === "section" ? sections.find((item) => item.id === choice.id) : undefined;
  const place = choice?.kind === "place" ? pkg.places.find((item) => item.id === choice.id) : undefined;
  const count = `${plural(sections.length, t("sträcka"), t("sträckor"))} · ${plural(pkg.places.length, t("driftplats"), t("driftplatser"))}`;
  const options = layers(draft, pkg, cadMap, picture);
  const key = JSON.stringify([meet, drawn, draft.assembly?.source]);
  const stored = view?.key === key ? view : null;
  const picked = options.find(v => v.kind === stored?.source);
  const active = picked ?? options.find(v => v.kind === (cadMap ? "cad" : "picture")) ?? options[0];
  const overlay = projection(pkg, active?.positions ?? {});
  const intended = stored && picked ? stored.mode : "behind";
  const mode: Mode = intended === "only" && active?.picture ? "only" :
    intended === "behind" && overlay.onPicture ? "behind" : "sections";
  const choose = (next: Mode, source = active?.kind) => setView({ key, mode: next, source: source ?? "picture" });
  const drawing = mode === "behind" ? overlay : projection(pkg, options.length ? {} : undefined, overlay.plan);
  const only = mode === "only" ? active : undefined;
  const onCad = mode === "behind" && active?.kind === "cad";
  const fallback = active && !overlay.onPicture && !only
    ? schematic(pkg, overlay.missing, active.kind === "cad" ? t("CAD-kartan") : t("banbilden")) : null;
  const map: MapProps = {
    pkg, choice, unsure, drawing, only,
    picture: mode === "behind" ? active?.picture : null,
    photo: active?.kind === "picture" && drawn
      ? `/api/planering/1/meets/${encodeURIComponent(meet)}/picture/photo?source=${encodeURIComponent(drawn)}` : undefined,
    onPhotoError: () => setFailed(request),
    lengths: draft.lengths ?? [],
    onSelect: (kind, id) => select({ kind, id }),
  };

  const saveNow = async (change: Changes["changes"][number] | Changes["changes"], text: string, all = false) => {
    if (!admin || saving.current) return;
    saving.current = true;
    try {
      const changes = Array.isArray(change) ? change : [change];
      onDraft?.(await planning.change(meet, { revision: draft.revision ?? 0, changes }));
      setReview(null);
      onTell?.(text, true);
    } catch (error) {
      const result = await reviewWrite(error, meet);
      if (result) {
        // PLAN-38. Show the decision by the new details, even on a long phone page.
        if (result.fresh) onDraft?.(result.fresh);
        else onUnavailable?.();
        onTell?.("");
        setReview({ all, unavailable: !result.fresh, uncertain: result.uncertain });
        refreshHome?.();
      } else {
        onFail?.(error);
      }
    } finally {
      saving.current = false;
    }
  };

  return (
    <>
      {heading}
      {review?.all && notice}
      {confirmable.length > 0 && (
        <div className="notis" id="unsure">
          <p>
            <b>{t("▲ {plural} är {v}.", { plural: plural(confirmable.length, t("uppgift"), t("uppgifter")), v: confirmable.length === 1 ? t("osäker") : t("osäkra") })}</b>{" "}
            {admin ? t("Bekräfta dem på kartan en i taget, eller alla på en gång om banan stämmer.") : t("Kontrollera dem under Data, med filtret Osäker.")}
          </p>
          <details>
            <summary>{t("Visa osäkra uppgifter")}</summary>
            <ul>{confirmable.map(ref => <li key={ref}>{labels.get(ref) ?? ref}</li>)}</ul>
          </details>
          {admin && (
            <button type="button" id="confirm-all" className="sekundar" onClick={() => void saveNow(confirmable.map((ref) => ({ confirm: ref })), `${plural(confirmable.length, t("uppgift"), t("uppgifter"))} ${confirmable.length === 1 ? t("bekräftad") : t("bekräftade")}.`, true)}>
              {t("Bekräfta alla")}
            </button>
          )}
        </div>
      )}
      <div className="bana-yta" id="map-page">
        <section className="kort karta-kort" aria-labelledby="karta-rubrik">
          <header className="kort-rubrik">
            <h2 id="karta-rubrik">{t("Banan")}</h2>
            <span id="map-count" className="liten">{count}</span>
            <LayerControls options={options} selected={active} mode={mode} choose={choose} canOverlay={overlay.onPicture} />
            {(pkg.places.length > 0 || only) && (
              <WholeMap key={JSON.stringify([meet, draft.revision])} map={map} Drawing={Karta} name={draft.meet.name} count={only ? only.title : count} fallback={fallback}
                show={showDetails} />
            )}
          </header>
          {failed === request && <p className="kartfel" role="status">
            {t("Banbilden kunde inte hämtas eller har bytts ut.")} <button type="button" onClick={() => window.location.reload()}>{t("Hämta Bana igen")}</button>
          </p>}
          <div id="map" className="karta-yta" key={active?.kind + mode}>
            <Karta {...map} />
          </div>
          {only ? <footer className="forklaring">{only.name} · {only.title}</footer> :
          <footer className="forklaring">
            <span>{t("Fyrkant = driftplats med klarering")}</span>
            <span>{t("Ring = hållplats eller industri")}</span>
            <span>{t("Streckad ram = skuggbangård")}</span>
            <span>{t("Dubbla linjer = dubbelspår")}</span>
            <span>{t("Grå streckad = spår utan klarering i planen")}</span>
            {confirmable.length > 0 && <span className="osaker">{t("Gul markering = osäker uppgift")}</span>}
            {pkg.places.some((item) => item.part_of) && <span id="part-legend">{t("Prickad = del av en station, egen driftplats")}</span>}
            {(pkg.remote_areas ?? []).map((area) => (
              <span key={area.id} className="fjarromrade">{t("Fjärrområdet {name}: {areaPlaces}", { name: area.name, areaPlaces: areaPlaces(area, (id) => nameOf(pkg, id)) })}</span>
            ))}
            <span className="bla">{t("Blå = vald")}</span>
            {fallback && <span id="map-fallback">{fallback}</span>}
            {!drawn && !draft.assembly && <span>{t("En banbild eller anläggning från CAD kan läggas till i Data.")}</span>}
            {mode === "behind" && active?.kind === "picture" && <span id="picture-legend">{t("Grått under = banbilden")}</span>}
            {onCad && <span id="cad-legend">{t("Kartan står där anläggningen {v} har driftplatserna", { v: draft.assembly?.name ?? "" })}</span>}
          </footer>}
        </section>
        <aside ref={details} tabIndex={-1} className="kort vald" id="choice" aria-label={only ? t("Underlag") : t("Valt på kartan")}>
          {!review?.all && notice}
          {only ? (
            <>
              <span className="overrubrik">{only.name}</span>
              <h2>{only.title}</h2>
              <p className="liten">{only.kind === "cad" ? t("Platser och spår mellan dem i anläggningen från CAD.") : t("Banbilden utan planens sträckor.")}</p>
              <button type="button" onClick={() => choose("sections")}>{t("Visa sträckorna")}</button>
              <h3>{t("Platser i underlaget")}</h3>
              <ul className="bildplatser">{Object.keys(only.picture?.points ?? {}).map(id =>
                <li key={id}>{only.labels?.get(id) ?? id}</li>)}</ul>
            </>
          ) : section ? (
            <SectionChoice admin={admin} draft={draft} pkg={pkg} section={section} facts={facts} unsure={unsure} onSave={(change, text) => void saveNow(change, text)} />
          ) : place ? (
            <PlaceChoice admin={admin} draft={draft} pkg={pkg} place={place} facts={facts} unsure={unsure} onSave={(change, text) => void saveNow(change, text)} />
          ) : (
            <p className="liten">{t("Välj en sträcka eller en driftplats på kartan.")}</p>
          )}
        </aside>
      </div>
    </>
  );
}

/** Points on the organiser's picture to pixels on the map: places a few points apart stay apart. */
const PICTURE_SCALE = 3;

const nameOf = (pkg: Package, id: string) => pkg.places.find((place) => place.id === id)?.name ?? id;

// Both maps and the legend must agree on the coordinates. Never place an
// unmatched station on an imported drawing by guessing its position.
function projection(pkg: Package, positions?: NonNullable<TrackPicture["points"]>, plan = layout(pkg)) {
  const reference = positions ?? pkg.display?.reference_layout ?? {};
  const drawnIds = [...plan.at.keys()];
  const missing = drawnIds.filter(id => !Object.hasOwn(reference, id));
  return { plan, reference, drawnIds, missing, onPicture: drawnIds.length > 1 && !missing.length };
}

function schematic(pkg: Package, missing: string[], source: string) {
  const reason = missing.length === 1 && missing[0]
    ? t("Placeringen av {nameOf} på {source} är okänd.", { nameOf: nameOf(pkg, missing[0]), source })
    : missing.length > 1 ? t("Vi saknar placering för {missing} driftplatser på {source}.", { missing: missing.length, source }) : t("Kartan behöver minst två driftplatser.");
  return reason + t(" Här visas sträckorna i planen.");
}

export type MapProps = {
  drawing?: ReturnType<typeof projection>;
  pkg: Package;
  choice: Choice;
  unsure: Set<string>;
  picture?: TrackPicture | null;
  photo?: string;
  onPhotoError?: () => void;
  only?: Layer;
  highlight?: string;
  lengths?: { section: string; length: number }[];
  onSelect: (kind: "section" | "place", id: string) => void;
};

type DrawingProps = MapProps & { large?: "fit" | "zoom" };

export function Karta(props: DrawingProps) {
  if (props.only) return <SourceDrawing layer={props.only} highlight={props.highlight} photo={props.photo} large={props.large} onError={props.onPhotoError} />;
  return <PlanMap {...props} />;
}

function PlanMap({ pkg, choice, unsure, picture = null, photo, onPhotoError, lengths = [], onSelect, large, drawing }: DrawingProps) {
  const host = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    if (large) return;
    const frame = host.current!.parentElement!;
    const measure = () => setRoom(frame.clientWidth - 24);
    const resize = new ResizeObserver(measure);
    resize.observe(frame);
    measure();
    return () => resize.disconnect();
  }, [large]);
  const { plan, reference, drawnIds, onPicture } = drawing ?? projection(pkg);
  const margin = { x: 90, y: 70 };
  // A photographed picture is drawn whole under the map (IMPORT-17): its corners count too.
  const corners = picture?.photo ? [{ x: 0, y: 0 }, picture.photo] : [];
  const spots = onPicture ? [...drawnIds.map((id) => reference[id] as { x: number; y: number }), ...Object.values(picture?.points ?? {}), ...corners] : [];
  const minX = Math.min(...spots.map((spot) => spot.x));
  const minY = Math.min(...spots.map((spot) => spot.y));
  const at = (spot: { x: number; y: number }): [number, number] => [margin.x + (spot.x - minX) * PICTURE_SCALE, margin.y + (spot.y - minY) * PICTURE_SCALE];
  const width = onPicture ? Math.max(...spots.map((spot) => at(spot)[0])) + margin.x : (plan.width - 1) * STEP_X + margin.x * 2;
  const height = onPicture ? Math.max(...spots.map((spot) => at(spot)[1])) + margin.y : (plan.height - 1) * STEP_Y + margin.y * 2;
  const scale = room > 0 ? Math.min(1.45, Math.max(0.78, room / width)) : 1;
  useLayoutEffect(() => {
    if (large || !choice || room <= 0) return;
    // Visa uppgifter and the keyboard can select a place or a multipart
    // section outside the ordinary map. Move only this map, never the
    // page or the focused details. Leave manual panning alone afterwards.
    const frame = host.current!.parentElement!;
    if (frame.scrollWidth <= frame.clientWidth) return;
    const pieces = Array.from(frame.querySelectorAll(".plats.vald, .lank.vald .traff"), el => el.getBoundingClientRect());
    if (!pieces.length) return;
    const x = frame.getBoundingClientRect().left;
    const left = Math.min(...pieces.map(box => box.left)) - x;
    const right = Math.max(...pieces.map(box => box.right)) - x;
    const padding = 12;
    if (left >= padding && right <= frame.clientWidth - padding) return;
    frame.scrollLeft += (left + right - frame.clientWidth) / 2;
  }, [choice, large, room, width, height, onPicture]);
  const places = new Map(pkg.places.map((place) => [place.id, place]));
  const point = (id: string): [number, number] => {
    if (onPicture) return at(reference[id] as { x: number; y: number });
    const [column, row] = plan.at.get(id) ?? [0, 0];
    return [margin.x + (column - plan.left) * STEP_X, margin.y + (row - plan.top) * STEP_Y];
  };
  const curve = (a: string, b: string) => {
    const [ax, ay] = point(a);
    const [bx, by] = point(b);
    if (onPicture || ay === by || ax === bx) return `M${ax},${ay} L${bx},${by}`;
    const middle = (ax + bx) / 2;
    return `M${ax},${ay} C${middle},${ay} ${middle},${by} ${bx},${by}`;
  };
  const shown = links(pkg).filter((link) => plan.at.has(link.a) && plan.at.has(link.b));
  const crossing = onPicture ? null : crossings(plan, shown);
  // A clearance section can span multiple paths. Give it one stop in the tab order.
  const seenSections = new Set<string>();
  const uncertainPlaces = new Set([...unsure].filter(ref => ref.startsWith("place:")).map(ref => ref.split(".")[0]));
  const lengthOf = (section: string) => lengths.find((found) => found.section === section)?.length;
  // On the picture, halts can stand close together: every other name goes above its ring.
  const above = new Set<string>();
  if (onPicture) {
    const halts = pkg.places.filter((place) => place.kind === "halt" && plan.at.has(place.id)).sort((a, b) => point(a.id)[0] - point(b.id)[0]);
    halts.forEach((halt, index) => {
      const before = halts.slice(0, index).reverse().find((other) => Math.abs(point(other.id)[1] - point(halt.id)[1]) < 8);
      if (before && point(halt.id)[0] - point(before.id)[0] < 80 && !above.has(before.id)) above.add(halt.id);
    });
  }
  return (
    <div ref={host} data-scale={large} style={large === "zoom" ? { minWidth: width * 1.45, minHeight: height * 1.45 } : undefined}>
      <svg className="karta" viewBox={`0 0 ${width} ${height}`} width={Math.round(width * scale)} height={Math.round(height * scale)} role="group" aria-label={t("Banan")}>
        {onPicture && picture && (
          <g className="banbild" id={large ? undefined : "picture"} aria-hidden="true">
            {picture.photo && photo && (
              <image href={photo} onError={onPhotoError} x={at({ x: 0, y: 0 })[0]} y={at({ x: 0, y: 0 })[1]} width={picture.photo.x * PICTURE_SCALE} height={picture.photo.y * PICTURE_SCALE} preserveAspectRatio="none" opacity={0.5} id={large ? undefined : "photo"} />
            )}
            {(picture.links ?? []).map((link) => {
              const a = picture.points?.[link.a];
              const b = picture.points?.[link.b];
              if (!a || !b) return null;
              const [ax, ay] = at(a);
              const [bx, by] = at(b);
              return <line key={`${link.a}|${link.b}`} x1={ax} y1={ay} x2={bx} y2={by} className={link.double ? "dubbel" : undefined} />;
            })}
            {Object.entries(picture.points ?? {}).map(([code, spot]) => {
              const [x, y] = at(spot);
              return <circle key={code} cx={x} cy={y} r={5} />;
            })}
          </g>
        )}
        <g className="lankar">
          {shown.map((link) => {
            const section = link.section;
            const chosen = section !== null && choice?.kind === "section" && choice.id === section.id;
            const uncertain = section && (unsure.has(`section:${section.id}`) || (link.part && unsure.has(`part:${link.part.id}`)));
            const classes = ["lank", section ? section.tracks : "utan", chosen ? "vald" : "", uncertain ? "osaker" : ""].filter(Boolean).join(" ");
            const path = curve(link.a, link.b);
            const first = section && !seenSections.has(section.id);
            if (section) seenSections.add(section.id);
            const warn = first && (uncertain || section.parts?.some(part => unsure.has(`part:${part.id}`)));
            const title = section ? `${places.get(section.place_a)?.name} – ${places.get(section.place_b)?.name}` + (lengthOf(section.id) ? ` · ${modelLength(lengthOf(section.id) ?? 0)}` : "") : t("Spår utan klarering i planen");
            return (
              <g
                key={`${link.a}|${link.b}`}
                className={classes}
                onClick={section ? () => onSelect("section", section.id) : undefined}
                role={first ? "button" : undefined}
                tabIndex={first ? 0 : undefined}
                aria-pressed={first ? chosen : undefined}
                aria-label={first ? [t("Sträcka"), sectionLabel(section), title, warn && t("· osäker uppgift")].filter(Boolean).join(" ") : undefined}
                onKeyDown={first ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSelect("section", section.id);
                  }
                } : undefined}
              >
                {crossing?.get(link) === "over" &&
                  <path d={path} pathLength={100} className="mellanrum" strokeDasharray="0 42 16 42" aria-hidden="true" />}
                {section?.tracks === "double" ? (
                  <>
                    <path d={path} className="yttre" />
                    <path d={path} className="inre" />
                  </>
                ) : (
                  <path d={path} className="enkel" />
                )}
                <path d={path} className="traff" />
                <title>{title}</title>
              </g>
            );
          })}
        </g>
        <g className="delar">
          {pkg.places
            .filter((place) => place.part_of && plan.at.has(place.id) && plan.at.has(place.part_of))
            .map((place) => {
              const [ax, ay] = point(place.part_of as string);
              const [bx, by] = point(place.id);
              return <line key={`${place.id}-del`} x1={ax} y1={ay} x2={bx} y2={by} className="del" aria-hidden="true" />;
            })}
        </g>
        <g className="etiketter">
          {shown.map((link) => {
            const section = link.section;
            const parts = section?.parts ?? [];
            // The section's name once, at its middle part.
            if (!section || !sectionLabel(section) || !link.part || parts.indexOf(link.part) !== Math.floor((parts.length - 1) / 2)) return null;
            const [ax, ay] = point(link.a);
            const [bx, by] = point(link.b);
            const chosen = choice?.kind === "section" && choice.id === section.id;
            // On a slope a label directly above the midpoint cuts
            // through the track. Use the side nearest the upper end.
            const beside = !onPicture && ay !== by;
            const shift = beside ? (Math.sign((ay - by) * (bx - ax)) || 1) * 29 : 0;
            return (
              <text key={`${section.id}-namn`} x={(ax + bx) / 2 + shift} y={(ay + by) / 2 + (beside ? 4 : -10)} className={"strackanamn" + (chosen ? " vald" : "")}>
                {sectionLabel(section)}
              </text>
            );
          })}
        </g>
        <g className="platser">
          {pkg.places
            .filter((place) => plan.at.has(place.id))
            .map((place) => {
              const [x, y] = point(place.id);
              const chosen = choice?.kind === "place" && choice.id === place.id;
              const uncertain = unsure.has(`place:${place.id}`) || uncertainPlaces.has(`place:${place.id}`);
              // Fjärrstyrd från sitt fjärrområde (FR49), or from the place an older plan named.
              const remote = remoteFrom(pkg, place, (id) => places.get(id)?.name ?? id);
              const note = partOf(place, (id) => places.get(id)?.name ?? id) ?? (place.kind === "shadow_yard" ? t("skuggbangård") : remote ? t("fjärrstyrd från {remote}", { remote }) : place.kind === "unmanned" ? t("obemannad") : null);
              const boxWidth = Math.max(54, place.code.length * 9 + 22);
              return (
                <g
                  key={place.id}
                  className={`plats ${place.kind}${place.part_of ? " del" : ""}${chosen ? " vald" : ""}${uncertain ? " osaker" : ""}`}
                  tabIndex={0}
                  role="button"
                  aria-label={(place.kind === "halt" ? place.name : `${place.code} ${place.name}${note ? ` ${note}` : ""}`) + (uncertain ? t(" · osäker uppgift") : "")}
                  aria-pressed={chosen}
                  onClick={() => onSelect("place", place.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelect("place", place.id);
                    }
                  }}
                >
                  {place.kind === "halt" ? (
                    <>
                      <circle cx={x} cy={y} r={9} className="ring" />
                      <text x={x} y={above.has(place.id) ? y - 16 : y + 27} className="namn under">
                        {place.name}{uncertain && " ?"}
                      </text>
                    </>
                  ) : (
                    <>
                      <rect x={x - boxWidth / 2} y={y - 16} width={boxWidth} height={32} rx={6} className="ruta" />
                      <text x={x} y={y + 5} className="kod">
                        {place.code}
                      </text>{" "}
                      <text x={x} y={y - 24} className="namn">
                        {place.name}{uncertain && " ?"}
                      </text>{" "}
                      {note && (
                        <text x={x} y={y + 34} className="not">
                          {note}
                        </text>
                      )}
                    </>
                  )}
                </g>
              );
            })}
        </g>
      </svg>
    </div>
  );
}

function Origins({ draft, facts, ref_ }: { draft: Draft; facts: Facts; ref_: string }) {
  const found = facts.of(ref_);
  if (!found.length) return null;
  return (
    <div className="varifran">
      <p className="overrubrik">{t("Varifrån")}</p>
      <ul>
        {found.flatMap((fact) =>
          fact.origins.map((origin, index) => {
            const [label, kind] = sourceKind(origin, draft.sources);
            const name = fact.ref.slice(ref_.length + 1);
            const field = fact.ref === ref_ ? "" : ` (${FIELDS[name] ?? name})`;
            return (
              <li key={`${fact.ref}-${index}`}>
                <span className={`kalla ${kind}`.trim()}>{label}</span>
                <span>
                  {origin.at + field}
                  {fact.note && index === 0 && <span className="liten block">{fact.note}</span>}
                </span>
                <span className={`pill ${fact.certainty}`}>{CERTAINTY[fact.certainty]}</span>
              </li>
            );
          }),
        )}
      </ul>
    </div>
  );
}

/** What a field of a fact is about, as Varifrån says it. */
const FIELDS: Record<string, string> = { get length() { return t("längd"); }, get modules() { return t("moduler"); }, get phone() { return t("telefon"); }, get tracks() { return t("spår"); }, station: "station" };

type Save = (change: Changes["changes"][number] | Changes["changes"], text: string) => void;

/** Bekräfta (IMPORT-04): what is osäker about the chosen thing, approved as it is. */
function Confirm({ refs, what, onSave }: { refs: string[]; what: string; onSave: Save }) {
  if (!refs.length) return null;
  return (
    <div className="bekrafta">
      <p className="liten">{t("{what} är härledd och osäker. Stämmer den med banan?", { what })}</p>
      <button type="button" id="confirm-choice" className="sekundar" onClick={() => onSave(refs.map((ref) => ({ confirm: ref })), t("{what} är bekräftad.", { what }))}>
        {t("Bekräfta")}
      </button>
    </div>
  );
}

/** A missing measurement does not tell us whether the line exists. A section can
 * e.g. join two module ends directly. Explain only what CAD actually reported. */
function missingLength(draft: Draft, pkg: Package, section: Section) {
  if (draft.questions?.some(q => q.cause === "cad_section" && q.refs?.includes(`section:${section.id}`))) {
    return t("Ingen sammanhängande väg genom de valda platserna i CAD. Kontrollera spåren i anläggningen.");
  }
  const mapped = draft.cad_places;
  if (mapped) {
    const missing = [section.place_a, section.place_b].filter(id => !Object.hasOwn(mapped, id));
    if (missing.length) return t("{v} saknar koppling till anläggningen.", { v: missing.map(id => nameOf(pkg, id)).join(t(" och ")) });
  }
  return t("Ingen längd från CAD för sträckan.");
}

function SectionChoice({ admin, draft, pkg, section, facts, unsure, onSave }: { admin: boolean; draft: Draft; pkg: Package; section: Section; facts: Facts; unsure: Set<string>; onSave: Save }) {
  const parts = section.parts ?? [];
  const between = parts.slice(0, -1).map((part) => {
    const place = pkg.places.find((item) => item.id === part.to_place);
    return place ? `${place.name} (${(KINDS[place.kind] ?? place.kind).toLowerCase()})` : part.to_place;
  });
  const base = MODES[draft.meet.clearance_mode] ?? draft.meet.clearance_mode;
  const fact = facts.byRef.get(`section:${section.id}`);
  const name = `${nameOf(pkg, section.place_a)} – ${nameOf(pkg, section.place_b)}`;
  // Längden i Bana (CAD-11): from CAD's assembly, with its origin and certainty.
  const length = (draft.lengths ?? []).find((found) => found.section === section.id);
  const lengthFact = facts.byRef.get(`section:${section.id}.length`);
  return (
    <>
      <header>
        <span className="overrubrik">{t("Vald sträcka")}</span>
        {fact && <span className={`pill ${fact.certainty}`}>{CERTAINTY[fact.certainty]}</span>}
      </header>
      <h2>{sectionLabel(section) ? `${sectionLabel(section)} · ${name}` : name}</h2>
      <dl>
        <div className="par">
          <dt>{t("Spår")}</dt>
          <dd>
            {admin ? (
              <div className="segment" role="group" aria-label={t("Spår")}>
                {Object.entries(TRACKS).map(([key, text]) => (
                  <button key={key} type="button" aria-pressed={section.tracks === key} onClick={() => section.tracks !== key && onSave({ section: section.id, tracks: key as "single" | "double" }, t("{name} är {v}spår.", { name, v: text.toLowerCase() }))}>
                    {text}
                  </button>
                ))}
              </div>
            ) : (
              t("{v}spår", { v: TRACKS[section.tracks] ?? section.tracks })
            )}
          </dd>
        </div>
        <div className="par">
          <dt>{t("Klarering")}</dt>
          <dd>
            {admin ? (
              <select className="cell" aria-label={t("Klarering")} value={section.clearance_mode ?? ""} onChange={(event) => onSave({ section: section.id, clearance_mode: (event.target.value || null) as "requested" | "direct" | null }, t("Klareringsläget är sparat."))}>
                <option value="">{t("{base} (träffens grundläge)", { base })}</option>
                {Object.entries(MODES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            ) : section.clearance_mode ? (
              MODES[section.clearance_mode]
            ) : (
              t("{base} (träffens grundläge)", { base })
            )}
          </dd>
        </div>
        <div className="par" id="length">
          <dt>{t("Längd")}</dt>
          <dd>
            {length ? (
              <>
                <span>{t("{modelLength} i modellen · {prototypeLength} i {v}", { modelLength: modelLength(length.length), prototypeLength: prototypeLength(length.prototype), v: draft.assembly?.scale ?? t("förebilden") })}</span>
                {lengthFact && <span className={`pill ${lengthFact.certainty}`}>{CERTAINTY[lengthFact.certainty]}</span>}
                <span className="liten block">{t("Längs spåret ur anläggningen {v}{v2}.", { v: draft.assembly?.name ?? "", v2: length.tracks > 1 ? t(", {plural} bredvid varandra", { plural: plural(length.tracks, t("spår"), t("spår")) }) : "" })}</span>
              </>
            ) : draft.assembly ? (
              <span className="liten">{missingLength(draft, pkg, section)}</span>
            ) : (
              <span className="liten">{t("Lägg till anläggningen från CAD under Data för exakta längder.")}</span>
            )}
          </dd>
        </div>
        <div className="par">
          <dt>{t("Delsträckor")}</dt>
          <dd>{parts.map((part) => `${nameOf(pkg, part.from_place)} – ${nameOf(pkg, part.to_place)}`).join(" · ")}</dd>
        </div>
        <div className="par">
          <dt>{t("Driftplatser emellan")}</dt>
          <dd>{between.join(", ") || t("Inga")}</dd>
        </div>
        <div className="par">
          <dt>{t("Sidor och utfarter")}</dt>
          <dd id="section-exits">
            {[section.place_a, section.place_b].map((id, index) => {
              const station = pkg.places.find(item => item.id === id)?.station;
              const exit = mappedExit(station, section);
              const side = (index === 0 ? section.side_at_a : section.side_at_b) ?? exit?.side;
              const label = side === "left" ? t("vänster") : side === "right" ? t("höger") : t("sida saknas");
              return (
                <div key={id}>
                  {nameOf(pkg, id)} · {label} · {exit ? exit.name ?? exit.id : t("utfart saknas")}
                </div>
              );
            })}
          </dd>
        </div>
      </dl>
      {admin && <Confirm refs={[...unsure].filter((ref) => ref === `section:${section.id}` || parts.some(part => ref === `part:${part.id}`))} what={t("Sträckan")} onSave={onSave} />}
      {admin && lengthFact?.certainty === "likely" && (
        <div className="bekrafta">
          <p className="liten">{t("Längden kommer ur anläggningen i CAD. Stämmer den med banan på träffen?")}</p>
          <button type="button" id="confirm-length" className="sekundar" onClick={() => onSave({ confirm: lengthFact.ref }, t("Längden är bekräftad."))}>
            {t("Bekräfta längden")}
          </button>
        </div>
      )}
      <Origins draft={draft} facts={facts} ref_={`section:${section.id}`} />
    </>
  );
}

function PlaceChoice({ admin, draft, pkg, place, facts, unsure, onSave }: { admin: boolean; draft: Draft; pkg: Package; place: Place; facts: Facts; unsure: Set<string>; onSave: Save }) {
  const fact = facts.byRef.get(`place:${place.id}`);
  const sections = (pkg.sections ?? []).filter((section) => section.place_a === place.id || section.place_b === place.id);
  return (
    <>
      <header>
        <span className="overrubrik">{t("Vald driftplats")}</span>
        {fact && <span className={`pill ${fact.certainty}`}>{CERTAINTY[fact.certainty]}</span>}
      </header>
      <h2>{`${place.code} · ${place.name}`}</h2>
      <dl>
        <div className="par">
          <dt>{t("Platstyp")}</dt>
          <dd>{(KINDS[place.kind] ?? place.kind) + (remoteFrom(pkg, place, (id) => nameOf(pkg, id)) ? t(", från {remoteFrom}", { remoteFrom: remoteFrom(pkg, place, (id) => nameOf(pkg, id)) ?? "" }) : "")}</dd>
        </div>
        {place.part_of && (
          <div className="par">
            <dt>{t("Del av")}</dt>
            <dd>{t("{nameOf}, egen driftplats som bemannas för sig", { nameOf: nameOf(pkg, place.part_of) })}</dd>
          </div>
        )}
        <div className="par">
          <dt>{t("Telefon")}</dt>
          <dd>{place.phone ?? "–"}</dd>
        </div>
        <div className="par">
          <dt>{t("Spår")}</dt>
          <dd>{(place.tracks ?? []).map((track) => track.name).join(" ") || "–"}</dd>
        </div>
        <div className="par">
          <dt>{t("Sträckor")}</dt>
          <dd>{sections.map((section) => `${nameOf(pkg, section.place_a)} – ${nameOf(pkg, section.place_b)}`).join(" · ") || t("Inga")}</dd>
        </div>
      </dl>
      {admin && <Confirm refs={[...unsure].filter((ref) => ref === `place:${place.id}` || ref.startsWith(`place:${place.id}.`))} what={t("Platsen")} onSave={onSave} />}
      <Origins draft={draft} facts={facts} ref_={`place:${place.id}`} />
    </>
  );
}
