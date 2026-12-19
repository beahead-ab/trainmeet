"""LF28–29. Live check-ins for a viewer who may see people at this meet.

The cloud requests only the marks it needs, then one photo at a time. Neither is
part of the run log. A photo reference identifies a particular check-in and photo,
never a right to read it. Both hubs check the request again after waiting.
"""

from __future__ import annotations

import base64
import re
import secrets
from collections.abc import Callable, Iterator
from dataclasses import dataclass

from fastapi.concurrency import run_in_threadpool

from contracts import driver
from contracts.common import checksum
from contracts.driver_card import ICON_BYTES, icon_type
from contracts.sync import MapIcon, MapRead, RelayAnswer, RelayCall, RelayKind
from drift.store import DriverRecord, MissingRun, PreviewStore, epoch_of
from hub.running import Running
from synk.link import Links
from synk.relay import MapLink, Relay, RelayError

PHOTO_PATH = "/api/drift/1/drivers/map/photo/"
WAIT = 2.5  # shorter than the map's own timeout


def initials(name: str) -> str:
    """Two letters for the icon: the first name's and the last name's, as the old Server."""
    parts = [part for part in re.split(r"[\s\-]+", name.strip()) if part]
    if not parts:
        return "?"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


def photo_url(record: DriverRecord) -> str | None:
    # v2 avoids stale five-minute responses from earlier local hubs.
    if record.photo_type:
        return f"/api/drift/1/drivers/photos/{record.id}?v=2-{record.photo_version}"
    return None


def local(store: PreviewStore, run: str) -> driver.DriverMap:
    revision, visible = store.map_checkins(run)
    return driver.DriverMap(
        revision=revision,
        icons=[
            driver.DriverIcon(
                place=check.place,
                initials=initials(check.record.name),
                photo=photo_url(check.record),
                fading=check.fading,
            )
            for check in visible
        ],
    )


def _marks(store: PreviewStore, run: str, query: MapRead) -> Iterator[tuple[DriverRecord, MapIcon]]:
    revision, visible = store.map_checkins(run)
    if revision != query.revision:
        return
    for check in visible:
        record = check.record
        ref = None
        if record.photo_type:
            ref = checksum(
                {
                    "revision": query.revision,
                    "driver": record.id,
                    "checkin": check.seq,
                    "photo": record.photo_version,
                }
            )
        yield (
            record,
            MapIcon(
                place=check.place, initials=initials(record.name), fading=check.fading, photo=ref
            ),
        )


def relayed(running: Running, call: RelayCall) -> RelayAnswer:
    """On the Pi. Re-read the choice and check-in even for a previously issued photo URL."""
    query = call.map_read
    hidden = RelayAnswer(id=call.id, status=404)
    store = running.store
    led = running.leading()
    if (
        call.kind != RelayKind.DRIVER_MAP
        or query is None
        or led is None
        or query.meet != led.meet
        or running.store is not store
    ):
        return hidden
    try:
        marks = _marks(store, led.run, query)
        if query.photo is None:
            answer = RelayAnswer(id=call.id, status=200, map_icons=[icon for _, icon in marks])
        else:
            record = next((r for r, icon in marks if icon.photo == query.photo), None)
            if record is None:
                return hidden
            kept = store.driver_photo(led.run, record.id)
            if kept is None or len(kept[0]) > ICON_BYTES or icon_type(kept[0]) != kept[1]:
                return hidden
            if not any(icon.photo == query.photo for _, icon in _marks(store, led.run, query)):
                return hidden
            answer = RelayAnswer(
                id=call.id, status=200, map_photo=base64.b64encode(kept[0]).decode()
            )
        return answer if running.leading() == led else hidden
    except MissingRun:
        return hidden


@dataclass(frozen=True)
class _Source:
    link: MapLink
    revision: str


@dataclass(frozen=True)
class Maps:
    running: Running
    links: Links
    relay: Relay

    def _source(self, store: PreviewStore, run: str) -> _Source | None:
        if self.running.store is not store or store.current() != run or store.leader(run) is None:
            return None
        meet = self.running.meet
        link = self.relay.map_link(meet, epoch_of(run))
        if link is None or not any(
            p.hub_id == link.hub_id and p.linked == link.linked for p in self.links.followers(meet)
        ):
            return None
        _, _, revision = store.package_picture(run)
        return _Source(link, revision)

    async def read(
        self, allowed: Callable[[str], bool], photo: str | None = None
    ) -> driver.DriverMap | bytes | None:
        """Use the cloud viewer's current rights here. No login or phone key goes to the Pi."""

        def begin() -> tuple[PreviewStore, str, _Source | driver.DriverMap] | None:
            store = self.running.store
            run = store.current()
            if not allowed(run):
                return None
            if store.leader(run) is None:
                if photo is not None:
                    return None
                return store, run, local(store, run)
            source = self._source(store, run)
            return (store, run, source) if source else None

        try:
            target = await run_in_threadpool(begin)
            if target is None:
                return None
            store, run, source = target
            if isinstance(source, driver.DriverMap):
                return source
            query = MapRead(meet=source.link.meet, revision=source.revision, photo=photo)
            call = RelayCall(id=secrets.token_hex(16), kind=RelayKind.DRIVER_MAP, map_read=query)
            answer = await self.relay.ask(source.link.hub_id, call, timeout=WAIT, link=source.link)
            if answer.status != 200 or answer.id != call.id:
                return None
            if not await run_in_threadpool(
                lambda: self._source(store, run) == source and allowed(run)
            ):
                return None
        except (RelayError, MissingRun):
            return None
        if photo is not None:
            if not answer.map_photo or answer.map_icons:
                return None
            try:
                data = base64.b64decode(answer.map_photo, validate=True)
            except ValueError:
                return None
            return data if len(data) <= ICON_BYTES and icon_type(data) else None
        if answer.map_photo is not None:
            return None
        # Construct local URLs here. Never forward a name, an address or unknown fields.
        return driver.DriverMap(
            revision=source.revision,
            icons=[
                driver.DriverIcon(
                    place=icon.place,
                    initials=icon.initials,
                    fading=icon.fading,
                    photo=PHOTO_PATH + icon.photo if icon.photo else None,
                )
                for icon in answer.map_icons
            ],
        )
