# TrainMeet Hub på en Raspberry Pi

Hubben på Pi:n körs som tjänster i systemd, utan containrar (DRIFT-20). Molnhubben körs i en container i testmiljön (`deploy/testmiljo`).

## Det här behövs

- En Raspberry Pi 4 eller 5 med Raspberry Pi OS (Trixie eller senare, 64-bit). Skrivbordet behövs inte.
- Internet vid installationen och vid en uppdatering. Under träffen behövs inget internet.

## Installera

1. Skriv Raspberry Pi OS på minneskortet med Raspberry Pi Imager. Välj ett namn på Pi:n, till exempel `trainmeet`, och ställ in Wi-Fi och SSH där.
2. Starta Pi:n och logga in med SSH.
3. Hämta installationen och kör den:

   ```sh
   curl -fsSLO https://github.com/beahead-ab/trainmeet/releases/download/pi-senaste/install.sh
   sudo sh install.sh
   ```

4. Öppna `http://trainmeet.local/` i webbläsaren. Byt `trainmeet` mot namnet du gav Pi:n. Välj hubbens namn och en PIN-kod.

## Vad installationen gör

- Den installerar `python3`, `python3-venv`, `curl`, `avahi-daemon`, `avahi-utils` och `mosquitto` om de saknas. Den installerar `python3-dbus` om Pi:n kör NetworkManager. Den byter aldrig nätverksprogram.
- Den skapar användaren `trainmeet`. Träffarna, inställningarna och nycklarna hamnar i `/var/lib/trainmeet`, och dit går en uppdatering aldrig.
- Den hämtar Pi-paketet från utgåvan `pi-senaste` och kontrollerar kontrollsumman. Sedan installeras hubben och de låsta beroendena, med sina kontrollsummor, i `/opt/trainmeet/releases/<ändring>`. `/opt/trainmeet/current` pekar på den som körs.
- Den installerar också labwc och Chromium, och en webbläsare i kioskläge per HDMI-utgång (SKARM-10, SKARM-14). Det är på som förval. `--inga-skarmar` stänger av. Se Skärmarna nedan.
- Den installerar tre tjänster:
  - `trainmeet-hub`, som är hubben på port 80 och körs som `trainmeet`;
  - `trainmeet-network`, som är Pi:ns nätverkstjänst för kortet Pi:ns nät och körs som root, utan TCP, med bara Unix-socket;
  - `trainmeet-update`, som är uppdateringen och startas från kugghjulet.
- Mosquitto tar emot TMBoxarna på port 1883 (DRIFT-22). Boxarna ansluter utan nyckel, som förut, och hittar hubben själva med DNS-SD (`_tmbox._tcp`).
- Ett USB-minne med FAT eller exFAT monteras i `/media/trainmeet-usb`. Dit kopieras varje drifthändelse (DRIFT-21), och där läses en fil med en ny PIN-kod (H46).

## TMBoxarna

En box med firmware 0.7 eller senare hittar Pi:n på träffens nät och hamnar under Väntar i Klienter, när en träff körs. Ge den en driftplats där. Utan riktiga boxar går det att prova med en låtsad box från en dator på samma nät:

```sh
uv run python deploy/tmbox_prov.py --host trainmeet.local --box prov-1 --seconds 60
```

För att prova samma två bildstorlekar som boxarna använder, kör en gång per storlek.
Ge boxen en driftplats i **Klienter** medan den är ansluten.

```sh
uv run python deploy/tmbox_prov.py --host trainmeet.local --box prov-1 --seconds 60 --strict
uv run python deploy/tmbox_prov.py --host trainmeet.local --box prov-2 --display 20x4 --seconds 60 --strict
```

Med `--strict` måste första bilden komma inom tio sekunder och Hubben måste svara på
ett livstecken från just den boxen. Provet granskar varje bild, även före tilldelning.
Det kontrollerar profilnamn, vald storlek, tecken, specialtecken och platsen för tågnumret.
En verklig box kan även visa en mindre bild på en stor skärm. Här kräver vi den storlek vi valde.
Prova sedan tangentbord, skärm och ljud på de riktiga boxarna enligt [Hemmaprovet](HEMMAPROVET.md).

