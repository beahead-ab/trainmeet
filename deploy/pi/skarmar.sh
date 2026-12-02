#!/bin/sh
# Pi:ns två HDMI-utgångar (S4, SKARM-10, SKARM-14). Hämtas av install.sh.
#
# På som förval. --inga-skarmar stänger av och skriver /etc/trainmeet/inga-skarmar, så en
# uppdatering inte slår på dem igen. --skarmar slår på igen.
# labwc och Chromium i kioskläge, en webbläsare per utgång, som gamla Server.
# Omstarten efteråt är ett eget steg: att kedja den kunde få avstängningen att hänga.
#
# TRAINMEET_PREFIX, när den är satt, skriver filerna där i stället för på systemet.
# Installationen sätter den inte.

SCREENS_USER=trainmeet-skarm
SCREENS_HOME=/var/lib/trainmeet-skarm
DEFAULT_OUTPUT_1=HDMI-A-1
DEFAULT_OUTPUT_2=HDMI-A-2

screens_root() {
  printf '%s' "${TRAINMEET_PREFIX:-}"
}

screens_flag_file() {
  printf '%s/etc/trainmeet/skarmar' "$(screens_root)"
}

screens_off_file() {
  printf '%s/etc/trainmeet/inga-skarmar' "$(screens_root)"
}

screens_read() {
  # $1 file, $2 key, $3 when the line is missing
  found=$(sed -n "s/^$2=//p" "$1" | head -n 1 | tr -d '\r')
  if [ -n "$found" ]; then
    printf '%s' "$found"
  else
    printf '%s' "$3"
  fi
}

screens_name_ok() {
  case "$1" in
    *[!A-Za-z0-9-]*) return 1 ;;
    "") return 1 ;;
  esac
  return 0
}

screens_packages() {
  if [ -n "$(screens_root)" ]; then
    printf '%s\n' "labwc chromium" >> "$(screens_root)/packages"
    return
  fi
  missing=""
  for package in labwc chromium; do
    dpkg-query -W -f '${Status}' "$package" 2>/dev/null | grep -q 'install ok installed' \
      || missing="$missing $package"
  done
  if [ -n "$missing" ]; then
    echo "Installerar skärmarnas paket:$missing"
    apt-get -o DPkg::Lock::Timeout=120 update
    # shellcheck disable=SC2086
    apt-get -o DPkg::Lock::Timeout=120 install -y $missing
  fi
}

screens_user() {
  if [ -n "$(screens_root)" ]; then
    printf '%s\n' "user $SCREENS_USER" >> "$(screens_root)/packages"
    return
  fi
  if id "$SCREENS_USER" >/dev/null 2>&1; then
    return
  fi
  groups=""
  for group in video render input; do
    if getent group "$group" >/dev/null 2>&1; then
      groups="${groups:+$groups,}$group"
    fi
  done
  if [ -n "$groups" ]; then
    useradd --system --create-home --home-dir "$SCREENS_HOME" --shell /bin/sh \
      --groups "$groups" "$SCREENS_USER"
  else
    useradd --system --create-home --home-dir "$SCREENS_HOME" --shell /bin/sh "$SCREENS_USER"
  fi
}

screens_autostart() {
  cat > "$1" <<'EOF'
#!/bin/sh
# En webbläsare i kioskläge per HDMI-utgång (SKARM-10, SKARM-14).
/usr/local/bin/trainmeet-skarm 1 &
/usr/local/bin/trainmeet-skarm 2 &
EOF
  chmod 0755 "$1"
}

screens_rules() {
  one=$2
  two=$3
  cat > "$1" <<EOF
<?xml version="1.0"?>
<labwc_config>
  <windowRules>
    <windowRule identifier="trainmeet-skarm-1">
      <action name="MoveToOutput" output="$one" />
      <action name="Fullscreen" />
    </windowRule>
    <windowRule title="Pi:ns skärm 1">
      <action name="MoveToOutput" output="$one" />
      <action name="Fullscreen" />
    </windowRule>
    <windowRule identifier="trainmeet-skarm-2">
      <action name="MoveToOutput" output="$two" />
      <action name="Fullscreen" />
    </windowRule>
    <windowRule title="Pi:ns skärm 2">
      <action name="MoveToOutput" output="$two" />
      <action name="Fullscreen" />
    </windowRule>
  </windowRules>
</labwc_config>
EOF
}

screens_profile() {
  cat > "$1" <<'EOF'
# TrainMeet-skärmarna (SKARM-10). tty1 är kiosken. SSH får skalet.
if [ -z "${WAYLAND_DISPLAY:-}" ] && [ "$(tty 2>/dev/null)" = "/dev/tty1" ]; then
  exec labwc
fi
EOF
}

screens_getty() {
  if [ -x /usr/sbin/agetty ]; then
    agetty=/usr/sbin/agetty
  elif [ -x /sbin/agetty ]; then
    agetty=/sbin/agetty
  else
    agetty=/usr/sbin/agetty
  fi
  cat > "$1" <<EOF
# Pi:ns skärmar loggar in själva på tty1 (SKARM-10). Omstarten görs som ett eget steg.
[Service]
ExecStart=
ExecStart=-$agetty --autologin $SCREENS_USER --noclear %I \$TERM
EOF
}

setup_screens() {
  pi_dir=$1
  root=$(screens_root)
  flag=$(screens_flag_file)
  mkdir -p "$(dirname "$flag")" "$root/usr/local/bin" \
    "$root/etc/systemd/system/getty@tty1.service.d"
  if [ ! -f "$flag" ]; then
    printf 'UTGANG_1=%s\nUTGANG_2=%s\n' "$DEFAULT_OUTPUT_1" "$DEFAULT_OUTPUT_2" > "$flag"
  fi
  one=$(screens_read "$flag" UTGANG_1 "$DEFAULT_OUTPUT_1")
  two=$(screens_read "$flag" UTGANG_2 "$DEFAULT_OUTPUT_2")
  if ! screens_name_ok "$one" || ! screens_name_ok "$two"; then
    echo "Namnet på en utgång i $flag får bara vara bokstäver, siffror och bindestreck." >&2
    exit 1
  fi
  rm -f "$(screens_off_file)"
  screens_packages
  screens_user
  cp "$pi_dir/trainmeet-skarm" "$root/usr/local/bin/trainmeet-skarm"
  chmod 0755 "$root/usr/local/bin/trainmeet-skarm"
  home="$root$SCREENS_HOME"
  config="$home/.config/labwc"
  mkdir -p "$config" "$home/skarm-1" "$home/skarm-2"
  screens_autostart "$config/autostart"
  screens_rules "$config/rc.xml" "$one" "$two"
  screens_profile "$home/.profile"
  screens_getty "$root/etc/systemd/system/getty@tty1.service.d/trainmeet-skarm.conf"
  if [ -z "$root" ]; then
    chown -R "$SCREENS_USER:$SCREENS_USER" "$SCREENS_HOME"
    systemctl daemon-reload
  fi
}

remove_screens() {
  root=$(screens_root)
  mkdir -p "$root/etc/trainmeet"
  printf '%s\n' "av" > "$(screens_off_file)"
  rm -f "$(screens_flag_file)" \
    "$root/etc/systemd/system/getty@tty1.service.d/trainmeet-skarm.conf" \
    "$root$SCREENS_HOME/.config/labwc/autostart"
  if [ -f "$root$SCREENS_HOME/.profile" ]; then
    printf '%s\n' "# Skärmarna är av." > "$root$SCREENS_HOME/.profile"
  fi
  if [ -z "$root" ]; then
    systemctl daemon-reload || true
  fi
}
