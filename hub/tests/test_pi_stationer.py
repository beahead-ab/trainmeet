"""The Pi installation's choice of stations (STV-40): the flag writes the file, and the
file is the model. An update without the flag leaves the choice."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from contracts.pi_stations import LoconetSharing, load

PI = Path(__file__).resolve().parents[2] / "deploy" / "pi"
ROOT = Path(__file__).resolve().parents[2]


def _choose(root: Path, text: str) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        "TRAINMEET_PREFIX": str(root),
        "TRAINMEET_PYTHON": sys.executable,
        "PYTHONPATH": str(ROOT),
        "PATH": "/usr/bin:/bin",
    }
    return subprocess.run(
        ["sh", "-c", '. "$1" && choose_stations "$2"', "sh", str(PI / "stationer.sh"), text],
        check=False,
        env=env,
        capture_output=True,
        text=True,
    )


def test_the_install_script_remembers_the_choice_and_does_not_guess() -> None:
    script = (PI / "install.sh").read_text(encoding="utf-8")
    for name in ("install.sh", "stationer.sh", "stallverk.sh", "trainmeet-stallverk"):
        subprocess.run(["sh", "-n", str(PI / name)], check=True)
    assert "--stationer=*)" in script and "--inga-stationer" in script
    assert "stationer.sh" in script and "stallverk.sh" in script
    assert script.index("Skriv minst en station") < script.index("apt-get")
    assert script.index("--check") < script.index('ln -sfn "$TARGET"')
    assert script.index("tkl.hemma --check") < script.index('ln -sfn "$TARGET"')
    assert script.index('"$ANSWERS" = false') < script.index("choose_stations")
    assert script.index('"$INGA_STATIONER" = true') < script.index('choose_stations "$STATIONER"')
    assert script.index("choose_stations") < script.index("setup_stallverk")
    assert script.index("setup_screens") < script.index("setup_stallverk")


def test_the_choice_is_the_model(tmp_path: Path) -> None:
    root = tmp_path / "root"
    done = _choose(root, "alfa, beta")
    assert done.returncode == 0, done.stderr
    choice = load(root / "etc/trainmeet/stationer")
    assert choice.stations == ["alfa", "beta"]
    assert choice.loconet is LoconetSharing.SHARED

    again = _choose(root, "gamma")
    assert again.returncode == 0, again.stderr
    assert load(root / "etc/trainmeet/stationer").stations == ["gamma"]


def test_a_bad_list_changes_nothing_and_none_is_empty(tmp_path: Path) -> None:
    root = tmp_path / "root"
    assert _choose(root, "alfa").returncode == 0
    refused = _choose(root, "alfa,alfa")
    assert refused.returncode != 0 and "en gång" in refused.stderr
    assert load(root / "etc/trainmeet/stationer").stations == ["alfa"]
    broken = _choose(root, "alfa;reboot")
    assert broken.returncode != 0 and "bindestreck" in broken.stderr
    assert not (root / "etc/trainmeet/stationer.tmp").exists()
    assert load(root / "etc/trainmeet/stationer").stations == ["alfa"]

    assert _choose(root, "").returncode == 0
    assert load(root / "etc/trainmeet/stationer").stations == []
