"""The remote interlocking on one Pi (FR46). Off unless a remote area is named."""

from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from contracts.pi_remote import PiRemote, choice_from_text, load, main, save


def test_an_area_turns_it_on_and_empty_is_off() -> None:
    assert choice_from_text("vast").area == "vast"
    assert choice_from_text("  ").area is None
    assert choice_from_text("").area is None


def test_the_file_roundtrips_and_a_missing_file_is_off(tmp_path: Path) -> None:
    path = tmp_path / "etc" / "trainmeet" / "fjarr"
    save(path, choice_from_text("vast"))
    assert load(path).area == "vast"
    assert path.stat().st_mode & 0o777 == 0o644
    save(path, PiRemote())
    assert load(path).area is None
    assert load(tmp_path / "saknas").area is None


def test_a_bad_area_is_refused_and_the_file_stays(tmp_path: Path) -> None:
    path = tmp_path / "fjarr"
    save(path, choice_from_text("vast"))
    for text in ("nej id", "vast,ost", "åäö", "."):
        with pytest.raises(ValueError):
            choice_from_text(text)
    with pytest.raises(ValidationError):
        PiRemote(area="nej id")
    assert load(path).area == "vast"


def test_check_refuses_without_writing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--check", "vast"]) == 0
    assert main(["--check", ""]) == 0
    assert main(["--check", "nej id"]) == 1
    assert "bindestreck" in capsys.readouterr().err
    target = tmp_path / "fjarr"
    assert main(["--file", str(target), "nej id"]) == 1
    assert not target.exists()
    assert not (tmp_path / "fjarr.tmp").exists()

    assert main(["--file", str(target), "vast"]) == 0
    assert load(target).area == "vast"
    assert main(["--file", str(target), "--av"]) == 0
    assert load(target).area is None

    assert main(["--check-file", str(tmp_path / "saknas")]) == 0
    target.write_text('{"area":"nej id"}\n', encoding="utf-8")
    assert main(["--check-file", str(target)]) == 1
    assert "bindestreck" in capsys.readouterr().err
    target.write_text("inte json\n", encoding="utf-8")
    assert main(["--check-file", str(target)]) == 1
    assert main(["--hjälp"]) == 2
