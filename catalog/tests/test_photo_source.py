"""CAT-27, CAT-124, CAT-128. The photo supplied for reading is separate from the card."""

import base64
import io
from pathlib import Path

from PIL import Image

from catalog.tests.test_backgrounds import (
    BLOCK,
    FIELD,
    SIZE,
    PretendSegmenter,
    close,
    png,
    scene,
)
from catalog.tests.test_backgrounds import send as upload
from catalog.tests.test_pictures import API, added, fetched, world_with
from catalog.tests.test_reading import PretendMeter, read, send


def test_a_background_on_the_card_does_not_change_the_photo_read_by_the_meter(
    database_url: str, tmp_path: Path
) -> None:
    meter = PretendMeter()
    model = PretendSegmenter()
    with world_with(database_url, tmp_path, pretend=meter, segmenter=model) as world:
        car = world.vehicle()
        original = png(scene())
        picture = added(upload(world, car, original, "white"))
        card = fetched(world, picture.display_url)
        assert close(card.getpixel((0, 0)), (255, 255, 255))
        assert card.size != SIZE
        version = world.a.get(f"{API}/vehicles/{car}").json()["version"]
        before = model.calls
        reading = read(send(world.a, photos=[original], vehicle=car, version=version))
        assert reading.status == "done"
        assert model.calls == before
        (request,) = meter.reads
        (photo,) = request["images"]
        with Image.open(io.BytesIO(base64.b64decode(photo["data"]))) as seen:
            assert seen.size == SIZE
            assert close(seen.getpixel((0, 0)), FIELD)
            assert close(seen.getpixel((200, 190)), BLOCK)
        assert world.a.get(f"{API}/vehicles/{car}").json()["version"] == version
