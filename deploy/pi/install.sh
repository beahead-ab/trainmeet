#!/bin/sh
# TrainMeet Hub på en Raspberry Pi (steg 5, DRIFT-20, SYNK-23, SYNK-26).
#
# Hubben och Pi:ns nätverkstjänst blir tjänster i systemd, utan containrar. Kör på Raspberry Pi
# OS (Trixie eller senare, 64-bit):
#
#   curl -fsSLO https://github.com/beahead-ab/trainmeet/releases/download/pi-senaste/install.sh
#   sudo sh install.sh
#
# eller med ett Pi-paket bredvid:  sudo sh install.sh trainmeet-hub-pi.tar.gz
#
# Skärmarna (SKARM-10, SKARM-14) är på som förval: labwc och Chromium i kioskläge, en
# webbläsare per HDMI-utgång. --inga-skarmar stänger av, och det valet ligger kvar vid en
# uppdatering. --skarmar slår på igen. Omstarten efteråt görs som ett eget steg.
#
# Stationerna (STV-40): --stationer=id,id väljer vilka stationer Pi:n ska köra, med ett
# gemensamt LocoNet. --inga-stationer skriver en tom lista. Utan flagga rörs valet inte,
# och en uppdatering lämnar det som det är. En vald station startar en lokal TKL och en
# kioskruta. Ingen fil eller en tom lista startar ingen TKL.
#
# Fjärrställverket (FR46): --fjarr=id slår på det för det fjärrområdet. --inget-fjarr
# stänger av. Utan flagga rörs valet inte. Saknas filen är fjärrställverket av, och
# ingenting ändras jämfört med en Pi utan det.
#
# Samma skript uppdaterar (--update): det hämtar det senaste paketet, lägger det bredvid det
# gamla, startar om hubben och går tillbaka till det gamla om hubben inte svarar inom en minut.
# Träffarna och inställningarna ligger i /var/lib/trainmeet och rörs aldrig. Inga hemligheter
# skrivs ut.
set -eu

RELEASE=${TRAINMEET_RELEASE:-https://github.com/beahead-ab/trainmeet/releases/download/pi-senaste}
PACKAGE_NAME=trainmeet-hub-pi.tar.gz
ROOT=/opt/trainmeet
STATE=/var/lib/trainmeet
USB=/media/trainmeet-usb
STATUS="$STATE/update.json"
USER_NAME=trainmeet
KEEP=3

if [ "$(id -u)" -ne 0 ]; then
  echo "Kör installationen med sudo: sudo sh install.sh"
  exit 1
fi

status() {
  # Uppdateringens läge, som hubben visar under kugghjulet.
  printf '{"status":"%s","message":"%s","build":"%s","at":"%s"}\n' \
    "$1" "$2" "${3:-}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATUS.tmp"
  chown "$USER_NAME:$USER_NAME" "$STATUS.tmp" 2>/dev/null || true
  chmod 0640 "$STATUS.tmp"
  mv "$STATUS.tmp" "$STATUS"
}

UPDATE=false
SKARMAR=false
INGA_SKARMAR=false
STATIONER=""
STATIONER_GIVEN=false
INGA_STATIONER=false
FJARR=""
FJARR_GIVEN=false
INGET_FJARR=false
PACKAGE=""
for ARG in "$@"; do
  case "$ARG" in
    --update) UPDATE=true ;;
    --skarmar) SKARMAR=true ;;
    --inga-skarmar) INGA_SKARMAR=true ;;
    --stationer=*) STATIONER=${ARG#--stationer=}; STATIONER_GIVEN=true ;;
    --stationer)
      echo "Skriv stationerna efter likhetstecknet: --stationer=id,id" >&2
      exit 1
      ;;
    --inga-stationer) INGA_STATIONER=true ;;
    --fjarr=*) FJARR=${ARG#--fjarr=}; FJARR_GIVEN=true ;;
    --fjarr)
      echo "Skriv fjärrområdet efter likhetstecknet: --fjarr=id" >&2
      exit 1
      ;;
    --inget-fjarr) INGET_FJARR=true ;;
    *) PACKAGE=$ARG ;;
  esac
done

# Ett tomt --stationer= ska inte sudda ett val, och inte heller börja en installation.
# --inga-stationer tar bort valet, och vinner om båda flaggorna gavs.
if [ "$STATIONER_GIVEN" = true ] && [ "$INGA_STATIONER" = false ]; then
  blank=$(printf '%s' "$STATIONER" | tr -d '[:space:]')
  if [ -z "$blank" ]; then
    echo "Skriv minst en station: --stationer=id,id. --inga-stationer tar bort valet." >&2
    exit 1
  fi
