// LF2 and LF18. With only timetables, the individual train is the assignment.
// Keep the terminology through handover, finish and reconnect, including when
// the list has not loaded yet. A duty with just one train is still a duty.
import type { LokState } from "./store";
import { TEXT, type Text, type Language } from "./text";

const sv = {
  yours: "Ditt", yourService: "Ditt tåg", wholeService: "Tågets kort",
  readAll: "Läs om tåget",
  noService: "Inget tåg valt", noServiceNote: "Välj ett tåg under Tåg eller vänta på att trafikledningen delar ut ett.",
  taken: "Tåget är upptaget. Någon annan hann före.",
  serviceEnds: "Slutstation", finish: "Körningen är klar",
  finishNote: "Du är vid tågets sista stopp. Bekräfta när du är klar.",
  change: "Byt tåg", backToService: "Tillbaka till tåget",
  release: "Släpp tåget", releaseTitle: (n: string) => `Släpp tåg ${n}`,
  releaseNote: "Nästa förare kan ta över tåget där det står och köra vidare.",
  releaseOnLine: "Tåget blir stående på linjen. Trafikledningen får larm direkt. Tåget visas först i listan tills någon tar över.",
  releaseMaybe: "Är tåget ute på linjen blir det stående där. Trafikledningen får då larm direkt. Tåget visas först i listan tills någon tar över.",
  releaseHere: "Släpp tåget här", thenOther: "Tar ett annat tåg", thenOtherNote: "Tåglistan öppnas",
  leaveNote: "Tåget släpps, du försvinner från förarlistan och telefonen glömmer dig. Du kan komma in igen med QR-koden.",
  leaveIdNote: "Tåget släpps och du försvinner från förarlistan. Du kan sedan logga ut från TrainMeet ID.",
  alongService: "På banan nu · längs tågets väg",
  freeServices: (time: string | null) => time ? `Lediga tåg · nästa avgår ${time}` : "Lediga tåg",
  noFree: "Inga lediga tåg just nu.",
  topologyLabel: (names: string[]) => names.length ? `Tågets väg genom ${names.join(", ")}` : "Linjen",
  reasons: {
    stale_revision: "Din tilldelning har ändrats. Kontrollera vilket tåg du har.",
    service_done: "Tåget har redan gått klart för dagen.",
    no_service: "Du har inget tåg.", not_in_service: "Platsen ingår inte i tågets körplan.",
  },
};

const en: typeof sv = {
  yours: "Yours", yourService: "Your train", wholeService: "Train details",
  readAll: "Read about the train",
  noService: "No train selected", noServiceNote: "Choose a train under Trains or wait for traffic control to assign one.",
  taken: "Another driver has taken the train.",
  serviceEnds: "Last stop", finish: "Finish the run",
  finishNote: "This is the last stop. Confirm when you are done.",
  change: "Change train", backToService: "Back to the train",
  release: "Release the train", releaseTitle: n => `Release train ${n}`,
  releaseNote: "The next driver can take over the train where it stands and continue.",
  releaseOnLine: "The train will stop on the line. Traffic control gets an alarm immediately. The train comes first in the list until someone takes over.",
  releaseMaybe: "If out on the line, the train will stop there. Traffic control then gets an alarm immediately. The train comes first in the list until someone takes over.",
  releaseHere: "Release the train here", thenOther: "Take another train", thenOtherNote: "Open the train list",
  leaveNote: "The train is released, you leave the driver list and this phone forgets you. You can rejoin with the QR code.",
  leaveIdNote: "The train is released and you leave the driver list. You can then sign out of TrainMeet ID.",
  alongService: "On the line now · along your route",
  freeServices: time => time ? `Available trains · next departure ${time}` : "Available trains",
  noFree: "No trains available right now.",
  topologyLabel: names => names.length ? `Train route via ${names.join(", ")}` : "Line",
  reasons: {
    stale_revision: "Your assignment changed. Check your train.",
    service_done: "The train has already finished for today.",
    no_service: "You have no train.", not_in_service: "That stop is not in the train's timetable.",
  },
};

const da: typeof sv = {
  yours: "Dit", yourService: "Dit tog", wholeService: "Togets oplysninger",
  readAll: "Læs om toget",
  noService: "Intet tog valgt", noServiceNote: "Vælg et tog under Tog, eller vent på, at trafikledelsen tildeler dig et.",
  taken: "En anden fører har allerede taget toget.",
  serviceEnds: "Endestation", finish: "Afslut kørslen",
  finishNote: "Du er ved togets sidste stop. Bekræft, når du er færdig.",
  change: "Skift tog", backToService: "Tilbage til toget",
  release: "Frigiv toget", releaseTitle: n => `Frigiv tog ${n}`,
  releaseNote: "Den næste fører kan overtage toget, hvor det står, og køre videre.",
  releaseOnLine: "Toget bliver stående på strækningen. Trafikledelsen får straks en alarm. Toget står øverst på listen, indtil nogen overtager.",
  releaseMaybe: "Er toget ude på strækningen, bliver det stående der. Trafikledelsen får da straks en alarm. Toget står øverst på listen, indtil nogen overtager.",
  releaseHere: "Frigiv toget her", thenOther: "Tager et andet tog", thenOtherNote: "Toglisten åbnes",
  leaveNote: "Toget frigives, du forlader førerlisten, og telefonen glemmer dig. Kom ind igen med QR-koden.",
  leaveIdNote: "Toget frigives, og du forlader førerlisten. Du kan derefter logge ud af TrainMeet ID.",
  alongService: "På banen nu · langs din rute",
  freeServices: time => time ? `Ledige tog · næste afgang ${time}` : "Ledige tog",
  noFree: "Ingen ledige tog lige nu.",
  topologyLabel: names => names.length ? `Togets rute via ${names.join(", ")}` : "Banen",
  reasons: {
    stale_revision: "Din tildeling er ændret. Tjek, hvilket tog du har.",
    service_done: "Toget er allerede færdigt for i dag.",
    no_service: "Du har intet tog.", not_in_service: "Stoppet er ikke i togets køreplan.",
  },
};

