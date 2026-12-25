import { useEffect, useState } from "react";
import { watchBuild } from "./nyVersion";
import { useLanguage } from "./sprak";
import { t } from "./texter";

/** Above the page when the server has been updated since it was opened (#348). The person chooses
 * when: a form or a drawing that is not saved would be lost. */
export function NewVersion({ initial = false }: { initial?: boolean }) {
  useLanguage();
  const [changed, setChanged] = useState(initial);
  useEffect(() => watchBuild(() => setChanged(true)), []);
  return (
    <div role="status">
      {changed ? (
        <div className="tm-nyversion">
          <span>{t("TrainMeet har fått en ny version sedan du öppnade sidan. Spara det du håller på med och ladda om.")}</span>
          <button type="button" onClick={() => window.location.reload()}>
            {t("Ladda om")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
