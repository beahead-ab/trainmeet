"""Följaren (SYNK-10, SYNK-13): the Pi calls out to the cloud and follows a meet's versions.

The Pi always calls; nothing calls the Pi. It asks for the meet's versions with long-poll and
gets an answer when one is published, or when the wait is over. A version it does not have is
fetched as the bytes it was published as and kept only if they match the checksum. Every call
says which protocol it speaks (F19).

The calls go through a Call, so that the tests run two hubs in one process; on the Pi it is
urllib, with nothing to install.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import logging
import time
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from threading import BoundedSemaphore, Event, Lock, Thread
from typing import Final, Protocol
from urllib.parse import quote, urlsplit

from pydantic import ValidationError

from contracts.drift import DriftEvent
from contracts.meet import MeetPackage
from contracts.planning import Version
from contracts.sync import (
    BUILD_HEADER,
    HEADER,
    PROTOCOL,
    Hello,
    Home,
    Link,
    LinkAttemptStart,
    LinkAttemptStarted,
    LinkRedeem,
    LinkRequest,
    RelayAnswer,
    RelayCall,
    RelayCalls,
    RelayKind,
    RunAck,
    RunEvents,
    RunFeed,
    SentVersion,
    VersionList,
)
from synk import originals
from synk.home import Homes
from synk.link import (
    BadAddress,
    LinkError,
    Links,
    NotChosen,
    NotYet,
    Reach,
    TooManyTries,
    Unanswered,
    WrongCode,
)
from synk.relay import MAP_IN_FLIGHT
from synk.store import SyncError, Versions

WAIT: Final = 25.0  # seconds the cloud holds a long-poll
PUSH: Final = 1.0  # seconds between rounds of drift events up to the cloud
BATCH: Final = 500  # drift events in one call
RETRY: Final = (2.0, 5.0, 15.0, 30.0)  # seconds between tries when the cloud does not answer
ACCOUNTS: Final = 300.0  # seconds between questions about removed accounts, in contact
RELAYED: Final = 64  # relayed calls served at once: an event stream holds one (SYNK-11)
LOGGER = logging.getLogger("synk.follower")

# method, url, headers, body, timeout -> status, body
Call = Callable[[str, str, Mapping[str, str], bytes | None, float], tuple[int, bytes]]
# A call in the station protocol that came through the cloud's relay, answered here (SYNK-11)
Station = Callable[[RelayCall], RelayAnswer]


class Unreachable(Exception):
    """The cloud did not answer."""


class Files(originals.Originals, Protocol):
    """The files beside the versions' packages (attachments), kept by their checksums: the
    hub's Planering keeps them (SYNK-20)."""

    def file(self, digest: str) -> tuple[str, bytes] | None: ...

    def keep_file(self, body: bytes, media_type: str) -> str: ...


@dataclass(frozen=True)
class Begun:
    """An attempt to link the Pi (F16): the attempt, and where the browser opens it."""

    attempt: str
    opened: str


@dataclass(frozen=True)
class Leading:
    """A run: the meet, the version, the run and the version's checksum."""

    meet: str
    version: int
    run: str
    package: str


class Runs(Protocol):
    """Drift as Synk reaches it, through the hub: the run this hub leads or follows, its events,
    and taking the leader's events in (SYNK-10, SYNK-14)."""

    def leading(self) -> Leading | None: ...

    def following(self) -> Leading | None: ...

    def events_after(self, run: str, seq: int) -> list[DriftEvent]: ...

    def receive(self, run: str, leader: str, events: list[DriftEvent]) -> int: ...

    def give_way(self, run: str, leader: str, events: list[DriftEvent]) -> int: ...


def urllib_call(
    method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
) -> tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=dict(headers), method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        with error:
            return error.code, error.read()
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise Unreachable() from error


def check_address(address: str) -> str:
    """The cloud's address, without a trailing slash. HTTPS, except to a machine on the same
    network (a name without dots, .local, or a private address), where the key never crosses
    the internet."""
    parts = urlsplit(address.strip())
    host = (parts.hostname or "").casefold()
    if parts.scheme not in ("https", "http") or not host or parts.query or parts.fragment:
        raise BadAddress("Skriv molnhubbens adress, till exempel https://hub.trainmeet.se.")
    if parts.scheme == "http" and not _nearby(host):
        raise BadAddress("Molnhubbens adress ska börja med https://.")
    return f"{parts.scheme}://{parts.netloc}{parts.path.rstrip('/')}"


