# Planeringsprogrammets filer, gamla och nya

Proven för importen av Tellurian Planners plan (Planering › Data › Lägg till underlag), i två
slag som hålls isär:

- **Källan** är `kalla.py`: en påhittad plan, Provbanan Norrby–Sörvik, skriven för hand. Den är
  ingen export och läses aldrig av importen. Allt i den är påhittat, också deltagarna, ägaren och
  fordonsbidragen, som importen inte får läsa.
- **Exportproven** är skrivna av planeringsprogrammets egen kod, inte för hand:
  - `planner-1.4.7.json`: Planner 1.4.7 läser källan och sparar den (schema 0, det gamla formatet).
  - `planner-1.7.1.json`: Planner 1.7.1 öppnar den gamla exporten och sparar (schemaversion 5).
  - `planner-1.10.0.json`: Planner 1.10.0 öppnar den gamla exporten och sparar (schemaversion 7).
  - `varnamo-1.10.0.json.gz`: Värnamo Moduldagar (`../varnamo.json.gz`, organisatörens fil,
    anonymiserad) öppnad och sparad av Planner 1.10.0.
- **Parkeringsspåret** är ett eget exemplar, `parkering-1.10.0.json`: Planner 1.10.0 öppnar
  `planner-1.10.0.json`, markerar Sörviks spår 3 som parkeringsspår (kryssrutan Uppställningsspår?
  på fliken Driftplatser) och sparar. Spåret har redan uppehåll för tågen 301, 201, 202 och 901.
  Det enda som skiljer filerna åt är raden i tidtabellens `stationTrackPlanning`. Det heter inte
  `planner-*.json`, så det räknas inte till versionerna ovan.

`ursprung.json` säger för varje fil vilken programversion, modell och källkod som skrev den och
vad den läste, med filens sha256 (för den packade Värnamofilen innehållets). Testerna kontrollerar
att filerna och källan inte har ändrats sedan dess.

## Så gjordes de

`exportera/exportera.sh` gör om alla fem från grunden och ger samma bytes. Varje program i
`exportera/` gör det programmet gör när man öppnar en fil och väljer Spara till disk, med den
version av modellen som programmet byggdes med, hämtad från NuGet:

| Planner | Modell (NuGet) | Källkod | Öppna | Spara |
|---|---|---|---|---|
| 1.4.7 | Tellurian.Trains.Schedules.Model 3.12.0 | Tellurian.Trains.Models `f26b2d6` (Release 1.4.7, då ett förråd med programmet) | `JsonSerializer.Deserialize` med `PlanJson.CreateOptions()` | samma, indraget |
| 1.7.1 | Tellurian.Trains.Schedules.Model 4.4.1 | Tellurian.Trains.Models `e184069` (Release NuGet 4.4.1 and 1.7.1) | `PlanFile.Read` | `PlanFile.Write`, indraget |
| 1.10.0 | Tellurian.Trains.Models.Timetables 1.1.5 | Tellurian.Trains.Planning `249b3f3` (v1.10.0, `ModelsVersion` 1.1.5) | `PlanFile.ReadAsync` (`ImportFromJsonAsync`) | `PlanFile.Write`, indraget (`ScheduleExportService.ToJson`) |

1.4.7 kördes på .NET 10, 1.7.1 och 1.10.0 på .NET 11 (körtiden 11.0.0 ur NuGet).

## Hindret: webbgränssnittet kördes inte

Ingen har klickat Spara till disk i programmet. Planner är en Blazor WebAssembly-app för .NET 11.
I den miljö proven gjordes i (5 december 2026) gick den varken att bygga eller att öppna:
.NET 11:s SDK och wasm-verktygen hämtas från Microsofts nedladdningsserver
(builds.dotnet.microsoft.com), och appen ligger på Azure Static Web Apps (azurestaticapps.net,
enligt programmets arbetsflöde för utläggning). Miljöns nätspärr nekade båda, och samma kväll
igen (proxyn svarade 403 på båda). Spärren kringgicks inte, och ingen annans fil användes. Bara
1.10.0 ligger ute, så de äldre versionerna hade ändå fått göras ur källkoden. I stället kördes
biblioteksanropen som programmets Öppna och Spara till disk gör, ur samma modell som programmet
byggdes med, på en riktig .NET-körtid. Det som webbläsarappen gör med planen mellan öppna och
spara ingår alltså inte. En export ur appen själv (öppna `planner-1.4.7.json`, Spara till disk)
kan läggas här som `planner-<version>-appen.json`; `test_planner_versions.py` läser varje
`planner-*.json` och kräver samma resultat.

## Det som proven visade

- Från 1.5.0 skrivs planen som ett träd med ett omslag, och 1.8.0 flyttade programmets egna data
  (inställningar, bolag, sträckor, kartans lägen och driftplatsernas telefon och instruktioner)
  från banan till tidtabellen. Dagens import krävde `Timetable.Layout` och nekade båda.
- En tågdel skrivs bara en gång från 1.5.0: av sitt omlopp, eller av den första förarturen som har
  den. Förarturen pekar på alla sina delar med id (`partIds`).
- Programmet håller ett tåg på det dygn det börjar: ett tåg som börjar efter midnatt sparas utan
  dag (00:50), och bara det som går över midnatt får nästa dygn (`1.00:08:00`).
- Anteckningar sparas per språk (`Texts`), i båda formaten.
- Spelveckans första dag är .NET:s veckodag, där söndag är 0.
- Värnamos anonymiserade fil hade tomma listor utan `$id` där deltagarna och fordonsbidragen togs
  bort, och dem läser programmet inte. `exportera.sh` ger dem nästa lediga `$id`, som programmet
  självt skriver en tom lista, innan 1.10.0 öppnar filen.
- Ett parkeringsspår (från Planner 1.10.0, modellen 1.1.5) står i tidtabellens
  `stationTrackPlanning` med driftplatsens och spårets id och `isParking`. Spåret självt och
  tågens uppehåll på det ändras inte. Importen läser inte markeringen: spåret och tågens
  spårreferenser blir som utan den, och Drift har ingen egen regel för uppställningsspår (att
  ordningen inte bedöms och att vagnar växlas undan).
