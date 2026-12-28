"""The HTTP limit applies both before the first read and between chunks."""

import asyncio

import pytest
from starlette.requests import Request
from starlette.types import Message

from contracts.uploads import read_upload


def read(chunks: list[bytes], length: bytes | None = None, limit: int = 4) -> bytes:
    headers = [] if length is None else [(b"content-length", length)]

    async def receive() -> Message:
        assert chunks, "the reader should already have stopped"
        return {"type": "http.request", "body": chunks.pop(0), "more_body": bool(chunks)}

    request = Request({"type": "http", "headers": headers}, receive)
    return asyncio.run(read_upload(request, limit, ValueError("too large")))


def test_the_exact_limit_and_an_empty_body_are_allowed() -> None:
    assert read([b"ab", b"", b"cd"], b"0004") == b"abcd"
    assert read([b""], limit=0) == b""


@pytest.mark.parametrize("length", [b"5", b"9" * 5000])
def test_declared_oversize_stops_before_reading(length: bytes) -> None:
    with pytest.raises(ValueError, match="too large"):
        read([], length)


@pytest.mark.parametrize("length", [None, b"1", b"4"])
def test_excess_data_stops_at_the_first_oversized_chunk(length: bytes | None) -> None:
    chunks = [b"abc", b"de", b"not read"]
    with pytest.raises(ValueError, match="too large"):
        read(chunks, length)
    assert chunks == [b"not read"]
