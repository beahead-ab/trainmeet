"""Printouts come from a single draft or published version, not the live run (PLAN-07)."""

import io
import re
import zipfile
from concurrent.futures import ThreadPoolExecutor

from pdfminer.high_level import extract_text

from contracts.meet import Duty, DutyLeg
from planering.duty_pdf import duties_zip
from planering.tests.test_planning import package


def _papers(data: bytes) -> list[str]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert len(archive.namelist()) == len(set(archive.namelist()))
        assert all(re.fullmatch(r"tjanst-[A-Za-z0-9-]+\.pdf", n) for n in archive.namelist())
        return [extract_text(io.BytesIO(archive.read(n))) for n in archive.namelist()]


def test_two_legs_keep_the_printed_order_and_numbers() -> None:
    plan = package()
    printed = _papers(duties_zip(plan, "Version 7"))
    assert len(printed) == len(plan.duties)
    first = printed[0]
    assert "Tjänst 1" in first and "Nivå · Medel" in first
    assert "Provbanan" in first and "Version 7" in first
    assert first.index("Tåg 101") < first.index("Tåg 104")
    assert "06:00" in first and "07:34" in first
    assert "Mån" in first and first.count("Åsen") == 2


def test_vehicles_on_each_leg_stay_with_their_own_train() -> None:
    plan = package()
    legs = plan.duties[0].legs
    legs[0] = legs[0].model_copy(
        update={"locomotive": "Rc 1", "dcc_address": "0042", "consist": "Två B7"}
    )
    legs[1] = legs[1].model_copy(update={"locomotive": "Du 2", "dcc_address": "78"})
    first, *others = _papers(duties_zip(plan, "Version 2"))
    out, back = first.split("Tåg 104")
    assert "Tåg 101" in out and "Dragfordon Rc 1" in out
    assert "DCC-adress 0042" in out and "Vagnsätt Två B7" in out
    assert "Dragfordon Du 2" in back and "DCC-adress 78" in back
    assert "Vagnsätt" not in back and "0042" not in back and "Du 2" not in out
    assert all("DCC-adress" not in other for other in others)


def test_only_the_assigned_calls_with_a_pass_a_note_and_midnight() -> None:
    plan = package()
    train = next(t for t in plan.trains if t.id == "t101")
    train.calls[2] = train.calls[2].model_copy(
        update={"stops": False, "note": "<font>Å & Ö</font>"}
    )
    train.calls[3] = train.calls[3].model_copy(update={"track": "12b", "day_offset": 1})
    plan.trains[:] = [
        train.model_copy(update={"operator": "SJ Regional", "note": "Vänta på klarsignal"})
    ]
    leg = DutyLeg(train="t101", from_call=train.calls[1].id, to_call=train.calls[3].id)
    plan.duties[:] = [Duty(id="a", name="../../1", legs=[leg]), Duty(id="b", name="../../1")]
    a, b = _papers(duties_zip(plan, "Utkastet"))
    assert "Norrby" not in a and "Sjövik" not in a
    assert all(s in a for s in ("Åsen", "Lövhult", "Mellanå", "Ej uppehåll", "12b", "Dygn +1"))
    printed = " ".join(a.split())
    assert all(s in printed for s in ("<font>Å & Ö</font>", "SJ Regional", "Vänta på klarsignal"))
    assert "Tåg 101" not in b and "Inga tågdelar" in b
    plan.duties[0].legs[0] = leg.model_copy(update={"from_call": train.calls[-1].id})
    assert "saknar en giltig sträcka" in _papers(duties_zip(plan, "Utkastet"))[0]


def test_a_stop_over_midnight_spells_out_the_two_days_on_the_paper() -> None:
    plan = package()
    train = next(t for t in plan.trains if t.id == "t101")
    train.calls[1] = train.calls[1].model_copy(update={"arrival": "23:55", "departure": "00:02"})
    train.calls[2] = train.calls[2].model_copy(update={"arrival": "00:08", "departure": "00:09"})
    plan.duties[:] = [
        Duty(
            id="n",
            name="Natt",
            legs=[DutyLeg(train=train.id, from_call=train.calls[1].id, to_call=train.calls[2].id)],
        )
    ]
    (paper,) = _papers(duties_zip(plan, "Version 1"))
    assert "Ank +0, avg +1" in paper
    assert "Dygn +1" in paper


def test_page_breaks_repeat_headings_and_keep_the_end_of_long_words() -> None:
    plan = package()
    plan.duties[:] = [plan.duties[0]]
    train = next(t for t in plan.trains if t.id == "t101")
    train.calls[:] = [c.model_copy(update={"note": "Å" * 480 + " Sistaordet"}) for c in train.calls]
    plan.trains[plan.trains.index(train)] = train.model_copy(update={"note": "Lok 🚂"})
    text = _papers(duties_zip(plan, "Version 42"))[0]
    pages = [page for page in text.split("\f") if page.strip()]
    assert len(pages) >= 2
    for i, page in enumerate(pages, start=1):
        assert "Version 42" in page and f"Sida {i}" in page
        assert "Anmärkning" in page and "Tjänst 1" in page
    assert "Tåg 101 / forts." in text
    assert text.count("Sistaordet") == len(train.calls)
    assert "Lok [U+1F682]" in text


def test_overlapping_exports_keep_their_own_version() -> None:
    plan = package()
    with ThreadPoolExecutor(max_workers=2) as pool:
        a, b = pool.map(lambda v: _papers(duties_zip(plan, v)), ["Version 1", "Version 2"])
    assert all("Version 1" in text and "Version 2" not in text for text in a)
    assert all("Version 2" in text and "Version 1" not in text for text in b)
