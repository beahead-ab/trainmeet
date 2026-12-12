#!/usr/bin/env bash
# Gör exportproven ur den påhittade planen med planeringsprogrammets egen modellkod (se README.md
# en mapp upp). Testerna kör inte det här; filerna checkas in.
#
# Kräver .NET SDK 10 (Ubuntus paket dotnet-sdk-10.0 räcker), curl, unzip och python3. Planner
# 1.7.1 och 1.10.0 kör på .NET 11, som sätts ihop här ur NuGets körtidspaket, och programmen
# kompileras med SDK 10:s kompilator mot .NET 11:s referenspaket.
#
#   integrationer/tests/fixtures/planner/exportera/exportera.sh [utmapp]
set -euo pipefail

hit=$(cd "$(dirname "$0")" && pwd)
planner=$(dirname "$hit")
ut=$(mkdir -p "${1:-$planner}" && cd "${1:-$planner}" && pwd)
arb=$(mktemp -d)
trap 'rm -rf "$arb"' EXIT

sdk=$(dirname "$(readlink -f "$(command -v dotnet)")")
csc=$(ls "$sdk"/sdk/*/Roslyn/bincore/csc.dll | sort -V | tail -1)
ref10=$(ls -d "$sdk"/packs/Microsoft.NETCore.App.Ref/10.*/ref/net10.0 | sort -V | tail -1)
asp10=$(ls -d "$sdk"/packs/Microsoft.AspNetCore.App.Ref/10.*/ref/net10.0 | sort -V | tail -1)

# Ett NuGet-paket, uppackat; skriver ut mappen.
paket() {
    local id=${1,,} version=$2
    local mapp="$arb/paket/$id.$version"
    if [ ! -d "$mapp" ]; then
        mkdir -p "$arb/paket"
        curl -fsSL "https://api.nuget.org/v3-flatcontainer/$id/$version/$id.$version.nupkg" \
            -o "$mapp.nupkg"
        unzip -q "$mapp.nupkg" -d "$mapp"
    fi
    echo "$mapp"
}

