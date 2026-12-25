"""The servers' texts in English (ST10): the phrases, and the answers an English page gets."""

import json
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from contracts.language import HEADER, EnglishAnswers, Phrases, english, translated

PHRASES = Phrases(
    {
        "Växel": "Switch",
        "infart": "entry",
        "Spår {v}": "Track {v}",
        "Spår {v}–{v2}": "Tracks {v}–{v2}",
        "Växel {number} är låst.": "Switch {number} is locked.",
        "Filen är för stor.": "The file is too large.",
        "Kortet{where} är tillbaka.": "The card{where} is back.",
        " på {spot}": " at {spot}",
        "{n} tåg på {name}": "{n#} train on {name}|{n#} trains on {name}",
        "Lägg {kind} till {track}.": "Set the {kind} to {track}.",
        "Kunde inte läsa {file}. {error}": "Could not read {file}. {error}",
        "{genitive} infart": "{genitive} entry",
        "Kör {number}. {number2} väntar.": "{number2} waits. Run {number}.",
    }
)


@pytest.mark.parametrize(
    ("swedish", "expected"),
    [
        ("Växel", "Switch"),
        ("Växel 12 är låst.", "Switch 12 is locked."),
        # The most specific phrase wins.
        ("Spår 1–2", "Tracks 1–2"),
        ("Spår 3", "Track 3"),
        # The next of the same, and a name that ends with a number.
        ("Växel 2", "Switch 2"),
        ("Norra gården 2", "Norra gården 2"),
        # The values that are phrases themselves are translated too.
        ("Lägg infart till Spår 3.", "Set the entry to Track 3."),
        (
            "Kunde inte läsa plan.pdf. Filen är för stor.",
            "Could not read plan.pdf. The file is too large.",
        ),
        # English may put the values in another order.
        ("Kör 41. 52 väntar.", "52 waits. Run 41."),
        # One or many, by the placeholder with #.
        ("1 tåg på 14", "1 train on 14"),
        ("2 tåg på 1", "2 trains on 1"),
        # Texts the code put together: lines, sentences and lists.
        ("Växel 3 är låst. Filen är för stor.", "Switch 3 is locked. The file is too large."),
        ("Norrby · Spår 3", "Norrby · Track 3"),
        ("Växel 3 är låst.\nSpår 3", "Switch 3 is locked.\nTrack 3"),
        ("Norrby: Växel 3 är låst.", "Norrby: Switch 3 is locked."),
        ("infart, Spår 2", "entry, Track 2"),
        ("Infart", "Entry"),
        ("Spår 3 (infart).", "Track 3 (entry)."),
        # A value that brings its own space may be nothing.
        ("Kortet är tillbaka.", "The card is back."),
        ("Kortet på Spår 3 är tillbaka.", "The card at Track 3 is back."),
        ("Spår 3.", "Track 3."),
        ("Bangårdens infart", "Bangården’s entry"),
        ("Lägg infart till Norrby och Spår 3.", "Set the entry to Norrby and Track 3."),
        # What a person or a station has named is left alone.
        ("Östra bangården", "Östra bangården"),
        ("", ""),
    ],
)
def test_a_phrase_in_english(swedish: str, expected: str) -> None:
    assert PHRASES.english(swedish) == expected


def test_a_name_is_never_a_phrase() -> None:
    """A place can be named as one of our words."""
    phrases = Phrases({"Växel": "Switch", "{name} är tagen.": "{name} is taken."})
    assert phrases.english("Växel är tagen.") == "Växel is taken."


def test_the_values_must_be_in_the_swedish_text() -> None:
    with pytest.raises(ValueError, match="track"):
        Phrases({"Spår {v}": "Track {track}"})


def app() -> TestClient:
    service = FastAPI()
    service.add_middleware(EnglishAnswers, phrases=PHRASES)

    @service.get("/state")
    def state() -> dict[str, object]:
        return {
            "id": "Växel",
            "name": "Växel",
            "label": "Växel",
            "problems": ["Filen är för stor.", "Skarven"],
            "keys": [{"text": "Spår 3", "ref": "Spår 3", "at": 1.50, "on": True}],
        }

    @service.get("/no")
    def no() -> None:
        raise HTTPException(409, "Växel 12 är låst.")

    @service.get("/problem")
    def problem() -> None:
        raise HTTPException(422, {"message": "Filen är för stor.", "problems": ["Spår 3"]})

    @service.get("/events")
    def events() -> StreamingResponse:
        return StreamingResponse(iter(["data: Växel\n\n"]), media_type="text/event-stream")

    @service.get("/picture")
    def picture() -> Response:
        return Response(b"V\xe4xel", media_type="image/png")

    @service.get("/empty", status_code=204)
    def empty() -> None:
        return None

    return TestClient(service)


