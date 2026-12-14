"""Print one planned duty per file (F25). No uploads, attachments or live data."""

from __future__ import annotations

import io
import re
import unicodedata
import zipfile
from pathlib import Path
from threading import Lock

import reportlab
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from contracts.meet import Call, DriverLevel, Duty, DutyLeg, MeetPackage, Train
from planering.export import CallDays, call_days, days

_BLUE = "#2145C8"
_INK = "#131E32"
_MUTED = "#425269"
_LEFT, _RIGHT = 36, 559
_WIDTH = _RIGHT - _LEFT
_REGULAR, _BOLD = "TrainMeetVera", "TrainMeetVeraBold"
_LEVELS = {
    DriverLevel.EASY: "Lätt",
    DriverLevel.MEDIUM: "Medel",
    DriverLevel.EXPERIENCED: "Erfaren",
}

# ReportLab shares the registered TTFont instances. Finish each document before
# the next one uses them, even if two browsers ask the same hub at once.
_printing = Lock()


def _fonts() -> None:
    if _BOLD not in pdfmetrics.getRegisteredFontNames():
        folder = Path(reportlab.__file__).parent / "fonts"
        pdfmetrics.registerFont(TTFont(_REGULAR, str(folder / "Vera.ttf")))
        pdfmetrics.registerFont(TTFont(_BOLD, str(folder / "VeraBd.ttf")))


def _lines(value: str, width: float, font: str, size: float) -> list[str]:
    """Wrap even a single long word. Show missing glyphs explicitly, never as blanks."""
    face = pdfmetrics.getFont(font).face
    text = " ".join(unicodedata.normalize("NFC", value).split())
    text = "".join(c if ord(c) in face.charWidths else f"[U+{ord(c):04X}]" for c in text)
    lines: list[str] = []
    line = ""
    for word in text.split():
        trial = f"{line} {word}" if line else word
        if pdfmetrics.stringWidth(trial, font, size) <= width:
            line = trial
            continue
        if line:
            lines.append(line)
        line = ""
        for char in word:
            if pdfmetrics.stringWidth(line + char, font, size) > width:
                lines.append(line)
                line = ""
            line += char
    if line:
        lines.append(line)
    return lines


