#!/bin/sh
# Shared by Railpack and Docker. Run in id/email-code, with only pom.xml
# and this script needed in the dependency layer. Never skip the tests.
set -eu
case "${1:-}" in
    prepare) goal=org.apache.maven.plugins:maven-dependency-plugin:3.11.0:go-offline ;;
    package) goal=package ;;
    *) echo "Usage: sh build.sh prepare|package" >&2; exit 2 ;;
esac

log=$(mktemp)
trap 'rm -f "$log"' EXIT
# Maven 3.9 (Resolver 1) and 3.10 (Resolver 2) use different option names.
# Limit parallelism and the transport's own retries before backing off here.
set -- -B -ntp -q -C -Dmaven.artifact.threads=2 \
    -Daether.connector.basic.threads=2 -Daether.connector.basic.downstreamThreads=2 \
    -Daether.connector.http.retryHandler.count=2 \
    -Daether.connector.http.retryHandler.serviceUnavailable=429,503 \
    -Daether.transport.http.retryHandler.count=2 \
    -Daether.transport.http.retryHandler.serviceUnavailable=429,503
for delay in 30 60 120 240 0; do
    if mvn "$@" "$goal" >"$log" 2>&1; then
        cat "$log"
        exit 0
    else
        status=$?
    fi
    cat "$log" >&2
    # Retry only HTTP throttling / unavailability. A nonexistent plugin, failed
    # tests and bad checksums must never be treated as a rate limit.
    if grep -Eiq 'checksum (validation )?failed|checksum mismatch|there are test failures' "$log"; then
        exit "$status"
    fi
    if grep -Eiq '(status( code)?|HTTP(/[^ ]+)?)[ :=]+429([^0-9]|$)|429 Too Many Requests' "$log"; then
        cause="HTTP 429, för många hämtningar"
    elif grep -Eiq '(status( code)?|HTTP(/[^ ]+)?)[ :=]+503([^0-9]|$)|503 Service Unavailable' "$log"; then
        cause="HTTP 503, tjänsten är otillgänglig"
    else
        exit "$status"
    fi
    if [ "$delay" = 0 ]; then
        echo "TrainMeet ID: $cause efter fem försök. Bygget stoppas vid $goal." >&2
        exit "$status"
    fi
    echo "TrainMeet ID: $cause. Nytt försök om $delay sekunder." >&2
    sleep "$delay"
    # Allow retry of a failed transfer without deleting verified releases.
    case " $* " in *" -U "*) ;; *) set -- "$@" -U ;; esac
done
exit 1
