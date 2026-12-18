"""Kontrollera publik drift mot en granskad revision utan åtkomst till klustret."""

import json
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPException, HTTPSConnection

APPS = ("hub", "catalog", "cad", "id", "pi", "tkl")
TAG = "/t/prov?kontroll=1&del=2"
LIMIT = 16_384


def get(host: str, path: str) -> tuple[int, str, bytes]:
    client = HTTPSConnection(host, timeout=6)
    try:
        client.request("GET", path, headers={"Cache-Control": "no-cache"})
        response = client.getresponse()
        data = response.read(LIMIT + 1)
        if len(data) > LIMIT:
            raise ValueError("För stort svar")
        return response.status, response.getheader("Location") or "", data
    finally:
        client.close()


def field(data: bytes, key: str) -> object:
    obj = json.loads(data)
    return obj.get(key) if isinstance(obj, dict) else None


def check(service: str, sha: str) -> str:
    """Visa bara kända namn, feltyper och validerade revisioner från nätet."""
    try:
        if service == "taggar":
            code, target, _ = get("trainmeet.app", TAG)
            if code != 302 or target != "https://catalog.trainmeet.se" + TAG:
                return "fel omdirigering"
            return "OK"
        host = service + ".trainmeet.se"
        status, _, data = get(host, "/healthz")
        healthy = field(data, "status") == "ok" if service == "tkl" else data.strip() == b"ok"
        if status != 200 or not healthy:
            return "fel hälsosvar"
        status, _, data = get(host, "/api/version")
        rev = field(data, "commit")
        if status != 200 or not isinstance(rev, str) or not re.fullmatch("[a-f0-9]{40}", rev):
            return "ogiltigt versionssvar"
        return "OK" if rev == sha else "visar " + rev[:12]
    except (OSError, HTTPException, ValueError):
        return "kunde inte läsa svaret"


def verify(sha: str, attempts: int = 1) -> bool:
    if not re.fullmatch("[a-f0-9]{40}", sha):
        raise ValueError("Ange en fullständig Git-revision")
    services = (*APPS, "taggar")
    print("### Publik kontroll av " + sha, flush=True)
    with ThreadPoolExecutor(max_workers=len(services)) as pool:
        for index in range(attempts):
            if index:
                time.sleep(20)
            results = list(pool.map(lambda name: check(name, sha), services))
            errors = [
                f"{name} {value}"
                for name, value in zip(services, results, strict=True)
                if value != "OK"
            ]
            if not errors:
                print("Alla sex appar visar rätt revision och svarar OK. Taggen går till Catalog.")
                return True
            print(f"- Försök {index + 1} av {attempts} • " + ", ".join(errors), flush=True)
    return False


if __name__ == "__main__":
    sys.exit(0 if verify(sys.argv[1], 12 if "--vanta" in sys.argv[2:] else 1) else 1)