class _Sheet:
    def __init__(self, name: str, duty: Duty, version: str) -> None:
        self.buffer = io.BytesIO()
        self.page = Canvas(self.buffer, pagesize=A4, invariant=1, pageCompression=1)
        self.page.setTitle(f"{name} · Tjänst {duty.name} · {version}")
        self.page.setSubject(version)
        self.page.setAuthor("TrainMeet")
        self.duty = f"Tjänst {duty.name}"
        self.version = version
        self.short_title = _lines(self.duty, 245, _BOLD, 11)
        self.y = 0
        self._start()
        self.paragraph(self.duty, 23, _BOLD, _INK)
        self.paragraph(name, 12, _REGULAR, _MUTED)
        if duty.level:
            self.paragraph(f"Nivå · {_LEVELS[duty.level]}", 10, _BOLD, _BLUE)
        self.y -= 9

    def _text(self, x: int, y: int, value: str, font: str, size: int, colour: str) -> None:
        self.page.setFillColor(colour)
        self.page.setFont(font, size)
        self.page.drawString(x, y, value)

    def _start(self) -> None:
        self.page.setFillColor(_BLUE)
        self.page.roundRect(_LEFT, 782, 106, 25, 4, fill=1, stroke=0)
        self._text(47, 790, "TRAINMEET", _BOLD, 13, "#FFFFFF")
        self._text(154, 790, "KÖRUPPDRAG", _BOLD, 10, _MUTED)
        self.page.setFont(_BOLD, 10)
        self.page.setFillColor(_INK)
        self.page.drawRightString(_RIGHT, 790, self.version)
        self.page.setStrokeColor("#B0BACC")
        self.page.line(_LEFT, 46, _RIGHT, 46)
        short = self.short_title[0] + ("..." if len(self.short_title) > 1 else "")
        self._text(_LEFT, 28, short, _BOLD, 11, _INK)
        self.page.setFont(_REGULAR, 9)
        self.page.drawRightString(
            _RIGHT, 28, f"Planerade tider   /   Sida {self.page.getPageNumber()}"
        )
        self.y = 762

    def _room(self, height: int) -> bool:
        if self.y - height >= 56:
            return False
        self.page.showPage()
        self._start()
        return True

    def paragraph(self, text: str, size: int, font: str, colour: str) -> None:
        for line in _lines(text, _WIDTH, font, size):
            self._room(size + 6)
            self.y -= size
            self._text(_LEFT, self.y, line, font, size, colour)
            self.y -= 5

    def _columns(self) -> None:
        self.page.setFillColor("#E8EDFC")
        self.page.rect(_LEFT, self.y - 22, _WIDTH, 22, fill=1, stroke=0)
        for x, label in [
            (44, "Plats"),
            (215, "Ank"),
            (270, "Avg"),
            (324, "Spår"),
            (381, "Anmärkning"),
        ]:
            self._text(x, self.y - 15, label, _BOLD, 9, _INK)
        self.y -= 22

    def part(
        self, index: int, leg: DutyLeg, train: Train, calls: list[Call], names: dict[str, str]
    ) -> None:
        heading = f"Del {index}   /   Tåg {train.number}"
        continuation = _lines(heading, _WIDTH - 60, _BOLD, 11)
        again = continuation[0] + ("..." if len(continuation) > 1 else "") + "  /  forts."
        vehicle = "   ·   ".join(
            f"{label} {value}"
            for label, value in (
                ("Dragfordon", leg.locomotive),
                ("DCC-adress", leg.dcc_address),
                ("Vagnsätt", leg.consist),
            )
            if value
        )
        vehicle_lines = len(_lines(vehicle, _WIDTH, _BOLD, 10)) if vehicle else 0
        # Keep a short return trip on one sheet if possible.
        self._room(min(510, 66 + 15 * vehicle_lines + 20 * len(calls)))
        self.paragraph(heading, 14, _BOLD, _BLUE)
        info = [days(train.days), train.operator, train.train_type]
        self.paragraph("   ·   ".join(item for item in info if item), 10, _BOLD, _MUTED)
        if vehicle:
            self.paragraph(vehicle, 10, _BOLD, _INK)
        if train.note:
            self.paragraph(train.note, 10, _REGULAR, _INK)
        self.y -= 4
        if self._room(54):
            self.paragraph(again, 11, _BOLD, _BLUE)
        self._columns()
        offsets = call_days(train)
        for call in calls:
            offset = offsets.get(call.id, CallDays(0, 0))
            place = names.get(call.place, call.place)
            comments = [
                offset.label("Dygn "),
                "Ej uppehåll" if not call.stops else None,
                call.note,
            ]
            note = " · ".join(item for item in comments if item)
            columns = [
                (44, _BOLD, _lines(place, 163, _BOLD, 10)),
                (215, _REGULAR, [call.arrival or ""]),
                (270, _REGULAR, [call.departure or ""]),
                (324, _REGULAR, _lines(call.track or "", 50, _REGULAR, 10)),
                (381, _REGULAR, _lines(note, 170, _REGULAR, 10)),
            ]
            count = max(len(lines) for _, _, lines in columns)
            if self._room(min(610, count * 14 + 6)):
                self.paragraph(again, 11, _BOLD, _BLUE)
                self._columns()
            self.y -= 3
            for line in range(count):
                if self._room(17):
                    self.paragraph(again, 11, _BOLD, _BLUE)
                    self._columns()
                self.y -= 11
                for x, font, lines in columns:
                    if line < len(lines):
                        self._text(x, self.y, lines[line], font, 10, _INK)
                self.y -= 3
            self.y -= 3
            self.page.setStrokeColor("#D7DDE6")
            self.page.line(_LEFT, self.y, _RIGHT, self.y)
        self.y -= 18

    def finish(self) -> bytes:
        self.page.save()
        return self.buffer.getvalue()


def _paper(
    package: MeetPackage, duty: Duty, trains: dict[str, Train], names: dict[str, str], version: str
) -> bytes:
    sheet = _Sheet(package.meet.name, duty, version)
    if not duty.legs:
        sheet.paragraph("Inga tågdelar i köruppdraget.", 11, _BOLD, _INK)
    for index, leg in enumerate(duty.legs, start=1):
        train = trains.get(leg.train)
        if train:
            visits = {call.id: pos for pos, call in enumerate(train.calls)}
            start, end = visits.get(leg.from_call), visits.get(leg.to_call)
            if start is not None and end is not None and start <= end:
                sheet.part(index, leg, train, train.calls[start : end + 1], names)
                continue
        sheet.paragraph(f"Del {index} saknar en giltig sträcka i planen.", 11, _BOLD, _INK)
    return sheet.finish()


def duties_zip(package: MeetPackage, version: str) -> bytes:
    """One file per duty, even with repeated or identical printable numbers."""
    names = {p.id: p.name for p in package.places}
    trains = {t.id: t for t in package.trains}
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for n, duty in enumerate(package.duties, start=1):
            slug = re.sub(r"[^a-zA-Z0-9]+", "-", duty.name).strip("-")[:60] or "utan-nummer"
            filename = f"tjanst-{slug}-{n:03}.pdf"
            with _printing:
                _fonts()
                pdf = _paper(package, duty, trains, names, version)
            archive.writestr(zipfile.ZipInfo(filename), pdf)
    return out.getvalue()
