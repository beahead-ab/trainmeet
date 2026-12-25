// TrainMeet CAD in Swedish and English (ST10): the Swedish text is the key, and engelska.ts has the English.
import { texts } from "@trainmeet/design";
import { en } from "./engelska";

export { decimal, LANGUAGE, LanguageButton, languageHeaders, LOCALE, useLanguage } from "@trainmeet/design";

export const t = texts(en);
export type TextKey = keyof typeof en;
