"""DRIFT-20 (#764): a normally stopped Hub does not leave a PDF reader behind."""

import os
from multiprocessing import active_children
from pathlib import Path

from fastapi.testclient import TestClient

from hub.app import create_app
from hub.build_info import BuildInfo
from integrationer import pdf_page
from integrationer.tests.pdf_writer import Sheet, pdf


def test_shutdown_joins_the_reader_and_a_new_hub_can_read_another_file(tmp_path: Path) -> None:
    for day in ("Måndag", "Tisdag"):
        app = create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db")
        with TestClient(app):
            for place in ("Lekby", "Östby"):
                data = pdf(Sheet().text(40, 40, f"{place} {day}"))
                assert pdf_page.pages(data)[0].words[0].text == place
            reader = pdf_page._pool
            assert reader is not None
            pid = reader.submit(os.getpid).result(timeout=20)
            worker = next(p for p in active_children() if p.pid == pid)
            assert worker.is_alive()
        assert not worker.is_alive()
        assert pdf_page._pool is None
