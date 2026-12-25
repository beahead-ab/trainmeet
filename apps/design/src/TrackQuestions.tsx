import { tr } from "./sharedText";
import { useId, useState } from "react";

// TKL and Klienter show the same H27 question. Never preselect a previous
// answer. A different question remounts the row, including its local choice.
type Question = {
  place: string;
  track: string;
  station_id: string;
  reference: string;
  alternatives: { id: string; label: string }[];
  suggested?: string | null;
  missing_track?: string | null;
};

type Props = {
  questions?: Question[] | undefined;
  placeName: (place: string) => string;
  busy?: boolean | undefined;
  onAnswer: (place: string, answer: { station_id: string; track: string; reference: string; track_id: string }) => void;
};

export function TrackQuestions({ questions, ...props }: Props) {
  if (!questions?.length) return null;
  return (
    <section className="tm-track-questions" data-many={questions.length > 2 || undefined} aria-label={tr("Koppla planens spår")}>
      <p>{tr("Det första svaret i TKL eller Klienter gäller hela träffen.")}</p>
      {questions.map((question) => <Row key={question.reference} question={question} {...props} />)}
    </section>
  );
}

function Row({ question, busy, onAnswer, placeName }: Omit<Props, "questions"> & { question: Question }) {
  const id = useId();
  const [choice, setChoice] = useState("");
  const { station_id, place, track, reference, alternatives, suggested } = question;
  const title = tr("{0} · planens spår {1}", placeName(place), track);
  if (question.missing_track) return (
    <div className="tm-track-question">
      <strong>{title}</strong>
      <span role="status">
        {tr("Kopplat till {0} i träffen. Spåret saknas i den här stationen. Anslut med den stationsversion som har spåret.", question.missing_track)}
      </span>
    </div>
  );
  const prior = alternatives.find((t) => t.id === suggested);
  const display = (t: { id: string; label: string }) => t.id === t.label ? t.label : t.label + " (" + t.id + ")";
  return (
    <div className="tm-track-question">
      <label htmlFor={id}>
        <strong>{title}</strong>
        {prior ? <small id={id + "-prior"}>{tr("Förra gången valdes {0}", display(prior))}</small> : null}
      </label>
      <select
        id={id} disabled={busy} value={choice}
        onChange={(event) => setChoice(event.currentTarget.value)}
        aria-describedby={prior ? id + "-prior" : undefined}
      >
        <option value="">{tr("Välj spår i stationen")}</option>
        {alternatives.map((t) => (
          <option value={t.id} key={t.id}>
            {display(t)}
          </option>
        ))}
      </select>
      <button
        type="button" disabled={busy || !choice} aria-label={tr("Koppla {0}", title)}
        onClick={() => onAnswer(place, { station_id, track, reference, track_id: choice })}
      >
        {tr("Koppla")}
      </button>
    </div>
  );
}
