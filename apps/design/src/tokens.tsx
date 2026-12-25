// When the balance is out (TOKEN-04): buy more, or use one's own AI. Both are on the Tokens page in
// TrainMeet ID, whose address the app has from its session; ID opens the own AI's form.
import { createContext, useContext, type ReactNode } from "react";
import { t } from "./texter";

export const TokensUrl = createContext<string | null>(null);

export const ownAiUrl = (tokensUrl: string) => `${tokensUrl}?egen-ai=1`;

/** Without the address, as when the app runs without ID, the same words without links. */
export function OutOfTokens() {
  const url = useContext(TokensUrl);
  const link = (href: string | null, text: ReactNode) => (href ? <a href={href}>{text}</a> : text);
  return (
    <>
      {t("Saldot räcker inte.")} {link(url, t("Köp fler tokens i TrainMeet ID"))}, {t("eller")} {link(url && ownAiUrl(url), t("koppla in egen AI"))}.
    </>
  );
}