Varje box har en egen kö i hubben, så en box som hänger tar aldrig de andra med sig (H73).

## Skärmarna

Pi:ns två HDMI-utgångar visar var sin vy i helskärm (S4). Det är på som förval. En Pi utan skärmar stänger av det:

```sh
sudo sh install.sh --inga-skarmar
```

Omstarten efter installationen görs som ett eget steg (`sudo reboot`), inte i samma kommando. Installationen loggar in användaren `trainmeet-skarm` på tty1, startar labwc och öppnar Chromium i kioskläge på `/skarm?utgang=1` och `/skarm?utgang=2`. Webbläsarna väntar på hubben och startar om om de stängs. Varje utgång sitter fast på hubben och ansluter själv, utan träffens kod, när den når hubben på `127.0.0.1`. Det är undantaget från SKARM-09. De hamnar under Väntar som Pi:ns skärm 1 och Pi:ns skärm 2. Skärmlåset är hubbens PIN. En skärm på en annan dator ansluter fortfarande med träffens kod.

Pi:ns webbläsare ber om svenska, eftersom Raspberry Pi OS annars ger engelska sidor (ST10). Ett ställverk eller ett fjärrställverk byter till engelska med knappen English under Inställningar, och valet står kvar på Pi:n.

Utgångarna ligger på `HDMI-A-1` och `HDMI-A-2`. Namnen står i `/etc/trainmeet/skarmar` och kan bytas där; kör sedan installationen igen så labwc får dem. De kontrolleras vid hemmaprovet. `--inga-skarmar` stänger av skärmarna vid nästa omstart och skriver `/etc/trainmeet/inga-skarmar`, så en uppdatering inte slår på dem igen. `--skarmar` slår på igen. Paketen labwc och Chromium lämnas kvar när skärmarna stängs av.

### Från klockan till telefonen

Välj Klocka i Klienter. På en träff utan molnkoppling ska länken i klockans QR-kod gå till Pi:ns namn på träffens nät. Om Pi:n heter `klubb-pi` blir adressen `http://klubb-pi.local/`. Skärmen själv använder fortfarande `127.0.0.1`. En träff med molnkoppling har kvar länken till molnhubben.

Prova utan internet på en lokal övningsträff. Anslut telefonen till samma nät som Pi:n och skanna **Träffen**. Kontrollera att klockan och banan syns utan inloggning. Välj **Dela träffen** i telefonen och jämför länken med den på skärmen. Om telefonen inte hittar namnet, kontrollera att den kan öppna Pi:ns adress på nätet och att nätet tillåter lokal namnuppslagning med mDNS.

## Stationerna

En Pi kan köra flera stationer, med ett LocoNet för alla (STV-40). Vilka den ska köra väljs i installationen, med stationens id, det korta namnet från Studio:

```sh
sudo sh install.sh --stationer=alfa,beta
```

Valet skrivs i `/etc/trainmeet/stationer` och ligger kvar vid en uppdatering. Utan `--stationer` rör installationen inte filen. `--inga-stationer` skriver en tom lista, och den vinner om båda flaggorna ges. Ett tomt `--stationer=` ändrar inget.

När filen har stationer startar Pi:n en lokal TKL för varje id, i den ordningen. Den första lyssnar på port 8090, nästa på 8091, och så vidare. Varje station har en egen katalog under `/var/lib/trainmeet/tkl/` och en egen webbläsare i kioskläge, på samma sätt som hubbens skärmar. Station 1 läggs på den första HDMI-utgången och station 2 på den andra. Finns det fler delar de på utgångarna. En utgång som ingen station fick behåller hubbens skärm. Saknas filen, eller är listan tom, startar ingen lokal TKL och skärmarna är som förut.

Två eller fler stationer delar ett LocoNet på `127.0.0.1`. LocoBufferns serieport kan stå i `/etc/trainmeet/stallverk.env` som `TRAINMEET_LOCONET=/dev/ttyACM0`. Utan den raden är bussen en lokal provbuss, bara mellan ställverken, och panelerna säger det. Det är inte kontakt med banan. Installationen lägger användaren `trainmeet` i gruppen `dialout` när den finns, så att serieporten går att öppna. En enda station öppnar porten själv i Koppla in, som en lokal TKL gör i dag, så länge fjärrställverket är av.

