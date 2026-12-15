"""Run the test server's actual update logic with no server, container or login (#810)."""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

import pytest

FOLDER = Path(__file__).resolve().parents[1] / "deploy/testmiljo"
SCRIPT = (FOLDER / "up.sh").read_text()


def test_only_caddys_inputs_follow_the_public_configuration(tmp_path: Path) -> None:
    """An app tag or a secret should not make Caddy restart every time."""
    compose = (FOLDER / "compose.yaml").read_text().split("\n  caddy:\n")[1].split("\nvolumes:")[0]
    assert 'se.trainmeet.caddyfile: "${CADDYFILE_SHA256:-manual}"' in compose
    assert "docker compose restart caddy" not in SCRIPT and ".sums" not in SCRIPT
    assert "_TAG:" not in compose and ".env" not in compose
    for name in ("id", "catalog"):
        (tmp_path / f"{name}.env").write_text("EXAMPLE=1\n")
    (tmp_path / "cad.env").write_text("CAD_DB_PASSWORD=1\nCAD_BACKUP_KEY=2\nID_CAD_SECRET=3\n")
    conf = tmp_path / "Caddyfile"
    conf.write_bytes((FOLDER / "Caddyfile").read_bytes())
    prepare = SCRIPT.split("umask 022", 1)[0].replace("cd /srv/trainmeet", ":")

    def inputs(tag: str) -> str:
        subprocess.run(
            ["sh", "-ec", prepare, "prov", tag, "hub.invalid", "catalog.invalid", "id.invalid"],
            cwd=tmp_path,
            check=True,
        )
        lines = (tmp_path / ".env").read_text().splitlines()
        assert "HUB_TAG=" + tag in lines
        assert "CATALOG_TAG_BASE=https://trainmeet.app/t/" in lines
        checksum = hashlib.sha256(conf.read_bytes()).hexdigest()
        assert "CADDYFILE_SHA256=" + checksum in lines
        return checksum

    initial = inputs("ett")
    (tmp_path / "catalog.env").write_text("EXAMPLE=2\n")
    assert inputs("tva") == initial
    # The old Hub alias is gone after the move. A change to the actual redirect
    # must still update the checksum even with an unchanged app version.
    conf.write_bytes(
        conf.read_bytes().replace(
            b"redir https://trainmeet.se 302", b"redir https://www.trainmeet.se 302"
        )
    )
    assert inputs("tva") != initial


# Trace updates and local probes. No service is replaced until the previous one
# responds with the new commit. The ID login also needs its realm and the image label.
STUBS = r"""
set -eu
TAG=ny
MODE=$1
docker() {
  case "$*" in
    "compose ps -q caddy") if [ "$MODE" != first ]; then echo proxy; fi ;;
    "compose config --hash caddy")
      case "$MODE" in
        change) echo 'caddy different' ;;
        unsupported) return 1 ;;
        *) echo 'caddy same' ;;
      esac ;;
    "compose ps -q id") echo login ;;
    "inspect "*" proxy") echo same ;;
    "inspect "*" login") if [ "$MODE" = wrong_id ]; then echo old; else echo ny; fi ;;
    "compose up -d "*) echo "up $4" >> trace ;;
    "compose logs "*) echo logs >> trace ;;
    *) echo "Unexpected command: $*" >&2; exit 1 ;;
  esac
}
curl() {
  case "$*" in
    *9082/health/ready) echo ready >> trace ;;
    *8082/realms/trainmeet/.well-known/openid-configuration) echo realm >> trace ;;
    */api/version)
      port=${4##*:}
      echo "get ${port%%/*}" >> trace
      if [ "$MODE" = old ] && [ "${port%%/*}" = 8080 ]; then
        echo '{"commit":"old"}'
      elif [ "$MODE" = slow ] && [ ! -f started ]; then
        touch started
        return 1
      else
        echo '{"commit":"ny"}'
      fi ;;
    *) exit 1 ;;
  esac
}
sleep() { :; }
"""


def update(tmp_path: Path, mode: str, *, ok: bool = True) -> list[str]:
    script = SCRIPT[SCRIPT.index("wait_for_id()") : SCRIPT.index("# Every night")]
    result = subprocess.run(
        ["sh", "-c", STUBS + script, "prov", mode], cwd=tmp_path, capture_output=True, text=True
    )
    assert (result.returncode == 0) == ok, result.stderr
    return (tmp_path / "trace").read_text().splitlines()


def test_each_service_is_checked_before_the_next_update(tmp_path: Path) -> None:
    assert update(tmp_path, "slow") == [
        "up catalog",
        "get 8081",
        "get 8081",
        "up cad",
        "get 8086",
        "up id",
        "ready",
        "realm",
        "up id-api",
        "get 8083",
        "up hub",
        "get 8080",
        "up pi",
        "get 8084",
        "up tkl",
        "get 8085",
        "up --remove-orphans",
    ]
    assert SCRIPT.index("docker compose up -d --remove-orphans") < SCRIPT.index(
        "for service in hub:8080"
    )


@pytest.mark.parametrize("mode", ["first", "change", "unsupported"])
def test_a_first_install_or_changed_configuration_goes_up_together(
    tmp_path: Path, mode: str
) -> None:
    assert update(tmp_path, mode) == ["up --remove-orphans"]


@pytest.mark.parametrize(("mode", "untouched"), [("old", "pi"), ("wrong_id", "id-api")])
def test_failure_stops_before_touching_other_services(
    tmp_path: Path, mode: str, untouched: str
) -> None:
    trace = update(tmp_path, mode, ok=False)
    assert "up " + untouched not in trace and "up --remove-orphans" not in trace
    if mode == "old":
        assert trace[-1] == "logs" and trace.count("get 8080") == 60
    else:
        assert trace[-1] == "realm"
