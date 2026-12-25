# Kontrakten

Den enda vägen mellan TrainMeets delar. Ingen del använder en annan dels inre kod; alla läser kontrakten här.

| Kontrakt | Modell | Vad |
| --- | --- | --- |
| Träffpaketet, `trainmeet.meet/1` | `meet.py` | Allt som behövs för att köra en träff. Exempel: `examples/provbanan.meet.json`. |
| Stationens utsida, `trainmeet.station-outside/1` | `station_outside.py` | Det TKL Studio publicerar om en station. Exempel: `examples/asen.station-outside.json`. |
| Stationsprotokollet, `trainmeet.station/1` | `station.py` | För klienter som ritar sin egen skärm: TKL, TMBox iPhone, fjärrställverket och trafikledningens vyer. Anslutning och godkännande med nyckel, kommandon, ögonblicksbilden och händelserna. Fjärrstyrningen (#36): att lämna över och ta tillbaka en station, fjärrtågvägarna, stationens läge i `route.state` och fjärrbildens översikt. |
| Terminalprotokollet, 16×2-profilen | `terminal.py` | För TMBoxar: Drift ritar bilden och boxen skickar knapptryck. Exakt gamla Servers profil, över MQTT för fysiska boxar och HTTP för TMBox web. |
| Driftens API, `trainmeet.drift/1` | `drift.py` | För trafikledningen och skärmarna: starta, klockan, lista, godkänna och tilldela klienter samt händelseloggen. |
| Skälen | `reasons.py` | Varför Drift sa nej, med texten för varje skäl. |
| Catalogs API, `trainmeet.catalog/1` | `catalog.py` | TrainMeet Catalogs version, inloggning och provinloggning (#48). Fordonet, minikortet, taggen, uppslaget och förebilden kommer med sina steg. Egen [OpenAPI](catalog.openapi.json) och egna [TypeScript-typer](catalog.d.ts), eftersom Catalog är en egen tjänst. |
| CAD:s API, `trainmeet.cad/1` | `cad.py` | TrainMeet CAD, modulbiblioteket (#89): modulen med versioner och historik, skala och norm, gavlar och gavelprofiler, synlighet, spårgrafen till Studio; Ritningens ändringar, Att kolla, växeltyperna, utjämningen och Lås mått (del b); Ladda upp ritning, ritningsavläsningen till Studio (del c4); Anläggningar, skarvarna och Till TKL Studio med Används i (del d2). Egen [OpenAPI](cad.openapi.json) och egna [TypeScript-typer](cad.d.ts), eftersom CAD är en egen tjänst. |
| Förarnas API, `trainmeet.driver/1` | `driver.py` | För Lokföraren och trafikledningens sida Förare: kom in med QR-koden, tjänsterna, ta och släpp, körplanen, incheckning, Framme, meddelanden, klockan och tågens läge, lämna träffen, och tjänster efter pappret som trafikledningen godkänner eller avslår (LOK-13). Adresserna under `/api/drift/1/drivers`; Förarnas val av vems tokens som läser pappret under `/api/planering/1/meets/{meet}/paper-reading`. Det föraren gör är drifthändelser i `drift.py`. |
| Synken | `SKISSER.md` | Skiss. Skrivs färdigt i steg 5. |

Varje modul börjar med sina adresser och sina regler. Generatorn skapar JSON-schemana i `schemas/` och [OpenAPI](openapi.json) för HTTP och SSE. Apparna kan importera de genererade [TypeScript-typerna](types.d.ts).

Orden står i [ORDLISTA.md](ORDLISTA.md).

## Reglerna

- **Modellerna är källan.** JSON-schemana skapas ur dem med `uv run python -m contracts.generate`. Testerna blir röda om ett schema inte stämmer med sin modell.
- Kör sedan `npx --yes openapi-typescript@7.10.1 contracts/openapi.json -o contracts/types.d.ts` , `npx --yes openapi-typescript@7.10.1 contracts/catalog.openapi.json -o contracts/catalog.d.ts`, `npx --yes openapi-typescript@7.10.1 contracts/id.openapi.json -o contracts/id.d.ts` och `npx --yes openapi-typescript@7.10.1 contracts/cad.openapi.json -o contracts/cad.d.ts` för att uppdatera klienttyperna.
- **Okända fält sparas och ignoreras**, så att en äldre läsare aldrig går sönder på en nyare skrivare.
- **Engångskoder måste ha en entydig omfattning.** När en kod utfärdas godtas bara namn och roll. En okänd begränsning, exempelvis driftplats, skulle annars kunna ignoreras och ge en roll för hela träffen. För en station godkänner trafikledningen klienten och väljer driftplatser i Klienter.
- **Nya fält läggs till utan nytt nummer.** Tas ett fält bort, eller ändras vad det betyder, får formatet nytt nummer (`trainmeet.meet/2`).
- **Id:n är stabila mellan versioner.** En driftplats, sträcka, ett tåg och ett tågbesök behåller sitt id.
- **Strukturfel stoppar publicering.** Ett paket där något pekar på något som inte finns går inte att läsa in. Trafikkontrollens konflikter och iakttagelser står i `findings` och stoppar inte.
- **Ändras ett kontrakt ändras alla som använder det i samma PR.**

## Beteckningar vid en driftändring (TRAFIK-02, TRAFIK-03, TRAFIK-20)

Vid `change.made` hämtar Hubben berörda namn ur det paket som gäller innan ändringen görs. Fältet `names` finns vid behov. Där står namnet på en driftplats i `place`, sträckans signaturer i `section` eller extratågets ändpunkter i `origin` och `destination`. Vid en kopia anger `copied_number` det kopierade tågets nummer. Nu och förslaget i Planering får samma uppgifter. Beslut, kopplingar och kommandon använder fortfarande id.

Vid spårbyte, Uppställt och Föraren på plats sparas tågets nummer och sträckans ändpunkter i `leg_at_event`. Vid ett genomgående tågbesök används sträckan som lämnar stationen och vid slutstationen sträckan dit. Besökets id och händelsens driftplats är oförändrade. Ett spårbyte utan anslutande sträcka har i stället `train_number` och `place_name`. Även återtagen och ogiltig klarering har kvar sin sträcka. Vid en förarhändelse, när en väntande ändring går igenom eller när en ändring släpps sparas `train_number` om händelsen gäller ett känt tåg. Det är numret precis innan händelsen får verkan, även vid en omnumrering inom samma planversion.

En äldre händelse kan sakna fälten. Ett senare paket kan ha andra platser på samma id. Logg får bara slå upp en äldre plats i ett paket för samma träff och version. Ett saknat historiskt tågnummer ska inte ersättas med dagens nummer. Planering skriver aldrig ut det nya utkastets namn eller nummer som om de hörde till ett äldre förslag.

## Egna sträckor i Bana (H84, PLAN-02, PLAN-29)

Skicka POST till `/api/planering/1/meets/{meet}/sections` med `revision` från det granskade utkastet, `places` med befintliga driftplats-id:n i färdordning och `tracks` med ett spårval per klareringssträcka. För vägen från Mellby via Torp och Östby till Sjöhagen är bara Torp en hållplats. Exemplet ger två klareringssträckor och tre delsträckor.

```json
{"revision":4,"places":["Mly","Trp","Oby","Sjo"],"tracks":["double","single"]}
```

Klareringen följer träffens grundläge. Hubben kontrollerar hela vägen, delar vid varje plats med egen klarering och ger sträckorna och delsträckorna egna id:n. Både en befintlig sträcka i omvänd riktning och en delsträcka som redan ingår stoppar sparningen. Efter HTTP 412 måste klienten hämta och visa utkastet på nytt. Vid tappat svar ska klienten kontrollera utkastet innan en ny väg läggs till.

`added_sections` i utkastet sparar planerarens ursprungliga sträckor. Uppgifter från CAD och senare spårval tillämpas vid varje ny läsning. Vid ny import visas det i rapporten om en plats har bytt signatur eller typ, om en plats saknas eller om underlaget redan innehåller sträckan. I träffpaketet får Drift resultatet i vanliga `sections` med `parts`. Kartläge och val av underlag tillhör endast vyn.

## Lägg in efter granskning av underlag (PLAN-37, PLAN-38)

En förhandsvisning i Planering innehåller `review` med utkastets revision och ett avtryck av just den läsningen. Det gäller även stationens utsida, en avskrift och en anläggning från CAD. Skicka hela `review` som JSON i POST till `/api/planering/1/meets/{meet}/sources/{source}/apply`. Avtrycket ersätter ingen behörighetskontroll.

Om utkastet ändras under läsningen eller före Lägg in får klienten HTTP 412. Visa det nya utkastet och låt planeraren granska på nytt. Även om filens id stämmer kan en annan läsning ha ersatt förhandsvisningen. När utkastet är oförändrat ger saknat eller ersatt underlag HTTP 409. Vid ändrat utkast gäller HTTP 412 även om en annan planerare redan har lagt in filen. Läs inte om en fil och beställ inte en ny avskrift automatiskt. Äldre klienter som utelämnar `review` får HTTP 422 och behöver uppdateras.

Vid import av en planeringsfil, stationslistor, en avskrift eller en anläggning från CAD omfattar avtrycket även resultatet efter att Hubben lagt tillbaka planerarens egna ändringar. En annan Hubbversion kan få ett annat resultat av samma underlag. Då får klienten HTTP 409 även om revisionen är densamma. Det gäller också en förhandsvisning som gjorts före införandet av den här kontrollen. Låt planeraren lägga till underlaget igen och granska resultatet före det nya valet. För stationens utsida granskas som tidigare själva utsidan.

## Anläggningens moduler (K3, CAD9, PLAN-06, CAD-12)

I `trainmeet.cad-assembly/1` ska varje placering ha en modul med samma id och version. Varje modul förekommer en gång och har anläggningens skala. Ordningen på modulerna kan variera. Hubben kontrollerar detta innan den sparar jämförelsen.

För en anläggning visar `ImportPreview.cad` namnet, revisionen, skalan och modulernas nummer, namn och version i placeringsordning. Inga ägaruppgifter, foton eller historik ingår. En äldre Hubb kan sakna fältet. Det är fortfarande hela anläggningen som väljs i Data. Granskningen gäller samma fil som läggs till och följer med vid publicering.

## Stationens utsida som förslag (H28, PLAN-16)

När trafikledningen godkänner en TKL på stationens egen driftplats kan Hubben spara `station.proposed`. Driftplatsen måste sakna förkopplad station. En väntande eller nekad förfrågan, ett fjärrställverk eller enbart en del av stationen ger inget sådant förslag. Händelsen innehåller driftplatsens namn och signatur samt stationens utsida. Kopiera aldrig anslutningsbegäran, privata klientfält, nycklar eller stationens insida.

Händelsen går med övriga händelser till träffens hem. En försenad leverans eller ny anslutning med samma utsida på samma plats i samma version ska ge ett enda förslag. Beslutet ligger kvar vid omleverans. Det här är ingen driftändring i `included_changes`. När träffens hem flyttar följer förslagen med sina svar i `station_proposals` i hemflytten (H35). Ett äldre underlag kan sakna den listan.

Hämta förslagen med `GET /api/planering/1/meets/{meet}/station-proposals`. I träffens hem kan en planerare skicka den granskade utkastrevisionen till `POST` på samma sökväg följd av `/{proposal}/take` eller `/{proposal}/reject`. Vid HTTP 412 hämtas utkastet på nytt och planeraren behöver göra ett nytt val. En annan befintlig koppling eller avvikande utsida för samma station kräver granskning i Data.

Vid Ta med sparas underlaget och kopplingen tillsammans. Frågor om spårnamn besvaras som vid annan import. Avslå lämnar utkastet orört. Varken valet eller en senare publicering ändrar den körande versionen.

## Egna urtavlor i Klockan (F13, PLAN-38)

Skicka filen till `POST .../clock-faces/check` med filnamnet i `name`. Svaret innehåller utkastets `revision`, ett `fingerprint` för träffen, revisionen, filnamnet och filens innehåll samt de urtavlor som kan väljas. Visa varje tavla för godkännande. När planeraren har valt och intygat rätten att visa tavlorna skickar klienten samma fil och namn till `POST .../clock-faces` med `revision`, `fingerprint`, `rights=true` och en `approved` per vald tavla i frågesträngen. Hubben sparar tavlor och intyg i samma transaktion. Visa bara intyg från `GET .../clock-faces` för samma revision som utkastet.

Skicka med utkastets `revision` i JSON även vid stilval och borttagning. Använd Klockans egna anrop för alla tre val. Ett ändrat utkast ger 412, en utbytt fil 409. Läs in underlaget igen och be om ett nytt val. Återanvänd aldrig ett tidigare intyg för en ny förhandsvisning.

## Tågbesök från Graf i Data (PLAN-35, PLAN-37)

För A och C ger utkastets `GET /api/planering/1/meets/{meet}/check` även `line_visits`.
Nyckeln är fyndets id. Värdet är de tågbesök vars tider ligger till grund för körningarna som överlappar.
Ett fynd kan omfatta flera tillfällen. Samma besök förekommer då bara en gång.
För B finns de båda besöken redan i fyndets `refs`. Besöken hör till kontrollens revision.
Saknas underlag för ett fynd får läsaren fortfarande se det i Graf utan en direktlänk till tågbesöken.
Träffpaketet har kvar sitt tidigare format och sin kontrollsumma.

## Granska utkastet i Planering (H81, PLAN-38)

När du ändrar ett utkast under `/api/planering/1/meets/{meet}` ska `revision` vara numret på det utkast du har granskat. Vid POST till `answers` och `versions` ligger numret i JSON. Vid POST till `instructions.pdf` ligger det i frågesträngen. För Publicera behöver trafikkontrollen och utkastet ha samma revision. En ny version får HTTP 201.

På sidan Versioner gäller detta också för Ta med och Avslå på `proposals/{proposal}/take` och `reject`. Skicka revisionen i JSON som vid publicering. Dubbelspårsfrågan, Låt stå och Ta tillbaka använder revisionen för den visade trafikkontrollen och dess `fingerprint` för den enskilda frågan eller avvikelsen. Dubbelspårsfrågan har dessutom fältet `double`. Ett svar utan revision ger HTTP 422. Ett förslag som redan besvarats eller släppts ger HTTP 409 när revisionen är aktuell.

Vid HTTP 412 har utkastet ändrats. Läs in det igen och visa underlaget för ett nytt val. Upprepa aldrig den gamla åtgärden automatiskt med ett nytt nummer. Äldre klienter som utelämnar revisionen på dessa tre vägar får HTTP 422 och behöver uppdateras. Tidigare frysta versioner och deras bilagor är oförändrade.

## Original för en tjänst (PLAN-40)

Vid byte eller borttagning på `POST .../duties/{duty}/original.pdf` måste både utkastets revision och träffens hem stämma när Hubben sparar. Om hemmet har flyttats under överföringen får klienten 409, även om hemmet har hunnit tillbaka. Vid 412 ska klienten läsa in det ändrade utkastet. Välj tjänsten och granska sidorna igen innan ett nytt försök. Häftet med alla tjänster stannar i webbläsaren.

## Jämförelse och publiceringshistorik i Versioner (H83, #441)

`GET /api/planering/1/meets/{meet}/versions/{number}/comparison` jämför ett kontrollerat träffpaket med det aktuella utkastet. Välj numret från Drift för samma träff. Ange vad som är senast bekräftat när kontakten bryts. Saknas en körning finns ingen driftversion att jämföra med. Senaste publicering styr numret på nästa version.

Svaret anger träff, versionsnummer, kontrollsumma och utkastets revision. Visa talen först när alla fyra stämmer. Tider och spår räknas var för sig per tågbesök. Ändringar av telefonnummer på befintliga driftplatser har en egen rad. Jämförelsen läser det som faktiskt finns i utkastet efter ett eventuellt byte av underlag. Förslagens status och ändringar i pågående trafik är separata uppgifter.

Vid publicering kan planeraren lämna upp till 500 tecken i `change_note`. Texten hör till den nya versionen och följer med vid versionsbyte och tillbakadragande. Enbart en ny text skapar ingen version. Samma revisionskontroll gäller med och utan text.

Hubben sparar `publication` med versionen. Av är den inloggades namn (`author`) eller Administratör vid gemensam PIN. Var är namnet på Hubben som publicerar (`hub_name`). Hubben hämtar båda själv vid publiceringen. Äldre versioner kan sakna uppgifterna. Visa då ett streck. Använd aldrig dagens namn som ersättning.

Versionslistan lämnar ut uppgifterna och den frivilliga texten till den som får planera träffen eller leda den aktuella körningen. De saknas i den allmänna träfflistan, träffpaketet och det publika svaret från Nu. Mellan kopplade hubbar ligger uppgifterna vid sidan av versionslistan i `VersionList.publications`, per versionsnummer. Åt andra hållet ligger de i `SentVersion.publication`. Så kan även en äldre mottagare läsa versionerna utan att råka lämna ut en okänd uppgift i sin publika lista. Paketets kontrollsumma gäller även när historiken saknas.

Efter en uppgradering kan samma publicering fylla en lucka i historiken. Träff, versionsnummer, publiceringstid och paketets kontrollsumma måste stämma. Uppgifter som redan finns ändras aldrig. En moln-Hubb som kan ta emot uppgifterna skickar alltid fältet `publications`, även när det är tomt. Saknas fältet skickar Pi:n inga äldre paket på nytt för att fylla i historiken.

## Ta hem träffen hit (H35, SYNK-03, SYNK-16)

Pi:n läser listan med versioner från molnet och hämtar det som fattas innan den tar hem träffen.
På `POST /api/sync/1/meets/{meet}/home/take` kan den ange listans `mark` som `known` och den senast lästa generationen som `previous`. Äldre Pi:ar kan utelämna båda.
Vid flytten kontrollerar molnet generation, utkastets revision och versionslistan under samma skrivlås som bytet av hem. Vid en samtidig ändring får Pi:n läsa om och försöka igen.
Om svaret försvinner kan samma Pi hämta överlämningen på nytt. En uppgift i versionslistan om att Pi:n är träffens hem räcker aldrig för att börja planera där.
Pi:n läser listan även efter svaret, kontrollerar träff, hem och generation och sparar hemmet tillsammans med utkastet. Ett nytt tryck efter en lyckad flytt lämnar senare ändringar i fred.

## Lämna tillbaka efter träffen (H35, H83, SYNK-16)

Pi:n skickar sina versioner och läser sedan om molnets lista. Även indragningar, kontrollsummor och publiceringsuppgifter ska stämma.
Ett lyckat anrop för ett enstaka paket räcker inte. Före överlämningen måste listan och utkastet fortfarande stämma på Pi:n. Om någon hunnit ändra dem stannar träffen på Pi:n.
En äldre molnhubb kan behöva uppdateras för att ta emot publiceringsuppgifter.
När Pi:n skickar själva utkastet avvaktar den med nya ändringar i Planering tills hemmet har bekräftats. Det gäller även efter omstart.
Om svaret försvann visar nästa bekräftade generation vart träffen flyttat. Om överlämningen aldrig nådde fram går det att välja Lämna tillbaka igen.
Molnet kontrollerar hemmet både när ett paket kommer och när det sparas. Ett försenat paket från ett tidigare hem får aldrig ersätta molnets historik.

På Pi:n visar `GET /api/hub/cloud` det senast bekräftade hemmet i `home_here`. För en påbörjad flytt utan kvitto är `home_pending` sant, även efter omstart.
Om `home_here` är sant är det Lämna tillbaka som väntar, annars Ta hem träffen hit. Visa inte att det går att planera på någondera Hubben under tiden.
En utebliven nedladdning eller en nekad version före flytten sätter aldrig `home_pending`. Äldre Pi:ar saknar fältet.
Koppla bort kan användas först när träffen har ett annat bekräftat hem, även om en gammal flik fortfarande visar knappen.

## Driftändringar som ingår i en version (H4, H66, F5)

När Planering publicerar ett granskat utkast fryser Synk listan `included_changes` i versionsuppgifterna. Där finns bara id för de driftändringar som ingår i utkastet. Om ett nytt underlag saknar exempelvis tåget sparas det tidigare beslutet med `applied` satt till `false`. Ändringen räknas då inte med vid publiceringen. Träffpaketets innehåll och kontrollsumma beräknas som tidigare.

Vid både automatiskt och manuellt byte utgår Drift från den valda versionens lista, även på en följande Hubb. En tom lista betyder att ingen driftändring ska tas bort automatiskt. Om listan saknas på en äldre version används de daterade svar som finns lokalt. Enbart svaret Ta med i synken säger inget om vilken version som innehåller ändringen.

Vid förhandsvisningen av ett versionsbyte kan klienten skicka frågeparametern `drop` en gång för varje ändring som valts för Släpp. Svaret återger urvalet i `drop` och skälet per ändring som inte kan behållas i `cannot_keep`. Vänta på en kontroll av det aktuella urvalet före byte, även när valet gäller ett tåg som är ute.

Hubben kontrollerar valen igen vid bytet. Om Behåll är omöjligt krävs ett nytt val, även vid Tvinga igenom. Ett direkt försök får HTTP 409. Ett redan väntande byte avbryts om en senare driftändring inte kan följa med. Nu anger då den avbrutna versionen i `incompatible_switch`. En liten rättelse som skulle tappa en ändring får vänta på trafikledningen.

## Tågnummer vid en driftändring (#524)

Vid `change.made` gäller `train_number` det berörda tågets nummer vid ändringen. Ett extratåg har sitt eget nummer i `change.number`. Har det kopierats från ett annat tåg kan `copied_number` dessutom ange förlagans nummer vid kopieringen. Tågfiltret i Logg och arkivet söker på det berörda tågets nummer. En kopia hittas alltså på sitt eget nummer, även om förlagan senare byter nummer eller försvinner.

Fälten för historiska nummer är frivilliga. Saknas en sådan uppgift i en äldre logg ska läsaren inte fylla i numret ur dagens plan.

## En start från samma körning (H82, TRAFIK-29)

Läs `GET /api/drift/1/now` före valet. Skicka den visade körningens `run_key` som `expected_run` i `POST /api/drift/1/start`, även vid byte till en annan träff. Värdet motsvarar `X-TrainMeet-Run` i Anslut och Logg. `run_started` är den verkliga starttiden. Märkningen ger ingen behörighet. En klockändring påverkar inte märkningen.

Om Nu svarade 404 och ingen körning finns kan fältet vara tomt eller utelämnas. Publicering av en ny version i Planering startar ingen körning. Vid 412 eller uteblivet svar ska klienten läsa Nu, visa vad som körs och låta trafikledaren välja på nytt. Skicka aldrig automatiskt om valet med den nya märkningen. Äldre klienter utan märkning kan bara starta när inget körs. Den egna Provbanan i webbläsaren är fristående.

## Provbanan

Exemplet är den påhittade provbanan för steg 2. Den har fyra driftplatser i rad (Norrby, Åsen, Mellanå, Sjövik) med var sitt leknummer och hållplatsen Lövhult på dubbelspåret mellan Åsen och Mellanå. Mellanå–Sjövik har direktklarering. Tio tåg går en måndag, fem åt varje håll. Åsens station är kopplad i förväg med sin utsida.

I den egna provkörningen (H51) är `Preview.picture` en bild i samma format som Nu. Klockan, banan och klareringarna kommer från samma övning vid samma ögonblick. Saknas bilden fungerar knapparna som tidigare. Hämta aldrig banbilden från den ordinarie träffen i Drift, även om den också heter Provbanan.
