#!/bin/sh
# Pi:ns ställverk (STV-40, TKL54). Hämtas av install.sh.
#
# En lokal TKL per station i /etc/trainmeet/stationer, och en kioskruta per station
# när skärmarna är på. Ingen fil eller en tom lista ändrar inte skärmarna.
# Fjärrställverket (FR46) startas bara när /etc/trainmeet/fjarr namnger ett fjärrområde.
# Utan den filen ändras ingenting.
#
# TRAINMEET_PREFIX, när den är satt, skriver filerna där i stället för på systemet.
# TRAINMEET_PYTHON är python som har tkl.hemma. Installationen sätter den till venvens.

stallverk_root() {
  printf '%s' "${TRAINMEET_PREFIX:-}"
}

setup_stallverk() {
  # $1: mappen deploy/pi i paketet som just lades in.
  pi_dir=$1
  root=$(stallverk_root)
  mkdir -p "$root/usr/local/bin" "$root/etc/systemd/system" "$root/etc/trainmeet"
  cp "$pi_dir/trainmeet-stallverk" "$root/usr/local/bin/trainmeet-stallverk"
  chmod 0755 "$root/usr/local/bin/trainmeet-stallverk"
  cp "$pi_dir/trainmeet-fjarr" "$root/usr/local/bin/trainmeet-fjarr"
  chmod 0755 "$root/usr/local/bin/trainmeet-fjarr"
  cp "$pi_dir/trainmeet-stallverk.service" "$root/etc/systemd/system/trainmeet-stallverk.service"
  chmod 0644 "$root/etc/systemd/system/trainmeet-stallverk.service"
  if [ -n "$root" ]; then
    py=${TRAINMEET_PYTHON:-python3}
  else
    py=${TRAINMEET_PYTHON:-/opt/trainmeet/current/venv/bin/python}
  fi
  if [ -n "$root" ]; then
    "$py" -m tkl.hemma --layout "$root"
  else
    "$py" -m tkl.hemma --layout /
  fi
  if [ -z "$root" ]; then
    if getent group dialout >/dev/null 2>&1 && id trainmeet >/dev/null 2>&1; then
      usermod -a -G dialout trainmeet || true
    fi
    if [ -d /var/lib/trainmeet-skarm ]; then
      chown -R trainmeet-skarm:trainmeet-skarm /var/lib/trainmeet-skarm || true
    fi
    systemctl daemon-reload
    systemctl enable --quiet trainmeet-stallverk.service
    systemctl restart trainmeet-stallverk.service
  fi
}
