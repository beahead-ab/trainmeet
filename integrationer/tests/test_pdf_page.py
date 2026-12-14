"""DRIFT-20: repeated PDF readers share only the immutable parts of a page."""

import pytest

from integrationer import pdf_page
from integrationer.tests.pdf_writer import Sheet, pdf


def test_a_page_is_private_but_its_words_and_lines_are_not_recopied() -> None:
    data = pdf(Sheet().text(40, 40, "Lekby").line((40, 70), (80, 70)).mark(60, 70))
    first = pdf_page.pages(data)
    other = pdf_page.pages(data)
    a, b = first[0], other[0]
    assert a.words[0] is b.words[0]
    assert a.segments[0] is b.segments[0]
    first.clear()
    a.number = 999
    a.words.clear()
    a.segments.clear()
    a.marks.clear()
    assert b.number == 1 and b.words and b.segments and b.marks
    assert pdf_page.pages(data) == other


def test_picture_uses_only_the_first_pages_already_read_for_text(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data = pdf(*(Sheet().text(40, 40, f"Station {n}") for n in range(1, 15)))
    limits: list[int] = []

    def read(raw: bytes, limit: int) -> list[pdf_page.Page]:
        limits.append(limit)
        return pdf_page.read_pages(raw, limit)

    monkeypatch.setattr(pdf_page, "_in_own_process", read)
    # A previous short request cannot answer a longer one.
    assert len(pdf_page.pages(data, limit=1)) == 1
    assert len(pdf_page.pages(data)) == 14
    first = pdf_page.pages(data, limit=12)
    assert [page.number for page in first] == list(range(1, 13))
    first[0].words.clear()
    assert pdf_page.pages(data, limit=12)[0].words
    assert limits == [1, pdf_page.MAX_PAGES]