# Kompilerar ett program mot referensmapparna och appens egna dll:er.
kompilera() {
    local kalla=$1 app=$2
    shift 2
    local refs=()
    for mapp in "$@" "$app"; do
        for dll in "$mapp"/*.dll; do refs+=("-r:$dll"); done
    done
    dotnet "$csc" -nologo -nowarn:CS1701,CS1702 -langversion:latest -target:exe -noconfig \
        -nostdlib "${refs[@]}" -out:"$app/Spara.dll" "$kalla" >/dev/null
}

# --- Planner 1.4.7: .NET 10, modellen 3.12.0 --------------------------------------------------
gammal="$arb/1.4.7"
mkdir -p "$gammal"
cp "$(paket Tellurian.Trains.Schedules.Model 3.12.0)"/lib/net10.0/*.dll "$gammal"
cp "$(paket Tellurian.Utilities 1.3.3)"/lib/net10.0/*.dll "$gammal"
cp "$(paket Tellurian.Localization 1.5.0)"/lib/net10.0/*.dll "$gammal"
cp "$(paket Markdig 0.44.0)"/lib/net9.0/*.dll "$gammal"
kompilera "$hit/planner-1.4.7.cs" "$gammal" "$ref10" "$asp10"
cat > "$gammal/Spara.runtimeconfig.json" <<'JSON'
{"runtimeOptions":{"tfm":"net10.0","frameworks":[{"name":"Microsoft.NETCore.App","version":"10.0.0"},{"name":"Microsoft.AspNetCore.App","version":"10.0.0"}]}}
JSON

# --- .NET 11 ur NuGets körtidspaket -----------------------------------------------------------
korning="$(paket Microsoft.NETCore.App.Runtime.linux-x64 11.0.0)/runtimes/linux-x64"
ref11="$(paket Microsoft.NETCore.App.Ref 11.0.0)/ref/net11.0"
dotnet11="$arb/dotnet11"
mkdir -p "$dotnet11/shared/Microsoft.NETCore.App/11.0.0" "$dotnet11/host/fxr/11.0.0"
cp "$sdk/dotnet" "$dotnet11/"
cp "$korning"/lib/net11.0/* "$korning"/native/* "$dotnet11/shared/Microsoft.NETCore.App/11.0.0/"
cp "$korning/native/libhostfxr.so" "$dotnet11/host/fxr/11.0.0/"
cat > "$arb/net11.runtimeconfig.json" <<'JSON'
{"runtimeOptions":{"tfm":"net11.0","framework":{"name":"Microsoft.NETCore.App","version":"11.0.0"}}}
JSON
gemensamt=(
    "$(paket Tellurian.Utilities 3.0.0)/lib/net11.0"
    "$(paket Tellurian.Localization 1.5.0)/lib/net10.0"
    "$(paket Markdig 1.6.0)/lib/net10.0"
    "$(paket Microsoft.AspNetCore.Components 11.0.0)/lib/net11.0"
    "$(paket Microsoft.Extensions.DependencyInjection.Abstractions 10.0.0)/lib/net10.0"
    "$(paket Microsoft.Extensions.Options 10.0.0)/lib/net10.0"
    "$(paket Microsoft.Extensions.Primitives 10.0.0)/lib/net10.0"
)

# --- Planner 1.7.1: .NET 11, modellen 4.4.1 ---------------------------------------------------
mellan="$arb/1.7.1"
mkdir -p "$mellan"
for mapp in "${gemensamt[@]}" \
    "$(paket Tellurian.Trains.Schedules.Model 4.4.1)/lib/net11.0" \
    "$(paket Tellurian.Trains.Schedules.Model.Layouts 4.4.1)/lib/net11.0" \
    "$(paket Tellurian.Trains.Schedules.Model.Geometry 4.4.1)/lib/net11.0"; do
    cp "$mapp"/*.dll "$mellan"
done
kompilera "$hit/planner-1.7.1.cs" "$mellan" "$ref11"
cp "$arb/net11.runtimeconfig.json" "$mellan/Spara.runtimeconfig.json"

# --- Planner 1.10.0: .NET 11, Tellurian.Trains.Models 1.1.5 -----------------------------------
aktuell="$arb/1.10.0"
mkdir -p "$aktuell"
for mapp in "${gemensamt[@]}" \
    "$(paket Tellurian.Trains.Models.Timetables 1.1.5)/lib/net11.0" \
    "$(paket Tellurian.Trains.Models.Layouts 1.1.5)/lib/net11.0"; do
    cp "$mapp"/*.dll "$aktuell"
done
kompilera "$hit/planner-1.10.0.cs" "$aktuell" "$ref11"
cp "$arb/net11.runtimeconfig.json" "$aktuell/Spara.runtimeconfig.json"
# Samma modell, och kryssrutan Uppställningsspår? innan programmet sparar.
parkera="$arb/1.10.0-parkering"
mkdir -p "$parkera"
cp "$aktuell"/*.dll "$parkera"
rm "$parkera/Spara.dll"
kompilera "$hit/planner-1.10.0-parkering.cs" "$parkera" "$ref11"
cp "$arb/net11.runtimeconfig.json" "$parkera/Spara.runtimeconfig.json"

# --- Källan, och varje version sparar den ------------------------------------------------------
python3 "$planner/kalla.py" > "$arb/kalla.json"
dotnet "$gammal/Spara.dll" "$arb/kalla.json" "$ut/planner-1.4.7.json"
for version in 1.7.1 1.10.0; do
    DOTNET_ROOT="$dotnet11" "$dotnet11/dotnet" "$arb/$version/Spara.dll" \
        "$ut/planner-1.4.7.json" "$ut/planner-$version.json"
done

# --- Parkeringsspåret: 1.10.0 öppnar sin egen fil, markerar Sörviks spår 3 och sparar -----------
# Spåret har redan tågens uppehåll (301, 201, 202 och 901). Ett eget exemplar, inte en av
# versionerna ovan: planner-*.json är bara det programmen sparar oförändrat.
DOTNET_ROOT="$dotnet11" "$dotnet11/dotnet" "$parkera/Spara.dll" \
    "$ut/planner-1.10.0.json" "$ut/parkering-1.10.0.json" Svk 3

# --- Värnamo, som 1.10.0 sparar den ------------------------------------------------------------
# Den anonymiserade filen (../varnamo.json.gz) fick tomma listor utan $id när deltagarna och
# fordonsbidragen togs bort, och dem läser modellen inte. De får nästa lediga $id, som
# programmet självt skriver en tom lista.
python3 - "$planner/../varnamo.json.gz" "$arb/varnamo.json" <<'PY'
import gzip, json, sys

plan = json.load(gzip.open(sys.argv[1]))
ids: list[int] = []
stack = [plan]
while stack:
    item = stack.pop()
    if isinstance(item, dict):
        if "$id" in item:
            ids.append(int(item["$id"]))
        stack.extend(item.values())
    elif isinstance(item, list):
        stack.extend(item)
nasta = max(ids) + 1
for nyckel in ("Participants", "VehicleContributions"):
    if isinstance(plan.get(nyckel), dict) and "$id" not in plan[nyckel]:
        plan[nyckel] = {"$id": str(nasta), **plan[nyckel]}
        nasta += 1
json.dump(plan, open(sys.argv[2], "w", encoding="utf-8"), ensure_ascii=False)
PY
DOTNET_ROOT="$dotnet11" "$dotnet11/dotnet" "$aktuell/Spara.dll" "$arb/varnamo.json" \
    "$arb/varnamo-1.10.0.json"
gzip -9n < "$arb/varnamo-1.10.0.json" > "$ut/varnamo-1.10.0.json.gz"
