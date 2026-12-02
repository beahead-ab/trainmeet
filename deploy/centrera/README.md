# TrainMeet hos Centrera

Centrera är produktionsmiljön för nästa generation (ST26). Centrera bygger varje tjänst med
Railpack ur det här repot och kör den som en container: som uid 10001, med bara `/tmp` skrivbar
och flyktig, med PostgreSQL (Supabase) och S3-lagring bredvid, och med hemligheterna som
variabler. Den gamla testmiljön hos Scaleway (`deploy/testmiljo/`) rörs inte av det här.

Kontrollen *Centreras villkor* bygger tjänsterna här med Railpack och startar dem på samma villkor,
mot en egen PostgreSQL och en S3-lagring, vid varje PR.

## Tjänsterna

| Tjänst | Gren | Katalog | Hälsokontroll |
| --- | --- | --- | --- |
| Taggarnas adress (trainmeet.app, #286) | `main` | `deploy/centrera/taggar` | `/healthz` |
| Catalog | `centrera-catalog` | roten | `/healthz` |
| CAD | `centrera-cad` | roten | `/healthz` |

Catalog och CAD behöver hela repot (kontrakten, `uv.lock` och webbapparna), och Centreras portal
har inget fält för Railpacks `--config-file`. Därför har de var sin publiceringsgren,
`centrera-<tjänst>`, som jobbet *Centreras publiceringsgrenar* gör om ur `main` när alla
kontrollerna är gröna där: repot som det är vid ändringen, med tjänstens konfiguration ur
`deploy/centrera/<tjänst>/railpack.json` som `railpack.json` i roten och ändringen som
`TRAINMEET_COMMIT` (`deploy/centrera/paketera.py`). Kontrollen *Centreras villkor* bygger samma
byggkontext ur varje PR, utan `--config-file`, så det som provas är det som Centrera bygger.

I Centreras portal, för varje tjänst:

- **Repo och gren:** `beahead-ab/trainmeet`, grenen i tabellen.
- **Katalog:** roten (tom, eller `/`).
- **Byggvariabler:** inga behövs för bygget.
- **Startkommando:** lämna tomt; det står i `railpack.json`. Vill portalen ha ett, är det
  `exec /app/.venv/bin/uvicorn <tjänst>.app:app --host 0.0.0.0 --port "${PORT:-8080}" --proxy-headers --no-access-log`,
  med `catalog` eller `cad` som tjänst.
- **Port:** den Centrera ger i `PORT`.

Grenarna ändras bara av jobbet; skriv aldrig i dem. Grenen ändrar inget hos Centrera förrän en
tjänst där pekar på den.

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
- `CATALOG_TAG_BASE`: taggarnas adress, `https://trainmeet.app/t/` när den pekar hit (C38).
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

Databaserna migreras när tjänsten startar (`CATALOG_MIGRATE=auto` och `CAD_MIGRATE=auto` i
konfigurationen). Säkerhetskopiorna tas av databasens plattform.

## Inte verifierat hos Centrera

Kontrollen *Centreras villkor* provar tjänsterna på Centreras villkor, men mot en egen
PostgreSQL och en egen S3-lagring på GitHubs maskin. Det här är driftsberoenden tills de har
provats hos Centrera:

- **PostgreSQL direkt från containern.** Centreras PostgreSQL nås inte utifrån, bara från
  containrarna. Att tjänsterna når den, med direktanslutningen och sessionens lås, är inte
  provat.
- **Lagringen med tjänsternas egna nycklar** i `se-sto-4`, och att de signerade adresserna fungerar
  i webbläsaren.
- **Bilderna från testmiljön.** Catalogs och CAD:s hinkar hos Scaleway hade 0 objekt den
  2 december, men bilderna kan ligga på serverns disk (`catalog-pictures` och `cad-photos` i
  `/srv/trainmeet`, när hinken inte används). Inget flyttas förrän flytten av data är beslutad.
