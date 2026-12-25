# Hemmaprovet (ärende 77)

Första hårdvarudagen (H64): en Pi och två stationer hemma, med boxar, en TKL och TMBox-appen, i en timme utan internet. Casper och Claude gör provet tillsammans. Varje steg säger vad som ska hända; det som inte händer skrivs i ärende 77.

Omstarten, lasten och telefonens kvittens provas var för sig (A–D nedan), så att det ena inte stör det andra. Grundprovet, A och B görs utan internet. Telefonens notis i C och D behöver internet till Pi:n, eftersom Pi:n inte har någon nyckel till Apples push: notiserna går från Pi:n genom molnhubben till Apple (F20, SYNK-05). Allt körs på en provträff, aldrig på en riktig träff, och lasten går bara mot Pi:n på träffens nät: skripten vägrar adresser utanför träffens nät och den här datorn.

## Före provet

Ange Pi:ns egen adress i A och B, till exempel `http://trainmeet.local`. Om adressen leder vidare till en annan sida stannar kontrollen där eller räknar svaret som ett fel. Kontrollera adressen på träffens nät innan du gör om provet.

- En Raspberry Pi 4 eller 5 med hubben installerad (`README.md` i den här mappen) och en provträff publicerad i molnhubben, som Pi:n har kopplats till och följer (SYNK-08).
- Två TMBoxar: en med ESP8266 och en med ESP32 (BOX-24).
- En dator med TKL (`uv run python -m tkl`) och en iPhone med TMBox-appen och notiser påslagna.
- En dator med det här repot (`uv sync`) på träffens nät, för A och B.
- Ett provnamn och en provbild för en förare. Kontrollera vilket provnät som är angivet på varje Hubb. Nätet hör till maskinen (SYNK-07). Använd enbart provuppgifter och lämna koder, QR-bilder och lösenord utanför protokollet.
- Molnhubben har Apples push-nyckel. Logga in på molnhubben med dess PIN och öppna `/api/hub/push`: `"service": "apns"` betyder att nyckeln finns, `"fake"` att notiserna bara hamnar i den låtsade tjänsten och aldrig når telefonen. Nyckeln läggs ut med testmiljön; se `deploy/testmiljo/compose.yaml`.
- Kontrollerna "Tester" och "Pi-paketet" är gröna på den version Pi:n kör. "Tester" provar redan utan hårdvara omstarten med strömmen bruten (`tests/test_hemmaprovet.py`) och kvittensen från notisen genom reläet (`hub/tests/test_relay.py`).

## Provet

1. **Utan internet.** Dra ur internet till Pi:n. Starta träffen under Nu och klockan.
2. **Boxarna** hittar Pi:n själva och hamnar under Väntar i Klienter. Ge dem var sin driftplats (BOX-04, BOX-10).
3. **TKL** hittar Pi:n under Inställningar › Anslutning och ansluter utan kod. Godkänn den i Klienter. Svara på Hubbens fråga om utfarterna om den kommer (KLAR-13, H26).
4. **Klarera** ett tåg från en box till TKL: TKL ger klart, boxen avgår, TKL trycker Ankommit (KLAR-26).
5. **Dra ur nätet på den ena boxen.** Den andra fortsätter utan att vänta (BOX-24, H73).
6. **Skärmarna** (SKARM-10, SKARM-14). Installationen slår på dem som förval. Båda HDMI-utgångarna visar helskärm. De ansluter själva, utan träffens kod, och syns under Väntar som Pi:ns skärm 1 och Pi:ns skärm 2. De får var sin vy i Klienter. Skärmlåset låses upp med hubbens PIN. Kontrollera att utgångarna heter HDMI-A-1 och HDMI-A-2. Namnen står i `/etc/trainmeet/skarmar`.
7. **Deltagarna på träffens nät** (DELT-10, DELT-18). Öppna Pi:ns sida i telefonens webbläsare utan inloggning. Läs tiden och följ tåget på banan. Kontrollera att du kan öppna Dela träffen och se träffens provnät. Kontrollera provförarens namn och bild under Förare i Lokföraren.

### A. Omstart utan nät (DRIFT-18, H33)

