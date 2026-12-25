import { tr } from "./i18n";
import { useState, type ReactNode } from "react";
import { CERTAINTY, sourceKind, type Facts } from "./data";
import type { Draft } from "./api";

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
  if (fields["Säkerhet"] && (facts.certainty(table.ref(row)) ?? "–") !== fields["Säkerhet"]) return false;
  if (fields["Källa"] && !sourcesOf(facts, sources, table.ref(row)).includes(fields["Källa"])) return false;
  return table.columns.every(column => {
    const term = fields[column.name || tr("Text")];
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
    if (fields["Källa"]) badges.add(fields["Källa"]);
    for (const row of table.rows) {
      for (const label of sourcesOf(facts, sources, table.ref(row))) badges.add(label);
    }
  }

  return (
    <>
      <div className="blockhuvud">
        {children}
        <button type="button" className="lank kolumnval" aria-controls={id} aria-expanded={open}
          aria-label={tr("Kolumnfilter{0} för {1}", count ? tr(" · {0} aktiva", count) : "", table.label)}
          onClick={() => setOpen(!open)}>
          {tr("Kolumnfilter")}{count > 0 && <b> · {count}</b>}
        </button>
      </div>
      <div id={id} className="kolumnfilter" role="group" aria-label={tr("Filtrera {0}", table.label)} hidden={!open}>
        {open && <>
          {table.columns.map(column => {
            const label = column.name || tr("Text");
            return (
              <label key={label}>
                {label}
                <input type="search" autoComplete="off" value={fields[label] ?? ""}
                  onChange={event => update(label, event.target.value)} />
              </label>
            );
          })}
          <label>
            {tr("Källa")}
            <select value={fields["Källa"] ?? ""} onChange={event => update(tr("Källa"), event.target.value)}>
              <option value="">{tr("Alla")}</option>
              {[...badges].sort().map(label => <option key={label}>{label}</option>)}
            </select>
          </label>
          <label>
            {tr("Säkerhet")}
            <select value={fields["Säkerhet"] ?? ""} onChange={event => update(tr("Säkerhet"), event.target.value)}>
              <option value="">{tr("Alla")}</option>
              {Object.entries(CERTAINTY).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
              <option value="–">–</option>
            </select>
          </label>
          <button type="button" className="lank" onClick={() => onChange({})}>{tr("Rensa kolumnfilter")}</button>
        </>}
      </div>
    </>
  );
}
