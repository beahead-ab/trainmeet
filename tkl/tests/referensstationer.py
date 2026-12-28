"""The original files are the test oracle. Give each test its own model (RS13)."""

from collections.abc import Iterator
from pathlib import Path

from contracts.station_model import StationModel

_FOLDER = Path(__file__).resolve().parents[1] / "referens"
STATIONS = sorted(path.name.removesuffix(".tkl.json") for path in _FOLDER.glob("*.tkl.json"))


def file_of(station: str) -> str:
    return (_FOLDER / f"{station}.tkl.json").read_text("utf-8")


def reference(station: str) -> StationModel:
    return StationModel.model_validate_json(file_of(station))


def reference_models() -> Iterator[StationModel]:
    return (reference(station) for station in STATIONS)
