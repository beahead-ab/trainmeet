#!/bin/sh
# Pi:ns stationer (STV-40). Hämtas av install.sh.
#
# --stationer=id,id skriver vilka stationer Pi:n ska köra, med ett gemensamt LocoNet.
# --inga-stationer skriver en tom lista. Valet ligger kvar vid en uppdatering, i
# /etc/trainmeet/stationer. Installationen sätter inte TRAINMEET_PREFIX.
#
# TRAINMEET_PREFIX, när den är satt, skriver filen där i stället för på systemet.
# TRAINMEET_PYTHON är python som har contracts. Installationen sätter den till venvens.

stations_root() {
  printf '%s' "${TRAINMEET_PREFIX:-}"
}

stations_file() {
  printf '%s/etc/trainmeet/stationer' "$(stations_root)"
}

choose_stations() {
  # $1: stationernas id, åtskilda med komma. Tomt: inga stationer.
  list=$1
  file=$(stations_file)
  mkdir -p "$(dirname "$file")"
  py=${TRAINMEET_PYTHON:-python3}
  "$py" -m contracts.pi_stations --file "$file" "$list"
}
