// The same drawing drives the editor and its read-only view of the panel (STUDIO-30).
import { useEffect, useState } from "react";
import { api, type Route, type TrackPlan } from "./api";
import { toDrawing, type FullDrawing } from "./rita";
import type { Tool } from "./Rita";
import { PanelView } from "./Sparplan";
import { t } from "./i18n";

const paths: Record<Tool, string> = {
  select: "M5 3l14 9-6 1-3 6z M13 14l4 7",
  track: "M2 12h20",
  switch: "M2 17h20M6 17 16 7h6",
  derailer: "M2 14h20M9 10v8M15 10v8M7 6l10 4",
  signal: "M7 21V4l12 6-12 6",
  boundary: "M2 12h20M12 5v14",
  buffer: "M2 12h15M17 5v14",
  exit: "M1 12h6M12 6h4a6 6 0 0 1 0 12h-4a6 6 0 0 1 0-12",
  junction: "M2 12h7l8-7h5M9 12l8 7h5",
  halt: "M2 16h20M7 8v3h10V8",
};

export function ToolSymbol({ tool }: { tool: Tool }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[tool]} />
    </svg>
  );
}

export function Zoom({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <select value={value} aria-label={t("Förstoring")} onChange={(e) => onChange(Number(e.target.value))}>
      <option value={0}>{t("Anpassa")}</option>
      {[50, 75, 100, 125, 150, 200].map(size => <option key={size} value={size}>{size} %</option>)}
    </select>
  );
}

type Preview = { drawing: FullDrawing; plan: TrackPlan } | { drawing: FullDrawing; error: string };

export function DrawingPanel({ drawing, route, zoom }: { drawing: FullDrawing; route: Route | null; zoom: number }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    api.previewDrawing(toDrawing(drawing)).then(
      plan => { if (current) setPreview({ drawing, plan }); },
      (error: unknown) => {
        if (current) setPreview({ drawing, error: error instanceof Error ? error.message : t("TKL svarar inte.") });
      },
    );
    return () => { current = false; };
  }, [drawing, retry]);

  if (preview?.drawing !== drawing) return <p role="status">{t("Räknar fram panelen …")}</p>;
  if ("error" in preview) {
    return (
      <div role="alert" className="fel">
        {t("Det gick inte att visa panelen. {error}", { error: preview.error })}{" "}
        <button type="button" onClick={() => { setPreview(null); setRetry(retry + 1); }}>{t("Försök igen")}</button>
      </div>
    );
  }
  const { panel, checks } = preview.plan;
  if (!panel) {
    return (
      <div className="rita-panel-fel" role="status">
        <h2>{t("Panelen kan inte visas än")}</h2>
        <p>{t("Gå tillbaka till Ritningen och följ kontrollerna.")}</p>
        <ul>{checks.problems?.map(problem => <li key={problem}>{problem}</li>)}</ul>
      </div>
    );
  }
  return (
    <div className="rita-panel" role="region" aria-label={t("Förhandsvisning av panelen")} tabIndex={0}>
      <div style={{ width: zoom ? `${zoom}%` : "100%" }}>
        <PanelView panel={panel} form="schematic" route={route} />
      </div>
    </div>
  );
}
