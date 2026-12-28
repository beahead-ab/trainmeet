"""Read a bounded HTTP upload after the service has checked access."""

from io import BytesIO

from starlette.requests import Request


async def read_upload(request: Request, limit: int, refused: Exception) -> bytes:
    """The service supplies its own limit and error. Check before buffering each chunk,
    even when Content-Length is missing or understates the size."""
    declared = request.headers.get("content-length", "").lstrip("0")
    if declared.isdecimal() and (len(declared) > len(str(limit)) or int(declared) > limit):
        raise refused
    body = BytesIO()
    async for part in request.stream():
        if body.tell() + len(part) > limit:
            raise refused
        body.write(part)
    return body.getvalue()
