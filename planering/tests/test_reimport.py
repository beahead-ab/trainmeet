"""Re-reading a planning file after a draft has moved between Hubbs (ST21, SYNK-16)."""

from pathlib import Path

import pytest

from contracts.planning import Draft
from planering.store import Planning
from planering.tests.test_assembly import json_result, json_source, planned


def received(path: Path, **fields: object) -> tuple[Planning, Draft]:
    home = Planning(path / "home.sqlite3")
    when, original, files, proposals, stations = home.export(planned(home))
    incoming = Draft.model_validate({**original.model_dump(mode="json"), **fields})
    other = Planning(path / "other.sqlite3")
    other.adopt(when, incoming, files, proposals, stations, claim=lambda db: None)
    return other, other.draft(incoming.meet.id)


@pytest.mark.parametrize("reviewed", [False, True])
def test_unknown_draft_fields_stay_with_the_meet_on_reimport(
    tmp_path: Path, reviewed: bool
) -> None:
    extra = {"future": {"ids": ["a", "b"], "count": 0}, "flag": False, "empty": None}
    store, draft = received(tmp_path, **extra)
    meet, src = draft.meet.id, json_source("b")
    if reviewed:
        preview = store.preview(meet, src, b"new", json_result(src), revision=draft.revision)
        assert store.draft(meet) == draft
        store.apply(meet, src.id, preview.review)
    else:
        store.add_source(meet, src, b"new", json_result(src))
    saved = Planning(store.path).export(meet)[1]
    assert saved.revision == draft.revision + 1
    assert saved.model_extra == extra
