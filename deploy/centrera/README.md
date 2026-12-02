# TrainMeet hos Centrera

Centrera är produktionsmiljön för nästa generation (ST26). Centrera bygger varje tjänst med
Railpack ur det här repot och kör den som en container: som uid 10001, med bara `/tmp` skrivbar
och flyktig, med PostgreSQL (Supabase) och S3-lagring bredvid, och med hemligheterna som
variabler. Den gamla testmiljön hos Scaleway (`deploy/testmiljo/`) rörs inte av det här.

Kontrollen *Centreras villkor* bygger tjänsterna här med Railpack och startar dem på samma villkor,
mot en egen PostgreSQL och en S3-lagring, vid varje PR.

## Tjänsterna

| Tjänst | Byggs ur | Railpacks konfiguration | Hälsokontroll |
| --- | --- | --- | --- |
| Taggarnas adress (trainmeet.app, #286) | `deploy/centrera/taggar` | `Caddyfile` och `Staticfile` där | `/healthz` |
| Catalog | repots rot | `deploy/centrera/catalog/railpack.json` | `/healthz` |
| CAD | repots rot | `deploy/centrera/cad/railpack.json` | `/healthz` |

Catalog och CAD behöver hela repot (kontrakten, `uv.lock` och webbapparna), så de byggs ur repots
rot med byggvariabeln `RAILPACK_CONFIG_FILE` satt till konfigurationens sökväg. Porten kommer från
`PORT`.

## Variablerna

Sätts i Centreras portal, aldrig i repot. Namnen står i `catalog/settings.py` och `cad/settings.py`.

**Catalog**

- `CATALOG_DATABASE_URL`: PostgreSQL. Direktanslutningen; Catalog använder sessionens
  inställningar och lås, som en pool i transaktionsläge inte släpper igenom.
- `CATALOG_PUBLIC_URL`, `CATALOG_ID_ISSUER`, `CATALOG_ID_SECRET` och `CATALOG_ID_API`: inloggningen
  med TrainMeet ID och ID:s API.
- `CATALOG_TAG_BASE`: taggarnas adress, `https://trainmeet.app/t/` när den pekar hit (C38).
- `CATALOG_PICTURES_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY` och `_SECRET_KEY`: hinken för
  bilderna. Supabase Storage svarar på `https://<värd>/storage/v1/s3`. Utan hink kan bilderna inte
  sparas här, eftersom bara `/tmp` går att skriva.
- `CATALOG_FLYTT_PEPPER`: för flytten från gamla TrainCatalog (CAT-204).
- Bara i en testmiljö: `CATALOG_TRIAL_LOGIN=on` och `CATALOG_SIMULATED_TAGS=on`.

**CAD**

- `CAD_DATABASE_URL`: PostgreSQL, direktanslutningen, som Catalogs.
- `CAD_PUBLIC_URL`, `CAD_ID_ISSUER`, `CAD_ID_SECRET` och `CAD_ID_API`.
- `CAD_PHOTOS_S3_ENDPOINT`, `_BUCKET`, `_REGION`, `_ACCESS_KEY` och `_SECRET_KEY`: CAD:s egen hink,
  aldrig Catalogs.

Databaserna migreras när tjänsten startar (`CATALOG_MIGRATE=auto` och `CAD_MIGRATE=auto` i
konfigurationen). Säkerhetskopiorna tas av databasens plattform.
