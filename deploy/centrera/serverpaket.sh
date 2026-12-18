#!/usr/bin/env bash
# Körs från repots rot. ID byggs av det föregående steget med Mavens cache.
set -euo pipefail
tag=${1:?Källrevision saknas}
dest=${2:?Utdatakatalog saknas}
[[ $tag =~ ^[0-9a-f]{40}$ && $(git rev-parse HEAD) == "$tag" ]] || exit 1
[[ $(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "trainmeet-id:$tag") == "$tag" ]] || exit 1
title=$(git log -1 --format=%s "$tag")
pr=
if [[ $title =~ ^(.*)\ \(\#([0-9]+)\)$ ]]; then
    title=${BASH_REMATCH[1]}
    pr=${BASH_REMATCH[2]}
fi
built=$(date -u +%Y-%m-%dT%H:%M:%SZ)
images=("trainmeet-id:$tag")
for service in hub catalog cad idapi tkl; do
    file="$service/Dockerfile"
    if [[ $service == idapi ]]; then file=id/api.Dockerfile; fi
    args=(--build-arg "TRAINMEET_COMMIT=$tag")
    if [[ $service != idapi && $service != tkl ]]; then
        args+=(--build-arg "TRAINMEET_PR=$pr" --build-arg "TRAINMEET_TITLE=$title" --build-arg "TRAINMEET_BUILT=$built")
    fi
    image="trainmeet-$service:$tag"
    docker build -f "$file" -t "$image" "${args[@]}" .
    docker image inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$image" | grep -Fx "TRAINMEET_COMMIT=$tag"
    images+=("$image")
done
mkdir -m 700 "$dest"
docker image save "${images[@]}" | gzip -1 > "$dest/avbilder.tar.gz"
cd "$dest"
gzip -t avbilder.tar.gz
sha256sum avbilder.tar.gz > SHA256SUMS