fi
# Ett tomt --fjarr= ska inte stänga av, och inte heller börja en installation.
# --inget-fjarr stänger av, och vinner om båda flaggorna gavs.
if [ "$FJARR_GIVEN" = true ] && [ "$INGET_FJARR" = false ]; then
  blank=$(printf '%s' "$FJARR" | tr -d '[:space:]')
  if [ -z "$blank" ]; then
    echo "Skriv fjärrområdet: --fjarr=id. --inget-fjarr stänger av." >&2
    exit 1
  fi
fi

# --- Systemet: bara det som saknas, och aldrig ett annat nätverksprogram ----------------------

if [ "$UPDATE" = false ]; then
  echo "Installerar TrainMeet Hub …"
  export DEBIAN_FRONTEND=noninteractive
  WANTED="python3 python3-venv curl avahi-daemon avahi-utils mosquitto"
  NETWORK=false
  # Pi:ns nätverkstjänst bara på en riktig Pi med NetworkManager igång; nätverket byts aldrig.
  if [ -r /proc/device-tree/model ] && grep -q 'Raspberry Pi' /proc/device-tree/model \
    && systemctl is-active --quiet NetworkManager.service; then
    NETWORK=true
    WANTED="$WANTED python3-dbus"
  fi
  MISSING=""
  for P in $WANTED; do
    dpkg-query -W -f '${Status}' "$P" 2>/dev/null | grep -q 'install ok installed' || MISSING="$MISSING $P"
  done
  if [ -n "$MISSING" ]; then
    echo "Installerar systempaket:$MISSING"
    apt-get -o DPkg::Lock::Timeout=120 update
    # shellcheck disable=SC2086
    apt-get -o DPkg::Lock::Timeout=120 install -y $MISSING
  fi
  if ! id "$USER_NAME" >/dev/null 2>&1; then
    useradd --system --home-dir "$STATE" --create-home --shell /usr/sbin/nologin "$USER_NAME"
  fi
  install -d -m 0750 -o "$USER_NAME" -g "$USER_NAME" "$STATE"
  install -d -m 0755 "$ROOT" "$ROOT/releases" /etc/trainmeet
  install -d -m 0770 -o "$USER_NAME" -g "$USER_NAME" "$USB"
fi

# --- Paketet: hämtat och kontrollerat, eller det som gavs ------------------------------------

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
CURRENT_BUILD=$(cat "$ROOT/current/BUILD" 2>/dev/null || true)

if [ -z "$PACKAGE" ]; then
  [ "$UPDATE" = true ] && status checking "Söker efter en nyare version" "$CURRENT_BUILD"
  if ! LATEST=$(curl -fsSL "$RELEASE/BUILD" 2>/dev/null); then
    [ "$UPDATE" = true ] && status failed "Kunde inte nå GitHub. Har Pi:n internet?" "$CURRENT_BUILD"
    echo "Kunde inte nå $RELEASE. Har Pi:n internet?"
    exit 1
  fi
  if [ "$UPDATE" = true ] && [ "$LATEST" = "$CURRENT_BUILD" ]; then
    status current "Hubben har redan den senaste versionen" "$CURRENT_BUILD"
    exit 0
  fi
  [ "$UPDATE" = true ] && status downloading "Hämtar den nya versionen" "$CURRENT_BUILD"
  curl -fsSL -o "$WORK/$PACKAGE_NAME" "$RELEASE/$PACKAGE_NAME"
  curl -fsSL -o "$WORK/$PACKAGE_NAME.sha256" "$RELEASE/$PACKAGE_NAME.sha256"
  if ! (cd "$WORK" && sha256sum -c "$PACKAGE_NAME.sha256" >/dev/null); then
    [ "$UPDATE" = true ] && status failed "Paketet kom inte helt. Ingenting ändrades." "$CURRENT_BUILD"
    echo "Paketets kontrollsumma stämmer inte. Ingenting ändrades."
    exit 1
  fi
  PACKAGE="$WORK/$PACKAGE_NAME"
fi

tar -xzf "$PACKAGE" -C "$WORK"
BUILD=$(cat "$WORK/package/BUILD")
TARGET="$ROOT/releases/$BUILD"
[ "$UPDATE" = true ] && status installing "Installerar version $BUILD" "$CURRENT_BUILD"
rm -rf "$TARGET"
mv "$WORK/package" "$TARGET"
# The system's python3-dbus is needed by the network service, so the venv sees system packages.
python3 -m venv --system-site-packages "$TARGET/venv"
"$TARGET/venv/bin/pip" install --disable-pip-version-check --quiet --require-hashes \
  -r "$TARGET/requirements.txt"
