import { language } from "@trainmeet/design";
import { tr } from "./i18n";
import { dayName, WEEKDAYS } from "@trainmeet/hubben";
import type { Changes, Draft } from "./api";

type Week = Extract<Changes["changes"][number], { traffic_week: unknown }>["traffic_week"];

// Compare only the editable values, in a known order. Older packages may rely on
// meet/1 defaults for one or more of them.
export function weekText(week: Draft["meet"]["traffic_week"]) {
  return JSON.stringify({
    start_weekday: week?.start_weekday ?? "mon",
    days: week?.days ?? 1,
    runs_over_midnight: week?.runs_over_midnight ?? false,
  });
}

export function weekFrom(text: string | null): Week {
  if (!text) throw new Error(tr("Välj trafikvecka."));
  return JSON.parse(text) as Week;
}

export function describeWeek(week: Week) {
  return [dayName(week.start_weekday), week.days + tr(" speldygn"),
    week.runs_over_midnight ? tr("trafik över midnatt") : tr("ingen trafik över midnatt")].join(" · ");
}

type Props = {
  draft: Draft;
  value: Week;
  onChange?: (week: Week) => void;
  onSave?: () => void;
  pending: number;
  saving: boolean;
};

export function Trafikvecka({ draft, value, onChange, pending, saving, onSave }: Props) {
  const original = weekFrom(weekText(draft.imported_week ?? draft.meet.traffic_week));
  return (
    <section className="kort" id="trafikvecka" aria-labelledby="trafikvecka-rubrik">
      <h2 id="trafikvecka-rubrik">{tr("Trafikvecka")}</h2>
      <p className="liten">{tr("Speldygn 1 börjar på den valda trafikdagen. Träffens datum är oförändrade. Trafikledaren kan välja en annan dag vid start.")}</p>
      {onChange ? (
        <div className="rad">
          <label>{tr("Första trafikdag")}
            <select value={value.start_weekday} disabled={saving} onChange={e => onChange({ ...value, start_weekday: e.target.value as Week["start_weekday"] })}>
              {WEEKDAYS.map(([key, label]) => <option key={key} value={key}>{language() === "en" ? dayName(key) : label}</option>)}
            </select>
          </label>
          <label>{tr("Antal speldygn")}
            <select value={value.days} disabled={saving} onChange={e => onChange({ ...value, days: Number(e.target.value) })}>
              {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
            </select>
          </label>
          <label className="valj midnatt">
            <input type="checkbox" checked={value.runs_over_midnight} disabled={saving}
              onChange={e => onChange({ ...value, runs_over_midnight: e.target.checked })} />
            {tr("Trafik över midnatt")}
          </label>
          {pending > 0 && <button type="button" className="primar" disabled={!onSave} onClick={onSave}>
            {tr("Spara")} {pending === 1 ? tr("ändringen") : tr("alla ") + pending + tr(" ändringar")} {tr("i Data")}
          </button>}
        </div>
      ) : <p>{describeWeek(value)}</p>}
      <p className="liten">{tr("Före egna ändringar ·")} {describeWeek(original)}</p>
    </section>
  );
}