1. Träffen går med klockan igång, och en box har en begäran som väntar.
2. Kör `uv run python -m deploy.hemmaprovet fore --hub http://trainmeet.local --pin <PIN>`. Läget skrivs i `hemmaprov-omstart.json`, utan namn och nycklar.
3. Dra ur strömmen till Pi:n, vänta tio sekunder och sätt i den igen.
4. Kör `uv run python -m deploy.hemmaprovet efter --hub http://trainmeet.local --pin <PIN>`. Den väntar på Pi:n. Alla rader ska ha ✓, och sista raden är "Träffen står kvar efter omstarten".
5. Boxarna visar bilden igen, och TKL och telefonen har kontakt utan ny kod. Skärmarna visar sina vyer.
6. Starta klockan under Nu.

Titta också på de öppna klareringarna. En väntande fråga och ett tåg som redan har fått klart kan ha samma nummer. Provet jämför både svaret och om tåget har avgått. Stod klockan still även före omstarten ska allt vara lika. Gick den, jämför ändringarna med Logg. Någon kan ha hunnit svara mellan avläsningen och strömavbrottet.

Se särskilt efter raden ”Samma körning som före omstarten”. En ny start av samma version av träffen kan visa precis samma klockslag. Om filen kommer från en äldre version av provet kan uppgiften om körningen saknas. Börja då om med steg 1 och ta en ny bild med `fore`.

Klockan stannar på senast sparade tid (H33), alltså vid Drifts senaste händelse före strömavbrottet. `efter` skriver hur långt det är.

### B. En timme med last (SYNK-29)

Kör lasten för sig, inte under A: en omstart mitt i ger fel i provet.

```sh
uv run python -m deploy.belastning --hub http://trainmeet.local --pin <PIN> \
    --clients 30 --boxes 40 --assign-boxes --phones 100 --seconds 3600 --report-every 300 --strict
```

Boxarna får var sin uppgift. Utan `--assign-boxes` visar de i stället vänteläget. Klienterna fördelas i tur och ordning på driftplatserna. På en liten bana får flera klienter samma plats. Använd en provträff med minst 30 driftplatser utöver hållplatserna för att prova 30 olika stationer.

Läget skrivs var femte minut. Se att alla 170 klienter har fått svar och att stationerna även gjort tåguppslag. Provet ska visa rätt plats för varje stationsbild, fullständiga rader på boxarna och svar på rätt kommando. Drift ska svara utan fel och 99 av 100 svar ska komma inom en sekund på varje rad. De simulerade klienterna godkänns under Klienter som riktiga, så kör provet på en provträff. Skriv sista läget i ärende 77.

Läs också **Per klient som fått svar**. Där ser du det minsta och största antalet svar per klient, den högsta tiden för 99 av 100 svar hos en enskild klient och hur många som kommer över en sekund. En av telefonerna kan få vänta ofta även när gruppen klarar tidsgränsen. Anteckna det i provet. `--strict` bedömer fortfarande svarstiden för varje grupp.

### C. iPhone-kvittens på träffens nät (BOXIOS-18)

1. Sätt i internet till Pi:n igen. Den hittar molnhubben själv. Utan internet kommer ingen notis: den går från Pi:n genom molnhubben till Apple. Svaret från notisen går däremot direkt till Pi:n på träffens nät.
2. Telefonen är på träffens wifi, och appen är ansluten och godkänd för en driftplats.
3. Lås telefonen. Begär klart till telefonens plats från TKL eller en box på grannstationen.
4. Notisen kommer på låsskärmen. Tryck Ge klart i notisen. Grannstationen ser klart inom några sekunder.

### D. iPhone-kvittens genom reläet (BOXIOS-18, SYNK-11)

1. Pi:n har kvar internet från C.
2. Stäng av wifi på telefonen, så att den går på mobildata.
3. Begär klart till telefonens plats igen. Notisen går från Pi:n genom molnet.
4. Tryck Ge klart i notisen. Svaret går genom reläet till Pi:n, och grannstationen ser klart.

**Deltagarna över internet** (DELT-08, DELT-18, DELT-20). Låt telefonens wifi vara avstängt. Öppna träffens publika länk i en ny privat flik utan inloggning. Jämför klockan och tågets läge med Pi:n. Se efter att namn på personer, foton, nätuppgifter och koden för att ansluta till wifi är dolda. Den som är inloggad kan se uppgifter som finns på just den Hubben. Logga ut efter provet och kontrollera att de försvinner igen. Slå på telefonens wifi.

## Efteråt

- Se att molnhubben följer det Pi:n gjorde (SYNK-14).
- Skriv resultatet i ärende 77: raderna från `efter`, belastningsprovets sista läge och hur C och D gick.
