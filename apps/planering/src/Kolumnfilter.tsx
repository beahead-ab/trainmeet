import { useState, type ReactNode } from "react";
import { CERTAINTY, sourceKind, type Facts } from "./data";
import type { Draft } from "./api";
import { t } from "./i18n";

// S5. Values belong to one block, including when two tables both have Från.
export type ColumnValues = Record<string, string>;
type Table = {
  key: string;
  label: string;
  ref: (row: unknown) => string;
  rows: unknown[];
  columns: { name: string; text: (row: unknown) => string }[];
};

function sourcesOf(facts: Facts, sources: Draft["sources"], ref: string) {
  const names = facts.of(ref).flatMap(fact => fact.origins.map(origin => sourceKind(origin, sources)[0]));
  return names.length ? names : ["–"];
}

const normal = (s: string) => s.trim().normalize().toLowerCase().replace(/\s+/gu, " ");

/** Match the displayed value, including pending edits. The column for certainty
 * shows one badge, while the global filter also looks at individual fields. */
export function matchesColumns(table: Table, row: unknown, fields: ColumnValues, facts: Facts, sources: Draft["sources"]) {
  const certainty = fields[t("Säkerhet")];
  const source = fields[t("Källa")];
  if (certainty && (facts.certainty(table.ref(row)) ?? "–") !== certainty) return false;
  if (source && !sourcesOf(facts, sources, table.ref(row)).includes(source)) return false;
  return table.columns.every(column => {
    const term = fields[column.name || "Text"];
    return !term || normal(column.text(row)).includes(normal(term));
  });
}

type Props = {
  table: Table;
  fields: ColumnValues;
  facts: Facts;
  sources: Draft["sources"];
  onChange: (next: ColumnValues) => void;
  children: ReactNode;
};

export function Kolumnfilter({ table, fields, facts, sources, onChange, children }: Props) {
  const [open, setOpen] = useState(false);
  const count = Object.values(fields).filter(s => s.trim()).length;
  const id = "kolumner-" + table.key;
  function update(name: string, value: string) {
    const next = { ...fields, [name]: value };
    if (!value) delete next[name];
    onChange(next);
  }
  const badges = new Set<string>();
  if (open) {
    const source = fields[t("Källa")];
    if (source) badges.add(source);
    for (const row of table.rows) {
      for (const label of sourcesOf(facts, sources, table.ref(row))) badges.add(label);
    }
  }

  return (
    <>
      <div className="blockhuvud">
        {children}
        <button type="button" className="lank kolumnval" aria-controls={id} aria-expanded={open}
          aria-label={t("Kolumnfilter{v} för {label}", { v: count ? t(" · {count} aktiva", { count }) : "", label: table.label })}
          onClick={() => setOpen(!open)}>
          {t("Kolumnfilter")}{count > 0 && <b> · {count}</b>}
        </button>
      </div>
      <div id={id} className="kolumnfilter" role="group" aria-label={t("Filtrera {label}", { label: table.label })} hidden={!open}>
        {open && <>
          {table.columns.map(column => {
            const label = column.name || "Text";
            return (
              <label key={label}>
                {label}
                <input type="search" autoComplete="off" value={fields[label] ?? ""}
                  onChange={event => update(label, event.target.value)} />
              </label>
            );
          })}
          <label>
            {t("Källa")}
            <select value={fields[t("Källa")] ?? ""} onChange={event => update(t("Källa"), event.target.value)}>
              <option value="">{t("Alla")}</option>
              {[...badges].sort().map(label => <option key={label}>{label}</option>)}
            </select>
          </label>
          <label>
            {t("Säkerhet")}
            <select value={fields[t("Säkerhet")] ?? ""} onChange={event => update(t("Säkerhet"), event.target.value)}>
              <option value="">{t("Alla")}</option>
              {Object.entries(CERTAINTY).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              <option value="–">–</option>
            </select>
          </label>
          <button type="button" className="lank" onClick={() => onChange({})}>{t("Rensa kolumnfilter")}</button>
        </>}
      </div>
    </>
  );
}