def test_the_answers_are_in_swedish_unless_the_page_is_in_english() -> None:
    client = app()
    swedish = client.get("/state")
    assert swedish.json()["label"] == "Växel"
    assert client.get("/state", headers={HEADER: "sv"}).content == swedish.content


def test_an_english_page_gets_the_texts_in_english_and_the_names_as_they_are() -> None:
    answer = app().get("/state", headers={HEADER: "en"})
    assert answer.json() == {
        "id": "Växel",
        "name": "Växel",
        "label": "Switch",
        "problems": ["The file is too large.", "Skarven"],
        "keys": [{"text": "Track 3", "ref": "Spår 3", "at": 1.5, "on": True}],
    }
    assert int(answer.headers["content-length"]) == len(answer.content)
    assert HEADER in answer.headers["vary"]


def test_a_no_is_in_english_too() -> None:
    client = app()
    no = client.get("/no", headers={HEADER: "en"})
    assert (no.status_code, no.json()) == (409, {"detail": "Switch 12 is locked."})
    problem = client.get("/problem", headers={HEADER: "en"})
    assert problem.json() == {
        "detail": {"message": "The file is too large.", "problems": ["Track 3"]}
    }


@pytest.mark.parametrize(
    "work",
    [
        {"format": "trainmeet.station-outside/1", "tracks": [{"id": "3", "label": "Spår 3"}]},
        {"format": "trainmeet.station-model/1", "station_tracks": [{"label": "Spår 3"}]},
        {"parts": [{"id": "a", "own_place": True, "routes_out": [], "note": "Spår 3"}]},
        {"changes": [{"instructions": "text", "text": "Spår 3"}]},
        {"labels": [{"text": "Spår 3"}]},
        {"mine": [{"text": "Spår 3"}]},
    ],
)
def test_what_a_person_has_written_is_never_translated(work: dict[str, Any]) -> None:
    """The app sends it back when it is saved: it must not come back in another language."""
    service = FastAPI()
    service.add_middleware(EnglishAnswers, phrases=PHRASES, kept={"mine"})

    @service.get("/work")
    def shown() -> Any:
        return {"work": work, "label": "Spår 3"}

    answer = TestClient(service).get("/work", headers={HEADER: "en"})
    assert answer.json() == {"work": work, "label": "Track 3"}


def test_a_name_or_a_value_that_is_one_of_our_words() -> None:
    """What a deck's dials stand on and the roles it opens as; the same names elsewhere are kept."""
    answer = {
        "strip": [{"label": "Växel", "value": "infart", "id": "Växel"}],
        "roles": [{"name": "Växel", "part": "Växel"}],
        "value": "Växel",
        # CAD has named a norm's gable, and a person their own.
        "profiles": [{"kind": "norm", "name": "Växel"}, {"kind": "own", "name": "Växel"}],
        "keys": [{"text": "Kortet", "under": "infart"}, {"text": "Filen", "under": "är för stor."}],
    }
    assert translated(answer, PHRASES) == {
        "strip": [{"label": "Switch", "value": "entry", "id": "Växel"}],
        "roles": [{"name": "Switch", "part": "Växel"}],
        "value": "Växel",
        "profiles": [{"kind": "norm", "name": "Switch"}, {"kind": "own", "name": "Växel"}],
        # A text on two rows of a key is one phrase.
        "keys": [
            {"text": "Kortet", "under": "entry"},
            {"text": "The", "under": "file is too large."},
        ],
    }


@pytest.mark.parametrize("path", ["/events", "/picture", "/empty"])
def test_only_json_is_translated(path: str) -> None:
    client = app()
    swedish, asked = client.get(path), client.get(path, headers={HEADER: "en"})
    assert (asked.status_code, asked.content) == (swedish.status_code, swedish.content)


def test_the_parts_share_one_list_of_phrases() -> None:
    assert english("Ingen träff körs.") == "No meet is running."
    assert json.dumps(english("")) == '""'


def test_a_cut_answer_is_passed_on() -> None:
    """JSON that cannot be read is sent as it is."""
    service = FastAPI()
    service.add_middleware(EnglishAnswers, phrases=PHRASES)

    @service.get("/cut")
    def cut() -> Response:
        return Response(b'{"label": ', media_type="application/json")

    assert TestClient(service).get("/cut", headers={HEADER: "en"}).content == b'{"label": '