Är porten satt men LocoBuffern saknas vid start, eller bryts läsningen eller skrivningen sedan, ekar ställverken inte lokalt. Båda panelerna visar att den fysiska bussen saknas eller har brutits. Processen provar porten igen varannan sekund och skickar inget som låg kvar. När porten är tillbaka står det på båda panelerna att LocoBuffern är tillbaka. Anslut igen i Koppla in på varje station. Inget kommando från före avbrottet skickas, och ställverket väntar på ny återkoppling från banan. En anslutning till den lokala delningen är inte i sig kvitto på att LocoBuffern svarar.

Loggen är `journalctl -u trainmeet-stallverk`.

## Fjärrställverket

Fjärrställverket (TrainMeet Fjärrstyrning) kan köras på samma Pi som Hubben och de lokala ställverken, så att fjärrstyrningen hemma går samma väg som på träffen (FR46). Det är av som förval. Utan flagga, och utan filen, startas det inte och skärmarna ändras inte.

```sh
sudo sh install.sh --fjarr=vast
```

`vast` är fjärrområdets id i planen. Valet skrivs i `/etc/trainmeet/fjarr` och ligger kvar vid en uppdatering. `--inget-fjarr` stänger av och vinner om båda flaggorna ges. Ett tomt `--fjarr=` ändrar inget.

När det är på startar Pi:n en TKL till, på port 8190, med en egen katalog under `/var/lib/trainmeet/tkl/` och en egen webbläsare i kioskläge när skärmarna är på. Rutan läggs på nästa HDMI-utgång efter stationerna. En utgång som ingen fick behåller hubbens skärm. Första starten frågar fortfarande efter namn och PIN, som för en station.

Fjärrställverket använder Hubben på samma Pi, `http://127.0.0.1`. Kör minst en station delar de samma LocoNet. En ensam station utan fjärrställverk öppnar porten själv, som förut. Utan stationer startar fjärrställverket ändå, utan LocoNet-delning, mot hubben på Pi:n.

Ett ogiltigt fjärrområde skrivs inte. En fil som inte går att läsa startar inte fjärrställverket. De lokala ställverken startar ändå. Installationen avbryter innan den körande versionen byts, om filen redan ligger kvar och inte byts i den körningen.

## Uppdatera

Kugghjulet → Uppdatering visar Ny version finns när det finns en nyare version i `pi-senaste`. Pi:n ser efter högst en gång i timmen, och bara när någon har Inställningar öppet. Tryck Uppdatera nu, eller Sök och installera. Det går inte medan en träff pågår. Pi:n hämtar den senaste versionen och startar om hubben. Svarar hubben inte inom en minut går Pi:n tillbaka till versionen före. De tre senaste versionerna sparas.

### Bara ett ställverk

Öppna **Inställningar → Uppdatering** i den lokala TKL du vill uppdatera. Stationen behöver vara frånkopplad även om träffklockan står stilla. Den egna programstarten kontrollerar utgåvan, startar om enbart denna TKL och kan gå tillbaka om den inte svarar. Övriga stationer och Hubben fortsätter som tidigare. Se [programuppdateringar i TKL](../../tkl/README.md#uppdatera-programmet-på-en-station) för installation och återgång.

## Glömd PIN-kod

Det finns två sätt att sätta en ny PIN-kod:

- med kommandot `sudo -u trainmeet /opt/trainmeet/current/venv/bin/python -m hub.pin` på Pi:n (läs in inställningarna först: `set -a; . /etc/trainmeet/hub.env; set +a`);
- med en fil som heter `trainmeet-ny-pin.txt` på ett USB-minne, med den nya PIN-koden på första raden. Sätt i minnet i Pi:n. Filen tas bort när den har lästs.

## Om något går fel

- Hubbens logg: `journalctl -u trainmeet-hub`
- Nätverkstjänsten: `journalctl -u trainmeet-network`
- Uppdateringen: `journalctl -u trainmeet-update`, och `/var/lib/trainmeet/update.json`
