"""Ett borttaget konto på träffens Pi (KONTO-31, SYNK-12, #345).

ID tells the cloud hub at once when someone removes their account (hub/account.py). A meet's Pi
may be without internet then, and nothing calls the Pi (SYNK-13), so the Pi asks: when contact
with its cloud returns, before anything else counts it as contact (synk/follower.py), and then
every five minutes. The cloud asks ID which of the people have no account any more, and the Pi
forgets them: the sessions and the roles end, their driver leaves the meet and the profile goes,
and a ticket still in a browser no longer lets them in, with or without internet.

Until then the Pi cannot know, and the ticket holds, as for a role taken back (KONTO-37). A
cloud or an ID that does not answer says nothing, and the Pi asks again.

What is kept is only a hash of the person's id in ID, until the last ticket has run out. The
phones, the TMBoxes and TKL have keys of their own to the meet and belong to no account; the
dispatcher takes them away under Klienter.
"""

from __future__ import annotations

import json
import logging
from typing import Final
from urllib.parse import quote
from uuid import UUID

from contracts.sync import HEADER, PROTOCOL, PiPeopleAsk, PiPeopleGone
from drift.store import PreviewStore
from hub.local import LocalLogin
from hub.running import Running
from synk.follower import Call
from synk.link import Reach

LOGGER = logging.getLogger("hub.id")

AT_ONCE: Final = 500
"""People in one question, as the contract allows."""


class PiAccounts:
    def __init__(
        self, login: LocalLogin, running: Running, preview: PreviewStore, call: Call
    ) -> None:
        self.login = login
        self.running = running
        self.preview = preview
        self.call = call

    def __call__(self, reach: Reach) -> bool:
        """Asks about everyone the Pi holds something about. True when the cloud and ID
        answered. Raises Unreachable."""
        keys = self.login.id_keys()
        people = sorted(self._people()) if keys else []
        if not keys or not people:
            return True
        names = [str(key["kid"]) for key in json.loads(keys).get("keys", []) if "kid" in key]
        headers = {"Content-Type": "application/json", HEADER: PROTOCOL}
        headers["Authorization"] = f"Bearer {reach.key}"
        url = f"{reach.address}/api/sync/1/meets/{quote(reach.meet, safe='')}/id-people"
        for start in range(0, len(people), AT_ONCE):
            asked = PiPeopleAsk(keys=names, people=people[start : start + AT_ONCE])
            body = asked.model_dump_json().encode()
            status, answer = self.call("POST", url, headers, body, 5.0)
            if status in (404, 405):
                return True  # a cloud from before the question, or without ID
            if status != 200:
                LOGGER.warning("Molnhubben svarade %s på vilka konton som är borta.", status)
                return False
            for person in PiPeopleGone.model_validate_json(answer).gone:
                self.forget(str(person))
        return True

    def forget(self, person: str) -> None:
        """The account is gone in ID. The block first: if the Pi stops halfway, the rest is
        still there to be asked about again."""
        with self.login.identity_guard:
            self.login.block_person(person)
            for store in [self.preview, *self.running.linked_stores(person)]:
                store.remove_linked_drivers(person)

    def _people(self) -> set[UUID]:
        held = self.login.people() | self.preview.linked_people() | self.running.linked_people()
        return {UUID(person) for person in held}
