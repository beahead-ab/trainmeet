#!/bin/sh
# C9, C38. Check the first response only. A working old Catalog must not
# make a stale redirect look successful. Both UID and query must survive.
set -eu
tags="${1:?Taggarnas adress saknas}"
catalog="${2:?Catalogs adress saknas}"
for path in /t/prov '/t/A01bc?prov=1'; do
  reply=$(curl -q --proto '=https' --max-redirs 0 --max-time 10 -fsS -o /dev/null \
    -w '%{http_code} %{redirect_url}' "https://$tags$path")
  [ "$reply" = "302 https://$catalog$path" ] || exit 1
done