const nb: typeof sv = {
  yours: "Ditt", yourService: "Ditt tog", wholeService: "Om toget",
  readAll: "Les om toget",
  noService: "Ingen tog valgt", noServiceNote: "Velg et tog under Tog, eller vent til trafikkledelsen tildeler deg et.",
  taken: "En annen fører har allerede tatt toget.",
  serviceEnds: "Endestasjon", finish: "Avslutt kjøringen",
  finishNote: "Du er ved togets siste stopp. Bekreft når du er ferdig.",
  change: "Bytt tog", backToService: "Tilbake til toget",
  release: "Slipp toget", releaseTitle: n => `Slipp tog ${n}`,
  releaseNote: "Neste fører kan ta over toget der det står og kjøre videre.",
  releaseOnLine: "Toget blir stående på linjen. Trafikkledelsen får alarm straks. Toget står øverst på listen til noen tar over.",
  releaseMaybe: "Er toget ute på linjen, blir det stående der. Trafikkledelsen får da alarm straks. Toget står øverst på listen til noen tar over.",
  releaseHere: "Slipp toget her", thenOther: "Tar et annet tog", thenOtherNote: "Toglisten åpnes",
  leaveNote: "Toget slippes, du forsvinner fra førerlisten, og telefonen glemmer deg. Du kan komme inn igjen med QR-koden.",
  leaveIdNote: "Toget slippes og du forsvinner fra førerlisten. Du kan så logge ut av TrainMeet ID.",
  alongService: "På banen nå · langs ruten din",
  freeServices: time => time ? `Ledige tog · neste avgang ${time}` : "Ledige tog",
  noFree: "Ingen ledige tog nå.",
  topologyLabel: names => names.length ? `Togets rute via ${names.join(", ")}` : "Banen",
  reasons: {
    stale_revision: "Tildelingen har endret seg. Sjekk hvilket tog du har.",
    service_done: "Toget er allerede ferdig for i dag.",
    no_service: "Du har ikke noe tog.", not_in_service: "Stoppet er ikke i togets rute.",
  },
};

const de: typeof sv = {
  yours: "Dein Zug", yourService: "Dein Zug", wholeService: "Zugdetails",
  readAll: "Zugdetails lesen",
  noService: "Kein Zug gewählt", noServiceNote: "Wähle unter Züge einen Zug aus oder warte auf die Zuteilung durch die Betriebsleitung.",
  taken: "Jemand anderes hat den Zug bereits übernommen.",
  serviceEnds: "Endstation", finish: "Fahrt beenden",
  finishNote: "Das ist der letzte Halt. Bestätige, wenn du fertig bist.",
  change: "Zug wechseln", backToService: "Zurück zum Zug",
  release: "Zug freigeben", releaseTitle: n => `Zug ${n} freigeben`,
  releaseNote: "Die nächste Person kann den Zug dort übernehmen, wo er steht, und weiterfahren.",
  releaseOnLine: "Der Zug bleibt auf der Strecke stehen. Die Betriebsleitung erhält sofort einen Alarm. Der Zug steht bis zur Übernahme oben in der Liste.",
  releaseMaybe: "Ist der Zug auf der Strecke, bleibt er dort stehen. Die Betriebsleitung erhält dann sofort einen Alarm. Der Zug steht bis zur Übernahme oben in der Liste.",
  releaseHere: "Zug hier freigeben", thenOther: "Anderen Zug nehmen", thenOtherNote: "Die Zugliste öffnet sich",
  leaveNote: "Der Zug wird frei. Dein Eintrag in der Fahrerliste und auf diesem Gerät entfällt. Mit dem QR-Code kannst du erneut teilnehmen.",
  leaveIdNote: "Der Zug wird frei und dein Eintrag in der Fahrerliste entfällt. Du kannst dich dann bei TrainMeet ID abmelden.",
  alongService: "Jetzt auf der Strecke · entlang deiner Route",
  freeServices: time => time ? `Freie Züge · nächste Abfahrt ${time}` : "Freie Züge",
  noFree: "Zurzeit keine freien Züge.",
  topologyLabel: names => names.length ? `Zuglauf über ${names.join(", ")}` : "Strecke",
  reasons: {
    stale_revision: "Die Zuteilung hat sich geändert. Prüfe deinen Zug.",
    service_done: "Der Zug ist für heute bereits am Ziel.",
    no_service: "Du hast keinen Zug.", not_in_service: "Der Halt gehört nicht zum Fahrplan dieses Zuges.",
  },
};

function forTrains(language: Language): Text {
  const base = TEXT[language];
  const train = { sv, da, nb, en, de }[language];
  return {
    ...base, ...train,
    serviceShort: base.trainNumber, serviceOf: base.trains,
    reasons: { ...base.reasons, ...train.reasons, service_taken: train.taken },
  };
}

const words = { sv: forTrains("sv"), da: forTrains("da"), nb: forTrains("nb"), en: forTrains("en"), de: forTrains("de") };

export function driverText(state: Pick<LokState, "language" | "me" | "services">, kind = state.me?.service?.service.kind ?? state.services?.kind): Text {
  return kind === "train" ? words[state.language] : TEXT[state.language];
}
