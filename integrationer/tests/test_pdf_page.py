"""DRIFT-20: repeated PDF readers share only the immutable parts of a page."""

from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from multiprocessing import get_context
from threading import Event, Thread
from time import sleep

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


def test_closing_waits_for_a_submitted_read_without_blocking_the_next_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_page.close_reader()
    data = pdf(Sheet().text(40, 40, "Torp"))
    inside, resume, closed = Event(), Event(), Event()

    class Reader(ThreadPoolExecutor):
        def shutdown(self, wait: bool = True, *, cancel_futures: bool = False) -> None:
            inside.set()
            super().shutdown(wait=wait, cancel_futures=cancel_futures)
            closed.set()

    reader = Reader(max_workers=1)
    blocked = reader.submit(resume.wait, 20)
    queued = reader.submit(pdf_page.read_pages, data, 1)
    monkeypatch.setattr(pdf_page, "_pool", reader)
    finishing = Thread(target=pdf_page.close_reader)
    finishing.start()
    try:
        assert inside.wait(5)
        assert pdf_page._in_own_process(data, 1)[0].words[0].text == "Torp"
        assert not closed.is_set()
    finally:
        resume.set()
        finishing.join(timeout=5)
        pdf_page.close_reader()
    assert blocked.result()
    assert queued.result()[0].words[0].text == "Torp"
    assert closed.is_set()
    assert not finishing.is_alive()


def test_failed_read_is_replaced_and_repeated_shutdown_is_harmless(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_page.close_reader()
    data = pdf(Sheet().text(40, 40, "Lekby"))
    with monkeypatch.context() as short:
        short.setattr(pdf_page, "SECONDS", 0)
        with pytest.raises(pdf_page.PdfError, match="tog för lång tid"):
            pdf_page._in_own_process(data, 1)
    assert pdf_page._pool is None
    assert pdf_page._in_own_process(data, 1)[0].words[0].text == "Lekby"
    pdf_page.close_reader()
    pdf_page.close_reader()


def test_timeout_can_interrupt_a_reader_even_during_a_normal_shutdown(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pdf_page.close_reader()
    joining = Event()

    class Reader(ProcessPoolExecutor):
        def shutdown(self, wait: bool = True, *, cancel_futures: bool = False) -> None:
            joining.set()
            super().shutdown(wait=wait, cancel_futures=cancel_futures)

    reader = Reader(max_workers=1, mp_context=get_context("spawn"))
    monkeypatch.setattr(pdf_page, "_pool", reader)
    stuck = reader.submit(sleep, 30)
    with ThreadPoolExecutor(max_workers=1) as hub:
        closing = hub.submit(pdf_page.close_reader)
        assert joining.wait(5)
        assert pdf_page._pool is None
        # A read passes its time limit while shutdown waits for that same process.
        pdf_page._stop(reader)
        closing.result(timeout=10)
        with pytest.raises(BrokenProcessPool):
            stuck.result()
    assert pdf_page._pool is None
