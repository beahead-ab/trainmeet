"""The stations one Pi runs, on one shared LocoNet (STV-40, TKL54)."""

from __future__ import annotations

from pathlib import Path

import pytest
from pydantic import ValidationError

from contracts.pi_stations import (
    MAX_STATIONS,
    LoconetSharing,
    PiStations,
    choice_from_text,
    load,
    main,
    parse_ids,
    save,
)


def test_two_stations_share_one_loconet() -> None:
    choice = choice_from_text("gardsjo, charlottendal")
    assert choice.stations == ["gardsjo", "charlottendal"]
    assert choice.loconet is LoconetSharing.SHARED


def test_the_order_is_kept_and_the_file_roundtrips(tmp_path: Path) -> None:
    path = tmp_path / "etc" / "trainmeet" / "stationer"
    save(path, choice_from_text("charlottendal,gardsjo,trakovista"))
    assert load(path).stations == ["charlottendal", "gardsjo", "trakovista"]
    assert "shared" in path.read_text(encoding="utf-8")
    assert path.stat().st_mode & 0o777 == 0o644


def test_a_missing_file_is_no_stations(tmp_path: Path) -> None:
    choice = load(tmp_path / "stationer")
    assert choice.stations == [] and choice.loconet is LoconetSharing.SHARED


def test_an_empty_list_is_a_choice(tmp_path: Path) -> None:
    path = tmp_path / "stationer"
    save(path, choice_from_text(""))
    assert load(path) == PiStations()


def test_a_bad_id_a_gap_and_a_repeat_are_refused(tmp_path: Path) -> None:
    path = tmp_path / "stationer"
    save(path, choice_from_text("gardsjo"))
    for text in ("gardsjo;reboot", "gardsjo,,charlottendal", "gardsjo,gardsjo", " gårdsjö"):
        with pytest.raises(ValueError):
            choice_from_text(text)
    assert load(path).stations == ["gardsjo"]


def test_the_model_refuses_a_repeat_and_another_loconet() -> None:
    with pytest.raises(ValidationError, match="en gång"):
        PiStations(stations=["gardsjo", "gardsjo"])
    with pytest.raises(ValidationError):
        PiStations.model_validate({"stations": ["gardsjo"], "loconet": "own"})


def test_check_refuses_without_writing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--check", "gardsjo,charlottendal"]) == 0
    assert main(["--check", "gardsjo,gardsjo"]) == 1
    assert "en gång" in capsys.readouterr().err
    assert main(["--file", str(tmp_path / "saknas"), "nej id"]) == 1
    assert not (tmp_path / "saknas").exists()


def test_more_than_the_guard_is_refused() -> None:
    text = ",".join(f"s{i}" for i in range(MAX_STATIONS + 1))
    with pytest.raises(ValueError, match="64"):
        parse_ids(text)
    assert len(parse_ids(",".join(f"s{i}" for i in range(MAX_STATIONS)))) == MAX_STATIONS
