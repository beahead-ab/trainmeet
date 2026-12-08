#!/bin/sh
# Pi:ns fjärrställverk (FR46, TKL80). Hämtas av install.sh.
#
# --fjarr=id skriver fjärrområdet. --inget-fjarr skriver av. Valet ligger kvar vid en
# uppdatering, i /etc/trainmeet/fjarr. Saknas filen är fjärrställverket av.
# Installationen sätter inte TRAINMEET_PREFIX.
#
# TRAINMEET_PREFIX, när den är satt, skriver filen där i stället för på systemet.
# TRAINMEET_PYTHON är python som har contracts. Installationen sätter den till venvens.

remote_root() {
  printf '%s' "${TRAINMEET_PREFIX:-}"
}

remote_file() {
  printf '%s/etc/trainmeet/fjarr' "$(remote_root)"
}

choose_remote() {
  # $1: fjärrområdets id. Tomt: av.
  area=$1
  file=$(remote_file)
  mkdir -p "$(dirname "$file")"
  py=${TRAINMEET_PYTHON:-python3}
  if [ -z "$area" ]; then
    "$py" -m contracts.pi_remote --file "$file" --av
  else
    "$py" -m contracts.pi_remote --file "$file" "$area"
  fi
}
