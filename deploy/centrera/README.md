# TrainMeet hos Centrera

Centrera är produktionsmiljön för nästa generation (ST26).

## Serverpaket för Docker Compose

Med målet `centrera` bygger *Tester* på `main` sex avbilder efter åtta godkända kontroller.
Paketet `trainmeet-server-<full revision>` innehåller `avbilder.tar.gz` och `SHA256SUMS`
i ett dygn. Samma avbild används för Hubben och Pi. Konton, driftuppgifter, volymer och
konfiguration ligger utanför paketet. Ett lyckat bygge bekräftar att paketet är färdigt.
Driften behöver fortfarande hämta, verifiera och installera det.

Före uppladdningen läser samma jobb det färdiga arkivet med
`python3 -m deploy.centrera.arkiv "$GITHUB_SHA" "$RUNNER_TEMP/leverans"`.
Kontrollen jämför de sex taggarna med revisionen och kontrollerar Linux/amd64,
Docker- och OCI-manifest, konfigurationer samt lager före och efter dekomprimering.
Jobbsammanfattningen redovisar kontrollsummor och storlek i byte. Delade lager
räknas en gång. Docker kan behöva ytterligare utrymme för import och tillfälliga
filer. Räkna också med kopior och plats för föregående version.

Kontrollen stöder det format som GitHubs containerd använder vid `docker image save`.
På en PR provar ID-jobbet formatet med de båda avbilder som det redan har byggt.
Ett okänt format stoppar leveransen. Ingen avbild körs av arkivkontrollen.
Ett korrekt arkiv visar vad bygget innehåller. Kontrollera även byggkällan,
GitHubs yttre ZIP-summa och att samma paket har hämtats innan det tas i bruk.

Variabeln `TRAINMEET_DEPLOY_TARGET` i GitHub styr nya körningar på main.

| Värde | Efter kontrollerna |
|---|---|
| `centrera` | Bygg serverpaketet för Centrera |
| `scaleway` | Endast manuell körning på main kan starta den äldre testmiljön |
| Tomt eller annat värde | Ingen automatisk leverans |

Det manuella valet **Bygg bara serverpaketet för Centrera** på main bygger paketet
oavsett mål och spärrar start av testmiljön. Återöppna aldrig den äldre miljön efter
skrivningar på Centrera utan att först återföra och kontrollera ändringarna.

### Bekräfta en leverans

Kontrollera repo, gren, granskad revision, tester, arkivets SHA-256 hos GitHub och
`sha256sum -c SHA256SUMS` innan avbilderna används. Kontrollera säkerhetskopior,
lagringsutrymme och eventuella migreringar före bytet. Använd enbart de verifierade
avbilderna med rätt kontrollsummor på servern. Håll föregående version och
dess konfiguration tillgängliga tills kontrollen har gått igenom. Byt inte tillbaka
automatiskt om databasändringar eller nya skrivningar gör den gamla versionen osäker.

Kör *Kontrollera apparna hos Centrera* på main efter ett versionsbyte. Ange hela
revisionen för att även kunna kontrollera en tidigare godkänd version. Jobbet läser
enbart publika HTTPS-svar. Det kräver rätt version och hälsosvar från alla sex
appar samt rätt mål för tryckta taggar. Sätt `TRAINMEET_CENTRERA_AUTO=true` först
när servern hämtar nya paket automatiskt. Då körs kontrollen även efter ett paketbygge
vid push på main. Den kan köras manuellt oberoende av inställningen.

Samma kontroll kan köras i en molnmiljö med Python utan åtkomst till servern.
Ange den fullständiga revisionen från den godkända leveransen, exempelvis
`python3 -m deploy.centrera.publik "$REVISION"`. Standardinställningarna
`HTTPS_PROXY` och `NO_PROXY` används när de finns. TLS-kontrollen är på och
ompekningar följs aldrig. Ett svar från en inloggningssida får inte dölja ett fel.

## Bygggrenar för Railpack

För den äldre plattformens byggprov byggs tjänsterna med
Railpack ur det här repot och körs som containrar som uid 10001, med bara `/tmp` skrivbar
och flyktig, med PostgreSQL (Supabase) och S3-lagring bredvid, och med hemligheterna som
variabler. Den gamla testmiljön hos Scaleway (`deploy/testmiljo/`) rörs inte av det här.

