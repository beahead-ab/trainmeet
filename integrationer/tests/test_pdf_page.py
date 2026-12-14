"""DRIFT-20: repeated PDF readers share only the immutable parts of a page."""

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
