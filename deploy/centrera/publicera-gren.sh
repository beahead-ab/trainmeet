#!/usr/bin/env bash
# Bara huvudbygget får uppdatera en publiceringsgren. En omkörning från en
# äldre version kan annars lägga gammal kod ovanpå en senare leverans.
set -euo pipefail
test "$GITHUB_REF" = refs/heads/main
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
gren="centrera-$TJANST"
ref="refs/heads/$gren"
mapp=$(mktemp -d "$RUNNER_TEMP/centrera.XXXXXXXX")
python3 deploy/centrera/paketera.py "$TJANST" "$mapp/kontext"

# Försök igen vid avbrott i läsningen. Använd aldrig ett ofullständigt svar.
las_fran_github() {
    local paus svar
    for paus in 0 5 15; do
        if [ "$paus" != 0 ]; then sleep "$paus"; fi
        if svar=$(git "$@"); then
            printf '%s\n' "$svar"
            return 0
        fi
    done
    return 1
}

# Börja med ett eget index för exakt samma filer som i byggprovet.
# Den tidigare grenen behöver aldrig checkas ut.
GIT_INDEX_FILE="$mapp/index" GIT_WORK_TREE="$mapp/kontext" git add -A -- .
trad=$(GIT_INDEX_FILE="$mapp/index" git write-tree)
git cat-file -e "$trad:railpack.json"
git cat-file -e "$trad:CENTRERA.md"
svar=$(las_fran_github ls-remote --refs origin refs/heads/main "$ref")
huvud=$(awk '$2 == "refs/heads/main" {print $1}' <<<"$svar")
[[ "$huvud" =~ ^[0-9a-f]{40}$ ]]
if [ "$huvud" != "$GITHUB_SHA" ]; then
    echo "main har gått vidare. Lämnar $gren orörd."
    exit 0
fi
tidigare=$(awk -v ref="$ref" '$2 == ref {print $1}' <<<"$svar")
underlag=("$trad")
if [ -n "$tidigare" ]; then
    las_fran_github fetch --no-tags --depth=1 origin "$ref" >/dev/null
    if [ "$(git rev-parse 'FETCH_HEAD^{tree}')" = "$trad" ]; then
        echo "$gren är redan som main."
        exit 0
    fi
    test "$(git rev-parse FETCH_HEAD)" = "$tidigare"
    underlag+=(-p "$tidigare")
fi
ny=$(git -c user.name='github-actions[bot]' \
    -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
    commit-tree "${underlag[@]}" -m "Publicera $TJANST för Centrera från $GITHUB_SHA")
if ! git push origin "$ny:$ref"; then
    # Ett annat jobb kan ha hunnit skriva samma filer. Jämför hela trädet
    # innan vi godtar resultatet. Skriv aldrig över ett avvikande innehåll.
    las_fran_github fetch --no-tags --depth=1 origin "$ref" >/dev/null
    test "$(git rev-parse 'FETCH_HEAD^{tree}')" = "$trad"
    echo "Verifierade samma innehåll på $gren efter avbruten publicering."
fi