Kontrollen *Centreras villkor* bygger tjänsterna här med Railpack och startar dem på samma villkor,
mot en egen PostgreSQL och en S3-lagring, vid varje PR.

## När ID-tillägget byggs

Docker och Railpack kör `sh build.sh prepare` följt av `sh build.sh package` i
`id/email-code`. Java 21 kompilerar tillägget mot biblioteken i samma Keycloak-bild
som ska köra det. Det går också att bygga lokalt med Maven och `pom.xml`.

Med tom cache hämtar skriptet en enda fil för att köra Java-proven,
[JUnit Platform Console Standalone](https://docs.junit.org/5.11.4/user-guide/#running-tests-console-launcher).
Det kontrollerar SHA-256 mot det låsta värdet i skriptet även när filen finns i
cachen. Vid uppgradering jämför vi originalfilen på Maven Central med
[Googles spegel](https://docs.cloud.google.com/docs/buildpacks/java#google_cloud_hosted_maven_central_mirror)
och uppdaterar version och kontrollsumma tillsammans. Railpack låser cachen medan den används.

Vid HTTP 429 eller 503 från Maven Central prövas spegeln. Om båda svarar så
väntar skriptet 10 och sedan 30 sekunder före två nya försök med båda källorna.
Kvarstående fel stoppar bygget. Fel version, fel vid kontroll av filen, uteblivna
prov och underkända prov stoppar bygget direkt. Kör bara om senaste `main`.

## Tjänsterna

| Tjänst | Gren | Katalog | Hälsokontroll |
| --- | --- | --- | --- |
| Taggarnas adress (trainmeet.app, #286) | `main` | `deploy/centrera/taggar` | `/healthz` |
| Catalog | `centrera-catalog` | roten | `/healthz` |
| CAD | `centrera-cad` | roten | `/healthz` |
| TrainMeet ID | `centrera-id` | roten | `/healthz` |
| Hubben | `centrera-hub` | roten | `/healthz` |
| Låtsas-Pi:n (#73) | `centrera-hub`, en tjänst till | roten | `/healthz` |
| TKL i molnet | `centrera-tkl` | roten | `/healthz` |

Catalog och CAD behöver hela repot (kontrakten, `uv.lock` och webbapparna), och Centreras portal
har inget fält för Railpacks `--config-file`. Därför har de var sin publiceringsgren,
`centrera-<tjänst>`, som jobbet *Centreras publiceringsgrenar* gör om ur `main` när alla
kontrollerna är gröna där: repot som det är vid ändringen, med tjänstens konfiguration ur
`deploy/centrera/<tjänst>/railpack.json` som `railpack.json` i roten och ändringen som
`TRAINMEET_COMMIT` (`deploy/centrera/paketera.py`). Kontrollen *Centreras villkor* bygger samma
byggkontext ur varje PR, utan `--config-file`, så det som provas är det som Centrera bygger.

[Jobbet för bygggrenarna](publicera-gren.sh) jämför den valda revisionen med aktuell
`main` på GitHub. Vid ett avbrott försöker det läsa igen. En avbruten läsning får aldrig
skapa en ny gren. Om två körningar publicerar samtidigt godtas den andra körningens
resultat först när hela Git-trädet stämmer, inklusive filnamn och körbara filer.
En äldre omkörning lämnar en nyare huvudversion i fred. En lyckad kontroll av
bygggrenen säger inget om vilken avbild som kör i Kubernetes.

I Centreras portal, för varje tjänst:

- **Repo och gren:** `beahead-ab/trainmeet`, grenen i tabellen.
- **Katalog:** roten (tom, eller `/`).
- **Byggvariabler:** inga behövs för bygget.
- **Startkommando:** lämna tomt; det står i `railpack.json`. Vill portalen ha ett, är det
  `exec /app/.venv/bin/uvicorn <tjänst>.app:app --host 0.0.0.0 --port "${PORT:-8080}" --proxy-headers --no-access-log`,
  med `catalog` eller `cad` som tjänst, och för ID
  `exec /app/.venv/bin/python /app/deploy/centrera/id/start.py`. Hubbens och TKL:s står i
  `deploy/centrera/hub/railpack.json` och `deploy/centrera/tkl/railpack.json`.
- **Port:** den Centrera ger i `PORT`.

Grenarna ändras bara av jobbet; skriv aldrig i dem. Grenen ändrar inget hos Centrera förrän en
tjänst där pekar på den.

TrainMeet ID är tre program i en container, på en adress som `id.trainmeet.se`: Keycloak
med vårt tillägg och realmen, ID:s API med webbappen, och Caddy framför dem på `PORT`
(`deploy/centrera/id/start.py` och `Caddyfile`). Keycloak och API:t lyssnar bara inne i
containern, så Keycloaks administration och realmen master nås inte utifrån. Hemligheterna
kommer som variabler och skrivs vid start till ett valv i `/tmp`, som bara containerns användare
kan läsa; de tas ur miljön för de tre programmen. `/healthz` svarar `ok` först när både Keycloak
och API:t är redo. Keycloaks cache är lokal: ID körs som en instans.

## Variablerna

Sätts hos Centrera, aldrig i repot. Namnen står i `catalog/settings.py` och `cad/settings.py`.
Portalen skapar inga apphemligheter själv: hemligheterna (lösenord, klienthemligheter, nycklar)
levereras av Centrera som referenser till appen, och resten sätts som vanliga variabler.

**Lagringen.** Centreras egen S3-lagring (ObjectStore) har en HTTPS-adress och regionen
`se-sto-4`. Varje tjänst får en egen nyckel från Centrera, som bara når tjänstens egen hink.
Portalens visningsbara S3-nycklar används aldrig av apparna: de når hela organisationens
lagring, också säkerhetskopiorna.

**Catalog**

- `CATALOG_DATABASE_URL`: PostgreSQL. Direktanslutningen; Catalog använder sessionens
  inställningar och lås, som en pool i transaktionsläge inte släpper igenom.
- `CATALOG_PUBLIC_URL`, `CATALOG_ID_ISSUER`, `CATALOG_ID_SECRET` och `CATALOG_ID_API`: inloggningen
  med TrainMeet ID och ID:s API.
- `CATALOG_TAG_BASE` är `https://trainmeet.app/t/` även vid flytt. Tryckta länkar och taggar behåller sin adress. Kontrollera med `sh deploy/testmiljo/taggar.sh trainmeet.app catalog.trainmeet.se` från repots rot efter bytet. Båda anropen ska ge 302 med samma sökväg och frågesträng (C38).
- `CATALOG_PICTURES_S3_ENDPOINT`, `_BUCKET`, `_REGION` (`se-sto-4`), `_ACCESS_KEY` och
  `_SECRET_KEY`: hinken för bilderna, med Catalogs egen nyckel. Adressen får ha en sökväg, som
  Supabase Storages `https://<värd>/storage/v1/s3`. Utan hink kan bilderna inte sparas här,
  eftersom bara `/tmp` går att skriva.
- `CATALOG_FLYTT_PEPPER`: för flytten från gamla TrainCatalog (CAT-204).
- Bara i en testmiljö: `CATALOG_TRIAL_LOGIN=on` och `CATALOG_SIMULATED_TAGS=on`.

**CAD**

- `CAD_DATABASE_URL`: PostgreSQL, direktanslutningen, som Catalogs.
- `CAD_PUBLIC_URL`, `CAD_ID_ISSUER`, `CAD_ID_SECRET` och `CAD_ID_API`.
- `CAD_PHOTOS_S3_ENDPOINT`, `_BUCKET`, `_REGION` (`se-sto-4`), `_ACCESS_KEY` och `_SECRET_KEY`:
  CAD:s egen hink och nyckel, aldrig Catalogs.

**TrainMeet ID**

- `ID_PUBLIC_URL`: ID:s adress, till exempel `https://id.trainmeet.se`. Keycloaks
  `KC_HOSTNAME` och API:ts adress om inget annat sägs.
- `KC_DB_URL` (`jdbc:postgresql://<värd>:5432/<databas>?sslmode=require`), `KC_DB_USERNAME` och
  `KC_DB_PASSWORD`: Keycloaks databas. `ID_API_DATABASE_URL`: ID:s API:s, en annan databas.
  Båda direktanslutningen, inte en pool i transaktionsläge.
- `KC_BOOTSTRAP_ADMIN_USERNAME` och `KC_BOOTSTRAP_ADMIN_PASSWORD`: första starten.
- Klienterna i realmen: `ID_APP_SECRET`, `ID_CATALOG_SECRET`, `ID_CATALOG_URL`, `ID_HUB_SECRET`,
  `ID_HUB_URL`, `ID_CAD_SECRET`, `ID_CAD_URL` och `ID_TKL_URL`.
- `ID_API_CATALOG`: Catalogs adress, för personens fil och när ett konto tas bort. CAD nås på
  samma sätt på `ID_CAD_URL`, eller på `ID_API_CAD` om den är satt.
  `ID_SUPPORT_ADDRESS`: dit Hjälp och fel går.
- Ange `ID_API_HUBS` som ett hemligt JSON-objekt för kontoexport och borttagning
  (KONTO-31). Varje ansluten Hubbs HTTPS-adress är en nyckel i objektet. Värdet
  är samma hemlighet som i just den Hubbens `TRAINMEET_ACCOUNT_KEY`. Använd 32
  slumpbyte i hexformat, olika för varje Hubb. Anslut bara online-Hubbar.
  Aktivera mottagaren i Hubben först. ID försöker igen tills varje Hubb har
  bekräftat borttagningen. Kontrollera tabellen `hub_removal` före adressbyte.
- Mejlen: `ID_SMTP_HOST`, `ID_SMTP_PORT`, `ID_SMTP_SSL`, `ID_SMTP_STARTTLS`, `ID_SMTP_AUTH`,
  `ID_SMTP_USER`, `ID_SMTP_FROM` och `ID_SMTP_PASSWORD`. Se *Mejlen* nedan.
- Valvet, alla frivilliga: `ID_SMTP_PASSWORD`, `ID_ANTHROPIC_KEY` (mätaren och webbsökningen,
  TK18 och C40), `ID_STRIPE_KEY` (Stripes testnycklar, två rader, TOKEN-02) och `ID_OWNERS`
  (ägarnas adresser, TOKEN-05). Utan en nyckel är den delen avstängd och säger det.
- Som i testmiljön: `ID_METER_MODEL`, `ID_METER_MODEL_HARD`, `ID_METER_HARD_FACTOR`,
  `ID_METER_GEO`, `ID_SEARCH_MODEL`, `ID_SEARCH_MAX_USES` och `ID_SEARCH_TIMEOUT`.

Varje tjänst behöver sin egen databas. CAD och ID migrerar vid start
(`CAD_MIGRATE=auto` och `ID_API_MIGRATE=auto`). Keycloak sköter sin egen migrering.
Catalog har `CATALOG_MIGRATE=init`. En tom databas får sin första version i en
transaktion. En befintlig databas måste redan ha rätt version vid start.
Se [kopiering och uppgradering av Catalog](#kopiering-och-uppgradering-av-catalog).

**Hubben, Låtsas-Pi:n och TKL**

Hubben och TKL sparar i SQLite. Hos Centrera ligger filerna i `/tmp/data`, som speglas till en
hink och läses tillbaka när containern startar (`deploy/centrera/spegla.py`): varje minut när
något har ändrats, och en sista gång när Centrera stoppar containern. Går hinken inte att läsa
vid start, startar tjänsten inte, så att en tom tjänst aldrig skriver över den senaste kopian.
Bara en container åt gången skriver kopian: ett lås i samma hink (`hubben.lease`) säger vilken.
Startar en ny container medan den gamla går, som vid en rullande uppdatering, väntar den nya
tills den gamla har sparat sin sista kopia och släppt låset, och svarar inte under tiden. Låter
plattformen den gamla gå tills den nya svarar, står uppdateringen still, så den gamla ska
stoppas först (Recreate). En container som stoppas utan förvarning släpper inte låset; den nya
tar det när det inte har förnyats på tre gånger `CENTRERA_DATA_SECONDS`, och i värsta fall
förloras det som ändrats sedan förra kopian. Första starten med låset, efter en version utan,
ska också ske med den gamla stoppad. Den sista kopian provas igen i upp till
`CENTRERA_DATA_STOP_SECONDS` sekunder (20 om inget annat sägs), och bara en sparad sista kopia
släpper låset. Går den inte att spara säger låset att överlämnandet misslyckades: den gamla
slutar med en annan kod än 0, och den nya startar med den senaste sparade kopian och skriver i
loggen att den gamlas sista ändringar saknas. Provet: `tests/test_spegla_omstart.py`.

- `CENTRERA_DATA_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY` och `_SECRET_KEY`: hinken för
  kopiorna, en egen, aldrig Catalogs eller CAD:s. Utan hink försvinner datan vid omstart, och
  loggen säger det.
- `CENTRERA_DATA_NAME`: kopians namn, `hubben` och `tkl` om inget annat sägs. Låtsas-Pi:n är en
  tjänst till ur grenen `centrera-hub` med `CENTRERA_DATA_NAME=latsas-pi` och
  `TRAINMEET_HUB_NAME=Låtsas-Pi`.
- Hubben: `TRAINMEET_HUB_NAME`, `TRAINMEET_PUBLIC_URL`, `TRAINMEET_ID_ISSUER`,
  `TRAINMEET_ID_SECRET`, `TRAINMEET_ID_API`, `HUB_CAD`, och Apples pushnyckel
  `TRAINMEET_APNS_KEY_ID`, `_TEAM_ID`, `_TOPIC` och `_KEY` (F20), som i testmiljön.
- TKL: `TKL_HUBBAR`, `TKL_ID_ISSUER`, `TKL_PUBLIC_URL`, `TKL_KONTO` och `TKL_CAD`.

## Mejlen

Centrera har ingen egen mejltjänst, och Supabase Auth har inget SMTP-relä för andra. ID skickar
därför sina mejl, koderna från Keycloak och ID:s egna, genom den mejlväg som redan är godkänd:
Scaleways Transactional Email från trainmeet.se, över SMTP. Samma inställningar som i
testmiljön (`deploy/testmiljo/compose.yaml`): värden `smtp.tem.scaleway.com`, porten 465 med
TLS, användaren projektets id och lösenordet nyckeln (`TEM_SECRET_KEY` i GitHub). Det är kvar
hos Scaleway tills en annan mejlväg har beslutats.

Om Centrera stänger port 465 ut svarar Transactional Email också på 2465 med TLS, och på 587
och 2587 (`ID_SMTP_SSL=false` och `ID_SMTP_STARTTLS=true`), enligt Scaleways sida om SMTP.
*Prova vägarna* nedan säger vilka portar som nås. Nås ingen, är mejlen en driftsblockerare: då
går det inte att logga in med en kod till e-posten hos Centrera.

**Byte av mejltjänst.** ID binds inte till Scaleway: en annan mejltjänst med SMTP tas i bruk med
bara inställningarna (`ID_SMTP_HOST`, `_PORT`, `_SSL`, `_STARTTLS`, `_USER` och `_FROM`) och
lösenordet i valvet, och en omstart. Keycloak har kvar den mejlserver den fick första gången i
databasen, också efter en flytt av databasen, men tillägget lägger in den som står i `ID_SMTP_*`
varje gång Keycloak startar (`MailServer` i `id/email-code`); lösenordet stannar i valvet. Kontrollen
*ID:s bild* byter till en mejlserver med STARTTLS på en annan port och en ny inloggning, stänger den
gamla och loggar in med en kod och en inbjudan genom den nya. Avsändaren `konto@trainmeet.se`
kräver att den nya tjänsten får skicka för trainmeet.se (SPF och DKIM i DNS), vilket hör till
bytet och inte till koden.

## Prova vägarna

PostgreSQL hos Centrera nås inte utifrån, bara från containrarna. Med variabeln
`CENTRERA_PROVA=on` provar varje tjänst sina vägar ut när den startar och skriver i loggen vad
som nås (`deploy/centrera/prova.py`): databaserna med en SELECT och om sessionen håller, hinken
med en signerad HEAD, mejlserverns inloggning utan att skicka något, och de andra tjänsternas
adresser. Bara variablernas namn och vad som hände skrivs, aldrig ett värde eller en adress.
Raderna börjar med `Prova vägarna:` och slutar med `allt nås` eller `något nås inte`. Tjänsten
startar som vanligt efteråt. Ta bort variabeln när vägarna är provade.

Provet är verktyget för listan nedan; det är inte gjort hos Centrera förrän loggen där säger
`allt nås`.

## Flytten av datan

Catalogs, CAD:s och ID:s data flyttas med `deploy/flytta.py`: databasen med pg_dump och
pg_restore, och Catalogs och CAD:s filer ur en mapp eller en hink till en hink, med samma nycklar.
ID har två databaser, Keycloaks och ID:s API:s, och inga filer. Var datan finns läses ur miljön
(`FLYTT_FRAN_*` och `FLYTT_TILL_*`, se filens början) och skrivs aldrig ut.

    uv run python -m deploy.flytta kopiera catalog      (eller cad, keycloak, idapi)
    uv run python -m deploy.flytta jamfor catalog

- Källan fryses först: tjänsten stoppas, för ID också Keycloak, som skriver sessionerna hela
  tiden. `kopiera` stoppar om källan ändras under kopian.
- Målet ska vara tomt; inget skrivs över. Filerna kopieras och tas aldrig bort i källan.
- `jamfor` jämför varje tabell rad för rad, sekvenserna, migrationen och varje fil byte för byte.
- Tillbaka går samma väg åt andra hållet, till en ny tom databas vid källan; den gamla döps om
  och sparas. Det som skrevs efter flytten följer med.

Kontrollen *Centreras villkor* flyttar provets Catalog dit och tillbaka med Catalogs bild, en
databas som ägs av en roll utan superanvändare och en egen hink. CAD flyttas dit och lämnar ut
samma foto ur målets hink. ID flyttas med Keycloak stoppad, startar med samma signeringsnycklar
ur den flyttade databasen, och inloggningen med en kod till e-posten går igenom in i Catalog. Verktyget behöver nå både
källans och målets databas; Centreras PostgreSQL nås bara inifrån containrarna, så hur
återläsningen görs hos Centrera är inte bestämt (se listan nedan).

## Kopiering och uppgradering av Catalog

Driftansvarig kör kopieringen i en separat driftprocess som når PostgreSQL direkt.
Använd samma källversion som ska startas, med gruppen `catalog` installerad och
`pg_dump` och `pg_restore` för serverns huvudversion. Kör från repots rot.
Webbcontainern behöver varken kopieringsnyckeln eller åtkomst till provservern.

- `CATALOG_DATABASE_URL` pekar på Catalogs databas med en egen anslutning per session.
- `CATALOG_VERIFY_DATABASE_URL` pekar på en avskild PostgreSQL för återläsning.
  Användaren där behöver kunna skapa och ta bort sina egna provdatabaser.
  Jobbet skapar ett nytt slumpat databasnamn och tar bort den databasen efter provet.
- `CATALOG_ARCHIVE_DIR` är en absolut sökväg till en privat, beständig katalog som
  stöder hårda länkar och synkronisering till disk. Håll arkivet utanför källkoden.
  Ge driftprocessen en skyddad temporär katalog för klartextfiler och minne för
  den komprimerade databasen och den krypterade kopian.
- `CATALOG_ARCHIVE_KEY` är en separat hemlighet med 32 slumpbyte i standard-base64.
  Förvara även återställningsnyckeln åtskild från arkivet. Behåll nyckeln till
  varje kopia som ska kunna läsas tillbaka.

**Varje natt** kör driftens schemaläggare `python -m deploy.catalog_backup natt`.
Jobbet läser en ögonblicksbild av Catalogs schema `public`, krypterar den med
AES-256-GCM och läser tillbaka filen i en tom provdatabas. Det jämför tabeller,
radantal, kontrollsummor, sekvenser och migreringshistorik. Bilderna i hinken
och plattformens egna scheman behöver egna säkerhetskopior.

**Inför en uppgradering** stoppar driftansvarig skrivande klienter och kör
`python -m deploy.catalog_backup migrera`. Jobbet låser migreringen och hindrar
skrivningar under kopieringen. Det kräver en ny verifierad kopia från samma körning
och sparar den före första ändringen. Hela serien av SQL-filer går i en transaktion.
Vid fel finns den verifierade kopian kvar och uppgraderingen rullas tillbaka.
Rätta felet och kör om jobbet. Starta den nya tjänsten efter lyckat jobb och
kontrollera `/healthz` och `/api/version`.

**Larm och uppföljning.** Larma driftansvarig på felkod och på uteblivet besked
om verifierad nattkopia under det senaste dygnet. Kontrollera filen i den beständiga
katalogen. Ett avbrutet jobb kan lämna en temporär katalog eller provdatabas som
driftansvarig behöver granska. Behåll tidigare kopior tills en bevarandetid är
beslutad. Ett plattformsbesked om att en kopia finns räcker inte för CAT-39.

Kör `uv run pytest catalog/tests/test_backup.py` med `CATALOG_TEST_DATABASE_URL`
till en fristående provserver. Provet omfattar både nattjobb och uppgradering.
Driftprocess, schema, larm, lagring och återläsning hos Centrera återstår att
verifiera före flytten i #340. Testmiljöns befintliga nattjobb är separat.

## Inte verifierat hos Centrera

Kontrollen *Centreras villkor* provar tjänsterna på Centreras villkor, men mot en egen
PostgreSQL och en egen S3-lagring på GitHubs maskin. Det här är driftsberoenden tills de har
provats hos Centrera:

- **PostgreSQL direkt från containern.** Centreras PostgreSQL nås inte utifrån, bara från
  containrarna. Att tjänsterna når den, med direktanslutningen och sessionens lås, är inte
  provat.
- **Lagringen med tjänsternas egna nycklar** i `se-sto-4`, och att de signerade adresserna fungerar
  i webbläsaren. Enligt Centreras hjälp (4 december) når containrarna lagringen internt över http
  (`http://s3.<tenant>.svc.cluster.local:9000`), och utgående trafik är stängd som standard.
  Catalog och CAD ger webbläsaren signerade adresser till hinkens egen adress, så de behöver den
  publika https-adressen: antingen öppnar Centrera vägen dit från containrarna, eller så signerar
  tjänsterna med den publika adressen och hämtar internt, vilket är en kodändring. Flytten
  (`deploy/flytta.py`) tar den interna adressen, eftersom bara den själv läser och skriver.
- **Mejlen ut.** Att Centrera släpper ut SMTP till Transactional Email på någon av portarna, och
  att koderna kommer fram.
- **Den återlästa datan.** Att Hubbens, Låtsas-Pi:ns och TKL:s kopior läses tillbaka ur
  Centreras hink när Centrera startar om en container, och att Centrera stoppar med SIGTERM och
  väntar tills den sista kopian är skriven.
- **En instans per tjänst.** Keycloaks cache och spegeln förutsätter att Centrera kör en
  container åt gången för ID, Hubben, Låtsas-Pi:n och TKL, och att den får minne nog för
  Keycloak (900 MB i testmiljön).
- **Fronten.** Tjänsterna litar på `X-Forwarded-*` från den som anropar dem, eftersom de bara ska
  nås genom Centreras front. Att ingen annan väg in finns är inte provat.
- **Flytten in.** En väg för `pg_restore` in i tjänstens databas hos Centrera, och samma
  huvudversion av PostgreSQL som testmiljöns (17) eller nyare. Centreras hjälp (4 december) säger
  att `psql`, `pg_dump` och `supabase db push` inte fungerar utifrån; de vägar in den nämner är
  Studios SQL-redigerare, CSV-import och REST-API:t. Portalens Återställ skriver över hela
  tenantens databas och är ingen väg för en tjänst. Versionen står inte i portalen eller hjälpen.
- **Bilderna från testmiljön.** Catalogs och CAD:s hinkar hos Scaleway hade 0 objekt den
  2 december, men bilderna kan ligga på serverns disk (`catalog-pictures` och `cad-photos` i
  `/srv/trainmeet`, när hinken inte används). Inget flyttas förrän flytten av data är beslutad.