def _nearby(host: str) -> bool:
    if "." not in host or host.endswith(".local") or host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_private
    except ValueError:
        return False


def _detail(body: bytes) -> str | None:
    try:
        detail = json.loads(body).get("detail")
    except (ValueError, AttributeError):
        return None
    return detail if isinstance(detail, str) else None


class Follower:
    def __init__(
        self,
        links: Links,
        versions: Versions,
        hello: Callable[[], Hello],
        call: Call = urllib_call,
        runs: Runs | None = None,
        homes: Homes | None = None,
        station: Station | None = None,
        files: Files | None = None,
        driver_map: Station | None = None,
    ) -> None:
        self.links = links
        self.files = files
        self._complete: set[tuple[str, int]] = set()
        self.versions = versions
        self.hello = hello
        self.call = call
        self.runs = runs
        self.homes = homes
        self.station = station
        self.driver_map = driver_map
        self._serving = BoundedSemaphore(RELAYED)
        self._maps = BoundedSemaphore(MAP_IN_FLIGHT)
        self._marks: dict[str, str] = {}
        self._acks: dict[str, int] = {}
        self._pulled: dict[str, int] = {}
        self.accounts: Callable[[Reach], bool] | None = None
        """Asks the cloud whose account is gone in TrainMeet ID (#345); True when it answered.
        The hub sets it on a meet's Pi."""
        self.accounts_retry = 15.0
        self._settled: dict[str, float] = {}
        self._settling = Lock()

    def _contact(self, reach: Reach) -> None:
        """The cloud answered. An account removed while the Pi was away is shut out before
        anything else, and before the Pi says that it has contact (SYNK-12, #345); then it is
        asked for every five minutes. No answer from ID holds nothing else up."""
        if self.accounts is None:
            return
        with self._settling:
            if time.monotonic() < self._settled.get(reach.address, 0.0):
                return
            try:
                answered = self.accounts(reach)
            except Unreachable:
                answered = False
            except Exception:
                LOGGER.exception("Frågan om borttagna konton gick inte")
                answered = False
            again = ACCOUNTS if answered else self.accounts_retry
            self._settled[reach.address] = time.monotonic() + again

    def _lost(self) -> None:
        """A cloud does not answer: the accounts are asked for at the next contact."""
        with self._settling:
            self._settled.clear()

    def _headers(self, key: str | None = None) -> dict[str, str]:
        headers = {"Content-Type": "application/json", HEADER: PROTOCOL}
        if key is not None:
            headers["Authorization"] = f"Bearer {key}"
        return headers

    def link(self, address: str, code: str) -> str:
        """Koppla Pi:n med koden från molnet. The meet it now follows. Raises LinkError."""
        base = check_address(address)
        body = LinkRequest(code=code, hello=self.hello()).model_dump_json().encode()
        return self._linked(base, self._ask(f"{base}/api/sync/1/link", body))

    def begin_link(self, address: str, back: str) -> Begun:
        """Koppla Pi:n genom inloggning och val av träff (F16): an attempt in the cloud, whose
        secret stays here. The attempt, and where the browser opens it. Raises LinkError."""
        base = check_address(address)
        body = LinkAttemptStart(hello=self.hello(), back=back).model_dump_json().encode()
        answer = self._ask(f"{base}/api/sync/1/link/attempts", body, starting=True)
        try:
            started = LinkAttemptStarted.model_validate_json(answer)
        except ValidationError as error:
            raise LinkError("Molnhubbens svar gick inte att läsa.") from error
        opened = f"{base}/api/sync/1/link/attempts/{quote(started.attempt, safe='')}/open"
        if started.address is not None:
            # The cloud's own address on the internet, for the browser: never another kind.
            given = urlsplit(started.address)
            if given.scheme not in ("http", "https") or not given.netloc:
                raise LinkError("Molnhubbens svar gick inte att läsa.")
            opened = started.address
        self.links.keep_attempt(started.attempt, base, started.secret, started.expires)
        return Begun(started.attempt, opened)

    def finish_link(self, attempt: str) -> str:
        """Back from the cloud with a meet chosen: the key, with the attempt's secret. The meet
        the Pi now follows. Raises LinkError."""
        kept = self.links.take_attempt(attempt, datetime.now(UTC))
        if kept is None:
            raise WrongCode("Kopplingen har gått ut. Börja om.")
        base, secret = kept
        body = LinkRedeem(secret=secret).model_dump_json().encode()
        url = f"{base}/api/sync/1/link/attempts/{quote(attempt, safe='')}/redeem"
        return self._linked(base, self._ask(url, body, {409: NotChosen}))

    def _ask(
        self,
        url: str,
        body: bytes,
        refusals: Mapping[int, type[LinkError]] | None = None,
        starting: bool = False,
    ) -> bytes:
        """A call to link the Pi: the answer, or LinkError with why not."""
        try:
            status, answer = self.call("POST", url, self._headers(), body, 15.0)
        except Unreachable as error:
            raise Unanswered("Molnhubben svarar inte på den adressen.") from error
        if status == 426:
            raise LinkError(
                "Molnhubben talar en annan version av synken. Uppdatera den som är äldst."
            )
        if starting and status in (404, 405):
            raise NotYet("Molnhubben kopplar inte med inloggning än. Koppla med en kod.")
        if status not in (200, 201):
            known: dict[int, type[LinkError]] = {403: WrongCode, 429: TooManyTries}
            known.update(refusals or {})
            raise known.get(status, LinkError)(
                _detail(answer) or "Molnhubben sa nej till kopplingen."
            )
        return answer

    def _linked(self, base: str, answer: bytes) -> str:
        """The cloud's Link: the Pi follows the meet with its key, from now."""
        try:
            link = Link.model_validate_json(answer)
        except ValidationError as error:
            raise LinkError("Molnhubbens svar gick inte att läsa.") from error
        self.links.lead(base, link.key, link.meet, link.meet_name, link.hello)
        self._marks.pop(link.meet, None)
        # Linked all the same if the cloud is away now: the synk tries again, and Molnet says so.
        with suppress(Unreachable):
            self.follow(Reach(link.meet, base, link.key), wait=0)
        return link.meet

    def _listed(self, reach: Reach, wait: float) -> VersionList:
        """One authenticated list for both the background poll and a deliberate home move."""
        meet = quote(reach.meet, safe="")
        url = (
            f"{reach.address}/api/sync/1/meets/{meet}/versions"
            f"?known={quote(self._marks.get(reach.meet, ''), safe='')}&wait={wait:g}"
        )
        headers = self._headers(reach.key)
        build = self.hello().build
        if build is not None:
            headers[BUILD_HEADER] = build
        status, answer = self.call("GET", url, headers, None, wait + 15)
        if status in (401, 403, 404):
            raise SyncError("Molnhubben känner inte längre den här Pi:n. Koppla om med en ny kod.")
        if status == 426:
            raise SyncError(
                "Molnhubben talar en annan version av synken. Uppdatera den som är äldst."
            )
        if status != 200:
            raise SyncError(f"Molnhubben svarade med fel {status}.")
        try:
            listed = VersionList.model_validate_json(answer)
        except ValidationError as error:
            raise SyncError("Versionslistan gick inte att läsa.") from error
        if (
            listed.meet != reach.meet
            or any(v.meet != reach.meet for v in listed.versions)
            or (listed.home and listed.home.meet != reach.meet)
        ):
            raise SyncError("Versionslistan hör till en annan träff.")
        self.links.cloud_build(reach.meet, listed.build)
        return listed

    def _receive(self, reach: Reach, listed: VersionList, version: Version) -> bool:
        data = self._bytes(reach, version.number)
        changed = self.versions.receive(
            version, data, publication=listed.publications.get(str(version.number))
        )
        self._attachments(reach, version.number, data)
        return changed

    def prepare_take(self, meet: str) -> VersionList:
        """H35. A long-poll may be behind. Verify the whole history before numbering locally."""
        reach = next((r for r in self.links.reaches() if r.meet == meet), None)
        if reach is None:
            raise LinkError("Pi:n följer inte den träffen.")
        try:
            listed = self._listed(reach, 0)
            for version in listed.versions:
                self._receive(reach, listed, version)
        except Unreachable as error:
            raise LinkError("Molnhubben svarar inte. Försök igen.") from error
        if self.versions.versions(meet) != listed.versions:
            raise SyncError("Hubbarna har olika versioner av träffen. Kontrollera synken.")
        return listed

    def prepare_return(self, owner: Home) -> VersionList:
        """A successful HTTP request alone is not a receipt for all the Pi's work."""
        reach = next((r for r in self.links.reaches() if r.meet == owner.meet), None)
        if reach is None:
            raise LinkError("Pi:n följer inte den träffen.")

        def confirmed() -> VersionList:
            listed = self._listed(reach, 0)
            home = listed.home
            if home is None or home.hub_id != owner.hub_id or home.generation != owner.generation:
                self._home_here(reach, listed)
                raise SyncError("Träffens hem har ändrats. Läs in träffen igen.")
            return listed

        try:
            self._send_versions(reach, confirmed(), datetime.now(UTC))
            return confirmed()
        except Unreachable as error:
            raise LinkError("Molnhubben svarar inte. Försök igen.") from error

    def follow(self, reach: Reach, wait: float = WAIT) -> bool:
        """One round: the meet's versions, waiting up to wait seconds for a change, and the
        versions the Pi does not have. True if anything changed here."""
        now = datetime.now(UTC)
        changed = False
        try:
            listed = self._listed(reach, wait)
            self._contact(reach)
            if self._home_here(reach, listed):
                return self._send_versions(reach, listed, now)
            for version in listed.versions:
                changed |= self._receive(reach, listed, version)
        except Unreachable:
            self._lost()
            self.links.heard(reach.meet, now, "Molnhubben svarar inte.")
            raise
        except SyncError as error:
            self.links.heard(reach.meet, now, str(error))
            return changed
        self._marks[reach.meet] = listed.mark
        self.links.heard(reach.meet, now)
        return changed

    def _home_here(self, reach: Reach, listed: VersionList) -> bool:
        """Is this hub the meet's home (H35)? The cloud's word counts when it has moved the home
        since (Ta tillbaka hem)."""
        if self.homes is None:
            return False
        hello = self.hello()
        mine = self.homes.home(reach.meet, hello.hub_id, hello.hub_name)
        told = listed.home
        if told is not None and (
            told.generation > mine.generation
            or (told.generation == mine.generation and told.hub_id != mine.hub_id)
        ):
            # The cloud is authoritative. The equal-generation case should be impossible after
            # an atomic take, but an upgraded Pi may already carry the old split ownership.
            # A poll can see the new owner before this Pi has received the draft.
            # Only a successful adoption can give it the right to publish.
            if told.hub_id != hello.hub_id:
                self.homes.move(reach.meet, told.hub_id, told.hub_name, told.generation)
            return False
        return mine.here and mine.generation > 0

    def _send_versions(self, reach: Reach, listed: VersionList, now: datetime) -> bool:
        """This hub is the home: the versions it published that the cloud lacks go up, and so
        does a withdrawal. Either side may lack a publication after an upgrade (SYNK-08/10)."""
        assert self.homes is not None
        hello = self.hello()
        generation = self.homes.home(reach.meet, hello.hub_id, hello.hub_name).generation
        there = {v.number: v for v in listed.versions}
        local, publications = self.versions.history(reach.meet)
        changed = False
        for version in local:
            known = there.get(version.number)
            number = str(version.number)
            if known is not None:
                same = (
                    known.meet == version.meet == listed.meet
                    and known.published == version.published
                    and known.checksum == version.checksum
                )
                # The Pi may have taken the home while still on the old software.
                # Recover only the details, not the cloud's version or withdrawal.
                receipt = listed.publications.get(number)
                if same and receipt is not None and number not in publications:
                    try:
                        _, data = self.versions.stored(reach.meet, version.number)
                        changed |= self.versions.receive(version, data, publication=receipt)
                    except SyncError as error:
                        self.links.heard(reach.meet, now, str(error))
                        return changed
                # An older cloud omits the whole field and cannot keep the details.
                missing_there = (
                    same
                    and "publications" in listed.model_fields_set
                    and number in publications
                    and receipt is None
                )
                withdraw = known.withdrawn is None and version.withdrawn is not None
                if not (missing_there or withdraw):
                    continue
            try:
                _, data = self.versions.stored(reach.meet, version.number)
                package = self.versions.package(reach.meet, version.number)
                papers = originals.pack(self.files, reach.meet, package)
            except SyncError as error:
                self.links.heard(reach.meet, now, str(error))
                return changed
            body = SentVersion(
                generation=generation,
                version=version,
                publication=publications.get(number),
                package=data.decode(),
                originals=papers,
            )
            status, answer = self.call(
                "POST",
                f"{reach.address}/api/sync/1/meets/{quote(reach.meet, safe='')}/versions",
                self._headers(reach.key),
                body.model_dump_json().encode(),
                60.0,
            )
            if status != 200:
                problem = _detail(answer) or f"Molnhubben tog inte emot versionen ({status})."
                self.links.heard(reach.meet, now, problem)
                return changed
            changed = True
        if changed:
            self._marks.pop(reach.meet, None)  # ask for the updated list at once
        else:
            self._marks[reach.meet] = listed.mark
        self.links.heard(reach.meet, now)
        return changed

    def nudge(self, meet: str) -> None:
        """A version was published or withdrawn here: one round at once, in the background, so
        that the cloud has it within a second rather than after the long-poll."""
        reach = next((r for r in self.links.reaches() if r.meet == meet), None)
        if reach is not None:
            Thread(target=self._quietly, args=(reach,), name="synk-nu", daemon=True).start()

    def _quietly(self, reach: Reach) -> None:
        try:
            self.follow(reach, wait=0)
        except Exception:
            LOGGER.exception("Versionen kunde inte skickas till molnet")

    def send(
        self, meet: str, path: str, body: bytes, *, timeout: float = 120.0
    ) -> tuple[int, bytes]:
        """A call to the cloud about a meet the Pi follows, with its key. Raises LinkError."""
        reach = next((r for r in self.links.reaches() if r.meet == meet), None)
        if reach is None:
            raise LinkError("Pi:n följer inte den träffen.")
        try:
            return self.call(
                "POST", f"{reach.address}{path}", self._headers(reach.key), body, timeout
            )
        except Unreachable as error:
            raise LinkError("Molnhubben svarar inte.") from error

    def _attachments(self, reach: Reach, number: int, data: bytes) -> None:
        """The files the version carries beside its package, such as CAD's assembly with the
        modules the meet uses (CAD-12): fetched once, and kept only if they match their
        checksums, so that the meet has them without the cloud. Raises SyncError."""
        if self.files is None or (reach.meet, number) in self._complete:
            return
        try:
            package = MeetPackage.model_validate_json(data)
        except ValidationError:
            return
        meet = quote(reach.meet, safe="")
        for duty, digest in originals.expected(reach.meet, package).items():
            if self.files.original(reach.meet, duty, digest) is not None:
                continue
            status, body = self.call(
                "GET",
                f"{reach.address}/api/sync/1/meets/{meet}/versions/{number}/originals/"
                f"{quote(duty, safe='')}",
                self._headers(reach.key),
                None,
                60.0,
            )
            if status != 200:
                raise SyncError(f"Köruppdragets original gick inte att hämta ({status}).")
            originals.keep(self.files, reach.meet, duty, digest, body)
        for attachment in package.attachments:
            if self.files.file(attachment.sha256) is not None:
                continue
            status, body = self.call(
                "GET",
                f"{reach.address}/api/sync/1/meets/{meet}/files/{attachment.sha256}",
                self._headers(reach.key),
                None,
                60.0,
            )
            if status != 200 or hashlib.sha256(body).hexdigest() != attachment.sha256:
                raise SyncError(f"Filen {attachment.filename} gick inte att hämta ({status}).")
            self.files.keep_file(body, attachment.media_type)
        self._complete.add((reach.meet, number))

    def _bytes(self, reach: Reach, number: int) -> bytes:
        """The version's bytes: kept here already, or fetched from the cloud."""
        try:
            return self.versions.stored(reach.meet, number)[1]
        except SyncError:
            pass
        meet = quote(reach.meet, safe="")
        status, data = self.call(
            "GET",
            f"{reach.address}/api/sync/1/meets/{meet}/versions/{number}",
            self._headers(reach.key),
            None,
            60.0,
        )
        if status != 200:
            raise SyncError(f"Version {number} gick inte att hämta ({status}).")
        return data

    # --- Under träffen: Pi:n leder och molnet följer (SYNK-04, DRIFT-12) ---------------------

    def push(self) -> int | None:
        """The run this hub leads, if its meet is followed from the cloud: the drift events the
        cloud does not have, in order, from its acknowledgement. The cloud's last seq, or None
        when there is no such run."""
        led = self.runs.leading() if self.runs else None
        reach = next((r for r in self.links.reaches() if led and r.meet == led.meet), None)
        if led is None or reach is None or self.runs is None:
            return None
        ack = self._acks.get(led.run)
        while True:
            sent = [] if ack is None else self.runs.events_after(led.run, ack)[:BATCH]
            body = RunEvents(version=led.version, package=led.package, run=led.run, events=sent)
            now = datetime.now(UTC)
            status, answer = self.call(
                "POST",
                f"{reach.address}/api/sync/1/meets/{quote(led.meet, safe='')}/runs",
                self._headers(reach.key),
                body.model_dump_json().encode(),
                30.0,
            )
            if status == 410:
                return self._give_way(reach, led, now)
            if status != 200:
                self.links.heard(
                    led.meet, now, _detail(answer) or f"Molnhubben tog inte emot läget ({status})."
                )
                return ack
            self._contact(reach)
            got = RunAck.model_validate_json(answer)
            self.links.keep_answers(led.meet, got.answers)
            self.links.heard(led.meet, now)
            caught_up = ack is not None and len(sent) < BATCH
            ack = self._acks[led.run] = got.ack
            if caught_up:
                return ack

    def _feed(self, reach: Reach, run: Leading, after: int) -> RunFeed | None:
        status, answer = self.call(
            "GET",
            f"{reach.address}/api/sync/1/meets/{quote(run.meet, safe='')}/runs/"
            f"{quote(run.run, safe='')}/events?version={run.version}&after={after}",
            self._headers(reach.key),
            None,
            30.0,
        )
        return RunFeed.model_validate_json(answer) if status == 200 else None

    def _give_way(self, reach: Reach, led: Leading, now: datetime) -> int | None:
        """The cloud took over (H9): this hub follows from here. What it did after the cloud's
        last word is set aside, never applied (SYNK-14)."""
        assert self.runs is not None
        feed = self._feed(reach, led, 0)
        if feed is None:
            return None
        aside = self.runs.give_way(led.run, feed.leader, feed.events)
        self._pulled[led.run] = max((e.seq for e in feed.events), default=0)
        told = f"{feed.leader} tog över träffen."
        if aside:
            told += f" {aside} händelser härifrån efter övertaget är satta åt sidan."
        self.links.heard(led.meet, now, told)
        return self._pulled[led.run]

    def pull(self) -> int | None:
        """The run this hub follows after another took over: the leader's new events (H9)."""
        run = self.runs.following() if self.runs else None
        reach = next((r for r in self.links.reaches() if run and r.meet == run.meet), None)
        if run is None or reach is None or self.runs is None:
            return None
        after = self._pulled.get(run.run)
        if after is None:
            mine = self.runs.events_after(run.run, 0)
            after = mine[-1].seq if mine else 0
        feed = self._feed(reach, run, after)
        if feed is None:
            return after
        self._pulled[run.run] = self.runs.receive(run.run, feed.leader, feed.events)
        return self._pulled[run.run]

    # --- Reläet: phones and the cloud's TKL outside the meet's network (SYNK-11) -------------

    def relay(self, reach: Reach, wait: float = WAIT) -> int:
        """Fetch the calls the cloud keeps for this hub, with long-poll, and answer each in a
        thread of its own: a revision may wait for a change. How many came."""
        meet = quote(reach.meet, safe="")
        maps = "&driver_maps=true" if self.driver_map is not None else ""
        status, data = self.call(
            "GET",
            f"{reach.address}/api/sync/1/meets/{meet}/relay?wait={wait:g}{maps}",
            self._headers(reach.key),
            None,
            wait + 15.0,
        )
        if status != 200:
            raise Unreachable()
        calls = RelayCalls.model_validate_json(data).calls
        for call in calls:
            # A slow request on the Pi can outlive the cloud's short map timeout. Also
            # protect stations during mixed upgrades. Never block this reader sending
            # busy replies for optional photos. Unserved map calls expire in the cloud.
            picture = call.kind == RelayKind.DRIVER_MAP
            if picture and not self._maps.acquire(blocking=False):
                continue
            if not self._serving.acquire(blocking=False):
                if picture:
                    self._maps.release()
                    continue
                busy = RelayAnswer(id=call.id, status=429, detail="Hubben har för mycket att göra.")
                self._answer(reach, busy)
                continue
            try:
                Thread(target=self._serve, args=(reach, call), daemon=True).start()
            except RuntimeError:
                self._release(call)
                raise
        return len(calls)

    def _release(self, call: RelayCall) -> None:
        self._serving.release()
        if call.kind == RelayKind.DRIVER_MAP:
            self._maps.release()

    def _serve(self, reach: Reach, call: RelayCall) -> None:
        try:
            if call.kind == RelayKind.DRIVER_MAP:
                answer = self._map_answer(reach, call)
            elif self.station is None:
                answer = RelayAnswer(id=call.id, status=404, detail="Hubben tar inte emot anrop.")
            else:
                answer = self.station(call)
            self._answer(reach, answer)
        except Unreachable:
            pass  # the client is told by the cloud that no answer came
        except Exception:
            LOGGER.exception("Ett anrop genom reläet kunde inte besvaras")
        finally:
            self._release(call)

    def _map_answer(self, reach: Reach, call: RelayCall) -> RelayAnswer:
        hidden = RelayAnswer(id=call.id, status=404)
        if (
            self.driver_map is None
            or call.map_read is None
            or call.map_read.meet != reach.meet
            or reach not in self.links.reaches()
        ):
            return hidden
        answer = self.driver_map(call)
        return answer if reach in self.links.reaches() else hidden

    def _answer(self, reach: Reach, answer: RelayAnswer) -> None:
        self.call(
            "POST",
            f"{reach.address}/api/sync/1/meets/{quote(reach.meet, safe='')}/relay",
            self._headers(reach.key),
            answer.model_dump_json().encode(),
            30.0,
        )

    # --- In the background -------------------------------------------------------------------

    def run(self, stop: Event, wait: float = WAIT) -> None:
        """Follow every meet the Pi is linked to, one thread each, and send the run it leads,
        until stop."""
        threads: dict[str, Thread] = {}
        relaying: dict[str, Thread] = {}
        pushing = Thread(target=self._push_loop, args=(stop,), name="synk-upp", daemon=True)
        pushing.start()
        while not stop.is_set():
            for reach in self.links.reaches():
                if reach.meet not in threads or not threads[reach.meet].is_alive():
                    thread = Thread(
                        target=self._follow_meet,
                        args=(reach.meet, stop, wait),
                        name=f"synk-{reach.meet}",
                        daemon=True,
                    )
                    threads[reach.meet] = thread
                    thread.start()
                # One relay per cloud. Map requests require the active meet's key.
                if reach.address not in relaying or not relaying[reach.address].is_alive():
                    thread = Thread(
                        target=self._relay_loop,
                        args=(reach.address, stop, wait),
                        name="synk-relä",
                        daemon=True,
                    )
                    relaying[reach.address] = thread
                    thread.start()
            stop.wait(2.0)

    def _relay_loop(self, address: str, stop: Event, wait: float) -> None:
        tries = 0
        while not stop.is_set():
            reaches = [r for r in self.links.reaches() if r.address == address]
            if not reaches:
                return  # Koppla bort
            try:
                reach = reaches[0]
                if len(reaches) > 1 and self.runs is not None and self.driver_map is not None:
                    led = self.runs.leading()
                    if led is not None:
                        reach = next((r for r in reaches if r.meet == led.meet), reach)
                self.relay(reach, wait)
                tries = 0
            except Unreachable:
                stop.wait(RETRY[min(tries, len(RETRY) - 1)])
                tries += 1
            except Exception:
                LOGGER.exception("Reläet kunde inte hämta sina anrop")
                stop.wait(RETRY[-1])

    def _push_loop(self, stop: Event) -> None:
        tries = 0
        while not stop.wait(PUSH if tries == 0 else RETRY[min(tries, len(RETRY)) - 1]):
            try:
                self.push()
                self.pull()
                tries = 0
            except Unreachable:
                self._lost()
                tries += 1
            except Exception:
                LOGGER.exception("Läget kunde inte skickas till molnet")
                tries = len(RETRY)

    def _follow_meet(self, meet: str, stop: Event, wait: float) -> None:
        tries = 0
        while not stop.is_set():
            reach = next((r for r in self.links.reaches() if r.meet == meet), None)
            if reach is None:
                return  # Koppla bort
            try:
                # After a break the first round does not wait: the Pi knows at once that it
                # has contact again.
                self.follow(reach, 0 if tries else wait)
                tries = 0
            except Unreachable:
                stop.wait(RETRY[min(tries, len(RETRY) - 1)])
                tries += 1
            except Exception:
                LOGGER.exception("Synken av träffen kunde inte ta sitt steg")
                stop.wait(RETRY[-1])
