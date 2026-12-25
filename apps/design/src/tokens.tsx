import { tr } from "./sharedText";
// When the balance is out (TOKEN-04): buy more, or use one's own AI. Both are on the Tokens page in
// TrainMeet ID, whose address the app has from its session; ID opens the own AI's form.
import { createContext, useContext, type ReactNode } from "react";

export const TokensUrl = createContext<string | null>(null);

export const ownAiUrl = (tokensUrl: string) => `${tokensUrl}?egen-ai=1`;

/** Without the address, as when the app runs without ID, the same words without links. */
export function OutOfTokens() {
  const url = useContext(TokensUrl);
  const link = (href: string | null, text: ReactNode) => (href ? <a href={href}>{text}</a> : text);
  return (
    <>
      {tr("Saldot räcker inte.")} {link(url, tr("Köp fler tokens i TrainMeet ID"))}, {tr("eller")} {link(url && ownAiUrl(url), tr("koppla in egen AI"))}.
    </>
  );
}
