#!/bin/sh
# Build the Keycloak provider against the exact runtime shipped in the image.
# Docker and Railpack both run this from id/email-code with Java 21.
set -eu
case "${1:-}" in
    prepare|package) ;;
    *) echo "Usage: sh build.sh prepare|package" >&2; exit 2 ;;
esac

version=1.11.4
file=junit-platform-console-standalone-$version.jar
artifact=org/junit/platform/junit-platform-console-standalone/$version/$file
digest=b016ef6b1c3454d6d7c2c88ce081dabf289699686af6622d6e4e2e1b54b4a2fc
cache=${JUNIT_CACHE:-/root/.cache/trainmeet-id}
mkdir -p "$cache"
junit=$cache/$file
scratch=$(mktemp -d "$cache/.build.XXXXXXXX")
trap 'rm -rf "$scratch"' EXIT

verify() {
    # Never trust a shared cache, or a checksum served with the download.
    actual=$(sha256sum < "$1")
    if [ "${actual%% *}" != "$digest" ]; then
        echo "TrainMeet ID: fel SHA-256 för $file. Bygget stoppas." >&2
        exit 1
    fi
}

fetch_runner() {
    for delay in 10 30 0; do
        retry=no
        for repo in https://repo.maven.apache.org/maven2 https://maven-central.storage-download.googleapis.com/maven2; do
            code=$(curl -sS --proto '=https' --connect-timeout 10 --max-time 45 \
                -w '%{http_code}' -o "$scratch/download" "$repo/$artifact")
            case "$code" in
                200)
                    verify "$scratch/download"
                    mv "$scratch/download" "$junit"
                    return 0 ;;
                # One host can miss an existing release. Only wait if a host
                # reported a transient error. A bad digest is always fatal.
                404) echo "TrainMeet ID: HTTP $code för $file från $repo." >&2 ;;
                429|503)
                    echo "TrainMeet ID: HTTP $code för $file från $repo." >&2
                    retry=yes ;;
                *) echo "TrainMeet ID: HTTP $code för $file. Bygget stoppas." >&2; exit 1 ;;
            esac
        done
        if [ "$retry" = no ]; then break; fi
        if [ "$delay" != 0 ]; then sleep "$delay"; fi
    done
    echo "TrainMeet ID: JUnit kunde inte hämtas från någon av källorna. Bygget stoppas." >&2
    exit 1
}

# A cached build layer does not guarantee that its cache mount still exists.
if [ ! -f "$junit" ]; then fetch_runner; fi
verify "$junit"
if [ "$1" = prepare ]; then exit 0; fi

libraries=${KEYCLOAK_HOME:-/opt/keycloak}/lib/lib
test -d "$libraries/main"
test -d "$libraries/boot"
classpath=$libraries/main/*:$libraries/boot/*
mkdir "$scratch/classes" "$scratch/tests"
find src/main/java -name '*.java' -print > "$scratch/main.sources"
find src/test/java -name '*.java' -print > "$scratch/test.sources"
javac --release 21 -encoding UTF-8 -proc:none -cp "$classpath" \
    -d "$scratch/classes" @"$scratch/main.sources"
cp -R src/main/resources/. "$scratch/classes/"
javac --release 21 -encoding UTF-8 -proc:none -cp "$scratch/classes:$junit:$classpath" \
    -d "$scratch/tests" @"$scratch/test.sources"
java -Djava.util.logging.manager=org.jboss.logmanager.LogManager \
    -cp "$scratch/tests:$scratch/classes:$junit:$classpath" \
    org.junit.platform.console.ConsoleLauncher execute --scan-class-path="$scratch/tests" \
    --fail-if-no-tests --disable-ansi-colors --details=summary
mkdir -p target
jar --create --file target/trainmeet-email-code.jar --date=2026-01-01T00:00:00Z \
    -C "$scratch/classes" .
