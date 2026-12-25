# TrainMeet TKL

TKL är stationens eget ställverk: en liten server i `tkl/` och webbappen i `apps/tkl`. Hur TKL startas och provas står i repots README under *TKL på egen dator*. Här står det som gäller TKL särskilt.

## Uppdatera programmet på en station

I **Inställningar → Uppdatering** ser du vilken TKL du kör och vilket bygge som finns i TrainMeets utgåva `pi-senaste`. En ändring av stationens utsida i Studio är en separat åtgärd.

- På Pi:n med den nya ställverkstjänsten har varje station en egen programstart. Även fjärrställverket har en egen start.
- Från källkod på Linux eller macOS kan du bygga webben enligt README och starta med `uv run python -m tkl --uppdateringar`. Använd samma startkommando nästa gång. Det byter aldrig filer i ditt Git-repo. Vanlig utvecklingsstart och egen container visar information om manuell uppdatering.
- Moln-TKL följer sin publicering från main. Den lokala knappen finns bara för lokala stationer.

Lås upp stationen med PIN och koppla från träffen. En pågående ansökan spärrar också knappen. När du trycker på **Uppdatera nu** gäller det bara den visade versionen. Ingen annan station eller Hubben startas om. Om du tappar kontakten, öppna samma adress igen och jämför byggnumret under Uppdatering.

Startprogrammet hämtar Pi-paketet från projektets utgåva på GitHub och kontrollerar kontrollsumma och byggnummer. Stationens program installeras utan administratörsrättigheter i en egen Python-miljö under `.program` i stationens datamapp. Den körande versionen finns kvar under hämtningen. När stationen är frånkopplad tas en lokal säkerhetskopia av stationens databaser före bytet. Om den nya servern inte kan öppna stationen, visa webbsidan och svara med rätt bygge inom en minut återgår stationen till föregående program och data. Efter ett strömavbrott under bytet görs återgången vid nästa start. En ny fullständig Pi-installation blir stationens nya grundversion.

## TKL i molnet

TKL i molnet (`TKL_MODE=cloud` med `TKL_ID_ISSUER` och `TKL_KONTO=on`) har inget eget lager (TKL5, TKLMOLN-05, TKLMOLN-07). Stationen hör till kontot i TrainMeet ID och ligger som stationspaket i Hubbens Synk, i molnhubben (`TKL_MOLNHUBB`, annars den första i `TKL_HUBBAR`).