"$TARGET/venv/bin/pip" install --disable-pip-version-check --quiet --no-deps "$TARGET"/wheel/*.whl
chmod 0755 "$TARGET/pi/install.sh"

# Stationernas id kontrolleras innan den körande versionen byts. Filen skrivs först när
# hubben svarar. --inga-stationer skriver tomt då, och hoppar över kontrollen.
if [ "$STATIONER_GIVEN" = true ] && [ "$INGA_STATIONER" = false ]; then
  "$TARGET/venv/bin/python" -m contracts.pi_stations --check "$STATIONER"
fi
# En fil som redan ligger kvar, och som inte byts i den här körningen, måste gå att
# läsa innan den körande versionen byts. En ogiltig fil startar inget ställverk.
if [ "$INGA_STATIONER" = false ] && [ "$STATIONER_GIVEN" = false ] \
  && [ -f /etc/trainmeet/stationer ]; then
  "$TARGET/venv/bin/python" -m tkl.hemma --check /etc/trainmeet/stationer
fi
# Fjärrområdet kontrolleras innan den körande versionen byts. Filen skrivs först när
# hubben svarar. --inget-fjarr skriver av då, och hoppar över kontrollen av ett nytt id.
if [ "$FJARR_GIVEN" = true ] && [ "$INGET_FJARR" = false ]; then
  "$TARGET/venv/bin/python" -m contracts.pi_remote --check "$FJARR"
fi
if [ "$INGET_FJARR" = false ] && [ "$FJARR_GIVEN" = false ] \
  && [ -f /etc/trainmeet/fjarr ]; then
  "$TARGET/venv/bin/python" -m contracts.pi_remote --check-file /etc/trainmeet/fjarr
fi

# --- Tjänsterna ---------------------------------------------------------------------------------

[ -f /etc/trainmeet/hub.env ] || install -m 0644 "$TARGET/pi/hub.env" /etc/trainmeet/hub.env
# Mosquitto för TMBoxarna (DRIFT-22): också på en Pi som installerades före boxarna.
if ! command -v mosquitto >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y -q mosquitto avahi-utils
fi
grep -q '^TRAINMEET_MQTT_HOST=' /etc/trainmeet/hub.env \
  || printf 'TRAINMEET_MQTT_HOST=127.0.0.1\n' >> /etc/trainmeet/hub.env
install -m 0644 "$TARGET/pi/mosquitto.conf" /etc/mosquitto/conf.d/trainmeet.conf
install -m 0644 "$TARGET/pi/trainmeet-hub.service" /etc/systemd/system/trainmeet-hub.service
install -m 0644 "$TARGET/pi/trainmeet-update.service" /etc/systemd/system/trainmeet-update.service
install -m 0644 "$TARGET/pi/50-trainmeet-update.rules" /etc/polkit-1/rules.d/50-trainmeet-update.rules 2>/dev/null || true
install -m 0644 "$TARGET/pi/90-trainmeet-usb.rules" /etc/udev/rules.d/90-trainmeet-usb.rules
if [ -r /proc/device-tree/model ] && grep -q 'Raspberry Pi' /proc/device-tree/model \
  && systemctl is-active --quiet NetworkManager.service; then
  install -m 0644 "$TARGET/pi/trainmeet-network.service" /etc/systemd/system/trainmeet-network.service
fi
udevadm control --reload-rules 2>/dev/null || true
systemctl daemon-reload

PREVIOUS=$(readlink "$ROOT/current" 2>/dev/null || true)
ln -sfn "$TARGET" "$ROOT/current.new"
mv -T "$ROOT/current.new" "$ROOT/current"
[ "$UPDATE" = true ] && status restarting "Startar om hubben" "$BUILD"
systemctl enable --quiet mosquitto.service
systemctl restart mosquitto.service
systemctl enable --quiet trainmeet-hub.service
systemctl restart trainmeet-hub.service
if [ -f /etc/systemd/system/trainmeet-network.service ]; then
  systemctl enable --quiet trainmeet-network.service
  systemctl restart trainmeet-network.service
fi

# --- Svarar den nya hubben? Annars tillbaka till den gamla ----------------------------------

ANSWERS=false
for _ in $(seq 1 60); do
  if curl -fsS --max-time 2 http://127.0.0.1/healthz >/dev/null 2>&1; then
    ANSWERS=true
    break
  fi
  sleep 1
done
if [ "$ANSWERS" = false ]; then
  if [ -n "$PREVIOUS" ] && [ -d "$PREVIOUS" ]; then
    ln -sfn "$PREVIOUS" "$ROOT/current.new"
    mv -T "$ROOT/current.new" "$ROOT/current"
    systemctl restart trainmeet-hub.service
    [ "$UPDATE" = true ] && status failed "Den nya versionen svarade inte. Hubben går tillbaka till den förra." "$CURRENT_BUILD"
  fi
  echo "Hubben svarade inte efter en minut. Se: journalctl -u trainmeet-hub"
  exit 1
fi

# Keep the last few versions, for going back by hand.
ls -1dt "$ROOT"/releases/* 2>/dev/null | tail -n +$((KEEP + 1)) | while read -r OLD; do
  [ "$OLD" = "$TARGET" ] || rm -rf "$OLD"
done
# Skärmarna är på som förval. Av, i /etc/trainmeet/inga-skarmar, ligger kvar vid en
# uppdatering. --inga-skarmar vinner om båda flaggorna gavs.
# shellcheck disable=SC1091
. "$ROOT/current/pi/skarmar.sh"
if [ "$INGA_SKARMAR" = true ]; then
  remove_screens
  echo "Skärmarna är av. De slutar vid nästa omstart."
elif [ "$SKARMAR" = true ] || [ ! -f /etc/trainmeet/inga-skarmar ]; then
  setup_screens "$ROOT/current/pi"
  echo "Skärmarna läggs på de två HDMI-utgångarna efter omstart: sudo reboot"
  echo "Gör omstarten som ett eget steg, inte i samma kommando som installationen."
fi
# Stationerna, efter att hubben svarar. Utan flagga lämnas /etc/trainmeet/stationer,
# också vid en uppdatering. --inga-stationer vinner om båda flaggorna gavs.
if [ "$INGA_STATIONER" = true ] || [ "$STATIONER_GIVEN" = true ]; then
  # shellcheck disable=SC1091
  . "$ROOT/current/pi/stationer.sh"
  TRAINMEET_PYTHON="$ROOT/current/venv/bin/python"
  export TRAINMEET_PYTHON
  if [ "$INGA_STATIONER" = true ]; then
    if [ "$STATIONER_GIVEN" = true ]; then
      echo "--inga-stationer gäller. Listan skrivs tom."
    fi
    choose_stations ""
    echo "Pi:n kör inga stationer. Valet står i /etc/trainmeet/stationer."
  else
    choose_stations "$STATIONER"
    echo "Pi:n kör de valda stationerna, med ett gemensamt LocoNet."
    echo "Valet står i /etc/trainmeet/stationer."
  fi
fi
# Fjärrställverket, efter stationerna. Utan flagga lämnas /etc/trainmeet/fjarr,
# också vid en uppdatering. --inget-fjarr vinner om båda flaggorna gavs.
# Saknas filen är fjärrställverket av.
if [ "$INGET_FJARR" = true ] || [ "$FJARR_GIVEN" = true ]; then
  # shellcheck disable=SC1091
  . "$ROOT/current/pi/fjarr.sh"
  TRAINMEET_PYTHON="$ROOT/current/venv/bin/python"
  export TRAINMEET_PYTHON
  if [ "$INGET_FJARR" = true ]; then
    if [ "$FJARR_GIVEN" = true ]; then
      echo "--inget-fjarr gäller. Fjärrställverket stängs av."
    fi
    choose_remote ""
    echo "Fjärrställverket är av. Valet står i /etc/trainmeet/fjarr."
  else
    choose_remote "$FJARR"
    echo "Fjärrställverket är på för fjärrområdet $FJARR."
    echo "Valet står i /etc/trainmeet/fjarr."
  fi
fi
# Ställverken läser filerna, också när den här körningen inte rörde dem. Ingen fil
# eller en tom lista startar ingen TKL och lämnar skärmarna som de är.
# Fjärrställverket startas bara när dess fil namnger ett fjärrområde.
# shellcheck disable=SC1091
. "$ROOT/current/pi/stallverk.sh"
TRAINMEET_PYTHON="$ROOT/current/venv/bin/python"
export TRAINMEET_PYTHON
setup_stallverk "$ROOT/current/pi"
[ "$UPDATE" = true ] && status done "Hubben kör version $BUILD" "$BUILD"
echo "TrainMeet Hub $BUILD är igång: http://$(hostname).local/"
