#!/bin/sh
# Run before the first change to the shared installation, including Keycloak.
set -eu
ip="${1:?Serverns adress saknas}"
shift
[ "$#" -eq 6 ] || exit 1
for name in "$@"; do
  case "$name" in
    test.*.trainmeet.app|"") echo "::error::Ogiltig appadress: $name" >&2; exit 1 ;;
  esac
  addresses=$(getent ahostsv4 "$name" | awk '{print $1}' | sort -u)
  if [ "$addresses" != "$ip" ]; then
    echo "::error::$name pekar inte enbart på den gemensamma servern. Tidigare konfiguration ligger kvar." >&2
    exit 1
  fi
done