- **Inloggningen** kommer i stället för första start och PIN: en inloggning för allt (TKLMOLN-10). *Lås* låser som förut, och man låser upp genom att logga in igen.
- **Dina stationer** öppnar *Mina stationer*. För varje synlig station läser TKL den visade versionen i Synk. En miniatyr visar spårplanen. För en stor bangård visas antalet växlar. Nivå 3 beskriver den sparade utrustningen. Den aktuella anslutningen kontrolleras i lokal TKL. Vid fler än sex stationer går det att söka och bläddra.
- *Öppna i Studio*, *Prova*, *Lägg till spårplan* och *Ställverket* öppnar den valda versionen. Om en nyare version hunnit sparas krävs ett nytt val. För stationen som redan är öppen behåller genvägarna arbetskopian. Bara *Läs in igen* byter ut den på samma station. *Ny station* sparar version 1 i Synk direkt.
- **Spara i molnet** sparar den station som är i bruk. Ett utkast i Rita eller Dela stationen ligger bara i arbetskopian. Granska utkastet och använd det i Studio för att få med det i nästa sparning. Kontoraden visar vilka utkast som finns kvar, även när det som är i bruk har sparats.
- Om någon har sparat en nyare version från en annan dator eller flik får du välja *Läs in den nya* eller *Spara ändå ovanpå* (H71, TKLMOLN-09). Har du utkast får du också en fråga innan du lämnar arbetskopian.
- TKL skickar med den granskade arbetskopians revision i `X-TrainMeet-Copy` (#804). Den gäller även utkasten. Om ett annat fönster har ändrat något får du granska igen (412). Om en sparning redan nått Synk när du bytt station visar *Dina stationer* vilken version som sparades. Den öppna stationen behåller sitt versionsnummer.
- I **lokal TKL** under *Inställningar* och *TrainMeet ID och molnet* sparar du den senaste versionen du gjort av utsidan, med stationens insida från samma version. Om någon hunnit spara i molnet ligger ditt tidigare versionsnummer kvar, också efter omladdning. Bara *Spara ovanpå* väljer den nyare version du ser som grund. Har du hunnit byta konto eller göra en ny lokal version får du först granska uppgifterna igen (#805, #808).
- **Anslutning** visar träffarna i kontots klubbar enligt rollerna i ID (#78 del b) och Provbanan. En träff som molnhubben kör ansluts direkt; en träff som en Pi leder ansluts genom molnhubbens relä, `/relay/{hubb}/api/station/1`, som Pi:n svarar på genom den förbindelse den redan har öppen (TKLMOLN-03, TKLMOLN-06). TKL i molnet når bara sina egna hubbar och deras reläer.
- **PROV**: en provkörning i Provbanan är skild från den riktiga träffen i hubben, och TKL märker den PROV i sidhuvudet och i Ställverket (TKLMOLN-11).

TKL:s egen fil (`tkl.sqlite3`) håller i molnet bara det som behövs medan någon arbetar: inloggningen per webbläsare (personens id och namn och ID:s token, aldrig adressen), sessionerna, arbetskopian som en cache av en version i Synk med de ändringar som inte är sparade än och versionen den bygger på, och TKL:s driftdata för arbetskopian (ställverkets läge, anslutningen till träffen med nyckeln, de senaste ögonblicksbilderna, decken och Provas resultat). Arbetskopian försvinner vid utloggning, när en annan person loggar in i samma webbläsare, när en annan station öppnas och efter en månad utan användning. Använd och spara ändringar som ska finnas kvar innan du lämnar arbetskopian.

LocoNet, nivå 3, finns bara i en lokal TKL (TKLMOLN-08). En lokal TKL har kvar sin egen station, PIN och *Spara i molnet* under Inställningar, och kan köra samtidigt (TKLMOLN-04). Utan `TKL_ID_ISSUER`, eller utan `TKL_KONTO=on`, har TKL i molnet en station per webbläsare, som före #88. Testmiljön slår på `TKL_KONTO` när TrainMeet ID kan skicka sina koder där, alltså när mejlnyckeln finns på servern, samtidigt som Catalog och CAD slutar med provinloggningen. Utan mejlnyckeln står den av, så att ingen blir utelåst.

## En ändring i taget i Koppla in

Lär in en växel eller en signal på den adress du tänker använda. Om någon ändrar stationen innan du svarar behöver du prova kopplingen på nytt. En äldre fråga kan aldrig bekräfta den nya adressen. Ett utkast i Rita måste du först granska där. Ett påbörjat arbete i Dela stationen finns kvar efter en adressändring.

Webbappen skickar den granskade stationsmodellen med adressändringar, inlärning, svar och nivåbyten. En äldre modell ger 412 och sidan hämtar det nya underlaget. Vid ett utkast i Rita svarar TKL med 409. Äldre klienter utan `X-TrainMeet-Model` får kontrollen vid lagring och vid svar på inlärningsfrågor. Ladda om sidan för kontroll även mellan Ändra och Spara.

I [webbläsarprovet](../apps/tkl/e2e/koppla-in.mjs) får växel 1 först adress 51 och sedan 57. Ett äldre svar får inte göra 57 grön. Provet körs med Rita på en lokal TKL med låtsas-LocoNet.

## Lokal frigivning i Dela stationen

En del är fast och har sin egen operatör. En lokal frigivning är ett område som tågklareraren släpper för växling en stund, med en knapp under Panelens knappar i Ställverket. Båda ställs in i Studio › Dela stationen, på samma panel och i samma utkast. Välj området sektion för sektion. TKL föreslår vilka växlar som läggs med knapparna på modulerna, vilka växlar som låses åt andra hållet och vilka signaler som visar växling. *Ta med förslaget* lägger till det som saknas och ändrar inget som ägaren har valt. *Kontroller* säger till om området inte hänger ihop, om en spak är både lokal och låst eller om en växel leder in i området utan att vara låst.

I [webbläsarprovet](../apps/tkl/e2e/dela-frigivning.mjs) blir spår 2 en lokal frigivning. Växel 1 låses i plus när den slås på och går att lägga igen när den slås av.

## Ladda upp ritning

I Studio › Rita är *Ladda upp ritning* den andra vägen in (STUDIO-01, STUDIO-03). Ägaren väljer stationens signalplan, panelritning eller spårplan som PDF, SVG eller bild, ser priset, läser den och svarar på frågorna, teckenförklaringen först. TKL:s server skickar ritningen till TrainMeet CAD:s bildkedja med personens egen token från TrainMeet ID (CAD6), och Studio gör ett förslag av CAD:s ritningsavläsning: Ritas utkast med allt gult och panelen som motorn lägger ut. *Använd ritningen* väntar tills ägaren har bekräftat förslaget, en sak i taget eller med *Bekräfta förslaget* (TKL27).

Vägen in kräver `TKL_CAD`, CAD:s adress, och inloggning med TrainMeet ID. Utan dem är den grå och säger varför, och Rita fungerar som vanligt: en lokal TKL utan internet kan bara Rita. Webbläsarprovet `apps/tkl/e2e/ladda-upp.mjs` kör en låtsad ID och en låtsad CAD själv:

```
PROV_TKL=http://127.0.0.1:8096 PROV_LATSAS=8097 CHROME_PATH=/usr/bin/google-chrome \
  node apps/tkl/e2e/ladda-upp.mjs
```

med TKL startad med `TKL_ID_ISSUER=http://127.0.0.1:8097/realms/trainmeet`, `TKL_PUBLIC_URL=http://127.0.0.1:8096` och `TKL_CAD=http://127.0.0.1:8097`.

## En spårplan från JMRI

Välj *Studio › Rita › JMRI* (TKL41, STUDIO-15). TKL läser en XML-fil från Layout Editor eller en zip med en sådan fil. Storleksgränsen är 16 MB både före och efter uppackning. En lokal TKL kan läsa den utan CAD, internet och TrainMeet ID. TKL i molnet tar emot filen på den inloggade stationen. Båda läser den i minnet. De sparar bara det förslag du väljer att göra.

Välj panel och kontrollera spåren, utfarterna och vad TKL har lämnat utanför. En panel med okända anslutningar behöver rättas i JMRI. Om en signaltyp är okänd visar TKL var signalen behöver läggas in i Rita. TKL använder panelens lägen för att lägga ut spåren på rutnätet. De anger inga avstånd i millimeter. Kontrollera särskilt riktningarna, vilka växlar som ska läggas för hand och om några växlar ska följas åt på samma spak. Du väljer själv om du vill använda förslaget till spakar.

*Gör förslaget i Rita* sparar ett gult utkast. Ett befintligt utkast ersätts bara efter ett uttryckligt val. Om någon hunnit ändra underlaget måste du granska det nya. Bekräfta varje uppgift för sig eller använd *Bekräfta förslaget* för alla återstående. *Använd ritningen* ändrar stationen. TKL räknar själv fram vägarna. Skript och styrlogik från JMRI körs aldrig. Utrustningen kopplas in separat.

Kör `pytest tkl/tests/test_studio_jmri.py tkl/tests/test_app_jmri.py` för fil- och stationsproven. Med miljövariabeln `TKL_JMRI_FIL` satt till sökvägen till `Trakvista.xml.zip` i specifikationens referensmaterial jämförs även signaler, vägar och växellägen. Webbläsarprovet ingår i `apps/tkl/e2e/rita.mjs`.

## Från CAD

Den tredje vägen in (STUDIO-01, STUDIO-03, #89 del d2) går till samma TrainMeet CAD på samma sätt. *Från CAD* listar personens anläggningar och egna godkända moduler, och *Gör förslaget i Rita* gör Ritas utkast av spårgrafen CAD skickar (tkl/studio/fran_cad.py): spåren med sin verkliga form, så att stationen får skalet Foto, växlarna, ett spår vid en fri gavel som linjeutfart och ett som slutar i en modul som stoppbock, allt gult tills ägaren bekräftar det. CAD skapar aldrig en station (CAD-15): när ägaren använder ritningen säger TKL till CAD vilken station som använder anläggningen, och CAD visar den under *Används i*.

*Läs in igen* lägger CAD:s nya spårgraf över det stationen har, efter CAD:s id, som aldrig byts (CAD-20), och visar skillnaden: nya spår, borta och flyttade, gula igen. Ägarens signaler, blockstreck, växelnummer, utfartsnamn och stationsspår på spår med samma id står kvar; det som hängde på ett spår som är borta följer inte med och står i listan. Webbläsarprovet ovan kör Från CAD efter Ladda upp ritning, med en syntetisk anläggning som CAD:s egen kod gör (`python -m cad.assembly_example`).

### Mätbilden under i Foto

För en station från CAD hämtar *Gör förslaget* och *Läs in igen* också modulernas mätbilder ur CAD (#89 del d4, CAD-13, CAD-33): fotot uträtat ovanifrån, JPEG med 1 bildpunkt per mm, och var modulen ligger i anläggningen. Bara bilder vars modulversion eller foto har ändrats hämtas igen. TKL har dem kvar med stationen (`tkl/matbilder.py`), högst 4 MB per bild och 32 MB per station, så att Foto visar dem på en träff utan internet. De följer aldrig med i stationspaketet till molnet; i TKL i molnet läses stationen in igen efter att den öppnats.

I Ställverket har Foto knappen *Mätbilden under*, av från början. Den gäller stationen på alla skärmar och skickar inga order. På: bilderna ligger under spåren, var och en klippt efter sin modul, och rälsen ritas i skalans spårvidd ovanpå fotots. Utan foton är knappen grå och säger varför; en modul utan foto ritas som vektorer. Webbläsarprovet ovan slår på den med syntetiska mätbilder som CAD:s egen kod gör (`python -m cad.matbild_example`).

När ett nytt foto av samma modulversion följer med ett nytt utkast visar Foto den tidigare mätbilden tills ägaren väljer *Använd ritningen*. Slängs utkastet ligger den tidigare bilden kvar. Vid första start med en äldre databas behåller TKL mätbilderna som finns sparade. Om ett foto redan skrivits över visas modulen som vektorer. Läs in anläggningen igen från CAD för att hämta aktuella bilder.

## Stream Deck över USB

En lokal TKL sköter sina Stream Deck själv över USB (SD50). Decket fungerar då utan att någon flik är öppen, och i alla webbläsare. TKL letar efter deck var tredje sekund, så ett deck kan kopplas in och ur när som helst. Varje deck känns igen på sitt serienummer och får förvalet för sin modell. I Ställverket står det *Decket sköts av TKL över USB* i rutan Stream Deck.

TKL i molnet öppnar aldrig USB. Där kopplas ett deck in i Chrome eller Edge med knappen *Anslut Stream Deck* i rutan Stream Deck (WebHID). Bilderna på knapparna ritas av TKL i båda fallen, så decket ser likadant ut. Ett deck som dras ur och sätts i igen kopplas in av sig självt, som över USB, utom när man har tryckt *Koppla från*. Webbläsarprovet `apps/tkl/e2e/virtuellt-xl.mjs` provar vägen med ett virtuellt XL som talar XL:s eget protokoll, utan hårdvara; läsbarheten och hur knapparna känns provas på ett riktigt XL (SD58).

Ingen modell är provad med ett riktigt deck än, så alla står som *Inte provad* (SD58). Stäng Elgatos eget program om det är igång; det håller annars decket.

### Från källkoden

```
npm ci && npm run build -w apps/tkl
uv sync
uv run python -m tkl
```

Öppna http://localhost:8090, lås upp och koppla in decket.

TKL pratar med decket genom systemets libhidapi:

- **Linux** (också Raspberry Pi OS): `sudo apt install libhidapi-libusb0`, och regeln för Elgato nedan.
- **macOS**: ingen regel behövs, men libhidapi kommer från Homebrew: `brew install hidapi`.
- **Windows**: `hidapi.dll` från hidapi-projektet bredvid Python eller i `PATH`.

Saknas libhidapi går TKL ändå, och skriver en gång i loggen att USB inte nås.

### Regeln för Elgato på Linux

Utan regeln får bara root öppna decket. Regeln ger den som är inloggad och gruppen `plugdev` rätt till Elgatos deck (tillverkare 0fd9):

```
sudo tee /etc/udev/rules.d/70-streamdeck.rules > /dev/null <<'EOF'
SUBSYSTEM=="usb", ATTRS{idVendor}=="0fd9", MODE="0660", GROUP="plugdev", TAG+="uaccess"
KERNEL=="hidraw*", ATTRS{idVendor}=="0fd9", MODE="0660", GROUP="plugdev", TAG+="uaccess"
EOF
sudo udevadm control --reload-rules && sudo udevadm trigger
```

Kör TKL som en tjänst utan inloggning, till exempel på en Pi, läggs tjänstens användare i gruppen: `sudo usermod -aG plugdev <användare>`. Koppla sedan ur decket och in igen.

### I Docker

Bilden har libhidapi. Kör den lokalt med `TKL_MODE=local` och ge containern USB-bussen. Bilden kör TKL som en egen användare, så den får också gruppen `plugdev` från regeln ovan:

```
docker build -f tkl/Dockerfile -t trainmeet-tkl .
docker run -d --name tkl -p 8090:8090 -e TKL_MODE=local -v tkl-data:/data \
  --device /dev/bus/usb --group-add "$(getent group plugdev | cut -d: -f3)" \
  trainmeet-tkl
```

`--device` ger bara de deck som är inkopplade när containern startar. Ska deck kunna kopplas in efteråt, ge hela bussen och rätten till USB-enheterna i stället:

```
docker run -d --name tkl -p 8090:8090 -e TKL_MODE=local -v tkl-data:/data \
  -v /dev/bus/usb:/dev/bus/usb --device-cgroup-rule='c 189:* rmw' \
  --group-add "$(getent group plugdev | cut -d: -f3)" \
  trainmeet-tkl
```

På macOS och Windows når Docker inte USB på det här sättet; där körs TKL från källkoden.

## Stream Deck genom Network Dock

Ett deck som sitter i Elgatos Network Dock hittas på samma nät och binds i Studio › Deck som ett deck över USB (SD57). TKL letar med DNS-SD efter `_elg._tcp` där dockan säger `dt=215`, och kopplar in decket som sitter i dockan. Det får den modellens förval, samma serienummer och samma inställningar som över USB: ljusstyrka, hålltid, roll och läge. Decket fungerar utan att någon flik är öppen.

TKL i molnet letar inte. Dockan och TKL ska stå på samma nät, till exempel en TKL på stationens dator eller en Pi.

När multicast inte går fram, som ur en container, kan adressen anges. Flera dockor skiljs med kommatecken. Utan port används 5343.

```
TKL_NETWORK_DOCK=192.168.1.20:5343
```

**En TKL i taget** styr ett deck i en Network Dock (#359). Flera TKL på samma nät ser samma docka, och den första som hittar decket får det. De andra visar i Studio › Deck vilken station som använder det, och där finns *Ta över*: den andra släpper decket direkt, och ett tryck når aldrig två stationer. Den som blev av med decket tar det inte tillbaka av sig själv; är det ledigt står *Använd här*. Startas en TKL om får den tillbaka sitt eget deck. En knapp som hölls nere när decket bytte TKL, eller när kontakten bröts, gör ingenting förrän den har släppts.

TKL:erna hittar varandra med DNS-SD (`_trainmeet-deck._tcp`) och frågar varandra på en ledig port på stationens nät. Går multicast inte fram mellan dem ser de inte varandra. Ange då `TKL_NETWORK_DOCK` bara i den TKL som ska använda decket.

Ingen modell är provad med ett riktigt deck i en docka än, så det står som *Inte provad* (SD58). Webbläsarprovet `apps/tkl/e2e/virtuellt-network-dock.mjs` kör ett virtuellt dock (`python -m tkl.deck.virtuell_dock`) som talar dockans eget protokoll, och två TKL som tar över decket från varandra. Om en riktig docka själv säger nej till en andra anslutning är inte provat än.

## Fjärrstyrning

TKL kan startas som **Fjärrställverk (ingen egen station)** för rollen fjärrtågklarerare (FR1). Vid första start väljer man det bredvid stationens ställverk och skriver ett namn, planens fjärrområde eller driftplatserna i ordning längs linjen, och en PIN. Under Inställningar ansluter fjärrställverket till hubben; där kan man också välja bland planens fjärrområden. Trafikledningen godkänner det i Klienter för varje driftplats, och det ger bara rätt att ta emot (FR4).

Sidorna är **Fjärrbild** och **Tåg och klarering**. Fjärrbilden ritar fjärrområdet och grannarna i skalet 95, bara det stationerna rapporterar (FR13, FR31–FR38, FR47, FR48). En station som erbjuds står under *Väntar på dig* med Ta emot och Avböj. En tågväg väljs med ett tryck på startsignalen och ett på målet; den blinkar tills *Lägg tågvägen* skickar den, och stationens ställverk låser den eller säger nej med skäl. *Ta bort* tar bort en väg man lagt. Under Tåg och klarering klarerar man för hela stationen, en flik per station (FR17).

Fjärrbild på en skärm och Tåg och klarering på en annan, som skärm 1 och 3 i specen: öppna TKL med `?skarm=3` på den andra skärmen och välj Tåg och klarering. Skärm 2, stationens egen bild i detalj, finns bara i stationens TKL: insidan lämnar aldrig stationen. Varje skärm minns sitt val, *Allt på en skärm* eller *Bara fjärrbilden*.

En stations egen TKL får fliken **Fjärr** med samma sidor när den styr en granne eller en granne erbjuds den (FR3).

### Fjärrtågklarerarens Stream Deck

Fjärrbilden har en ruta **Stream Deck** som i Ställverket. Decket har rollen Fjärrtågklareraren och läget Fjärr (SD37): en sida per station man styr, en knapp per tågväg i stationens fjärrkatalog, Erbjudande, Avbryt, klockan, ▶ och Läge. Ett tryck väljer en tågväg och den blinkar; ett tryck till skickar den. Knappen blir gul när vägen väntar på stationen, grön när stationens ställverk har låst den, och röd med skälet i tre sekunder vid ett nej. Håll in en väg man lagt för att ta bort den. Erbjudande tar emot en station med ett tryck och avböjer med ett håll. Ett fjärrställverks deck har alltid den rollen, också över USB och med WebHID; i en stations TKL väljs rollen under Studio › Stream Deck › Deck.

### Delarna när stationen fjärrstyrs

En station med delställverk skickar delarnas begäran och listan Klara att skicka vidare till den som fjärrstyr (FR50, FR51). Begäran står under *Väntar på dig* med Godkänn och Neka, och listan under *Klara att skicka* per station, i planens ordning, med ▲ ▼ och Skickat. Stationens eget ställverk gör det precis som tågklarerarens svar i rutan. Medan stationen fjärrstyrs visar stationens egen ruta bara, och säger varför.

### Webbläsarprovet

`apps/tkl/e2e/fjarr.mjs` provar fjärrstyrningen mot en hubb med Provbanan, en riktig station och TKL som fjärrställverk. Station A är Åsen med referensstationen Gårdsjö, som väljer sin fjärrkatalog i Studio och lämnar över i sitt eget Ställverk. Provet går igenom erbjudande, Ta emot, en tågväg som låses och blir grön, en väg som krockar och nekas med stationens skäl utan att bilden ändras, Ta bort, Tåg och klarering, en tågväg från fjärrtågklarerarens Stream Deck, och att stationen tas tillbaka. Sist byter A till Charlottendal: Rangerbangårdens begäran godkänns hos fjärrställverket, och ett tåg i Klara att skicka skickas därifrån.

```
PROV_HUBB=http://127.0.0.1:8080 PROV_TKL_STATION=http://127.0.0.1:8095 \
  PROV_TKL_FJARR=http://127.0.0.1:8093 PROV_TKL_GRANNE=http://127.0.0.1:8094 \
  CHROME_PATH=/usr/bin/google-chrome node apps/tkl/e2e/fjarr.mjs
```

Med `PROV_TKL_GRANNE`, en tredje nystartad TKL, provas också grannen: Norrbys egen TKL får fliken Fjärr när Åsen erbjuds den, tar emot och lägger en tågväg med samma fjärrbild (FR3).

Hubben kör Provbanans fasta utsida för Åsen. Dess fjärrkatalog och översikt har Gårdsjös id:n, så vägarna fjärrställverket begär är desamma som stationens egna.

## Fjärrstyrning, stationens sida

I Studio › Inställningar › Fjärrstyrning väljer ägaren vilka av stationens tågvägar in och ut som får begäras från fjärr, ställer in stationsautomaterna (A3, A2, A1, AN och AU, och lokalfrigivningen) och säger vem som får ta emot stationen. Valet sparas med stationsmodellen och följer med nästa version av utsidan, med en översikt för fjärrbilden. En station på nivå 0 har ingen fjärrkatalog.

I Ställverket visar en rad driftformen: Bemannad, Erbjuden, Fjärrstyrs från …, Kontakt saknas eller Automatik, med Lämna till … och Ta tillbaka. Medan stationen fjärrstyrs lägger dess egen panel inget, utom i ett lokalt område som den som fjärrstyr har gett. TKL svarar själv på tågvägarna som begärs från fjärr, kopplar automaterna och rapporterar läget till Hubben några gånger i minuten, så länge den är ansluten.
