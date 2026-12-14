"""An operation in Drift belongs to the run the dispatcher saw, even across a slow check."""

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Annotated

from fastapi import Header, HTTPException

from contracts.reasons import Reason
from drift.engine import Refused
from drift.store import MissingRun, PreviewStore
from hub.hubben import session_of
from hub.local import LocalLogin
from hub.rights import NOT_LOGGED_IN, Rights
from hub.running import Running, run_key

RunHeader = Annotated[str | None, Header(alias="X-TrainMeet-Run")]
CHANGED = "Körningen har ändrats. Granska den nya körningen och välj på nytt."


@contextmanager
def selected_run(running: Running, run_id: str, expected: str | None) -> Iterator[PreviewStore]:
    """Only after authorisation. Hold the selection lock for local operations only."""
    if expected is not None and expected != run_key(run_id):
        raise HTTPException(412, CHANGED)
    try:
        with running.selected(run_id) as store:
            yield store
    except Refused as error:
        if error.reason == Reason.STALE_MEET_CONTEXT:
            raise HTTPException(412, CHANGED) from error
        raise


@contextmanager
def leading_run(
    running: Running,
    login: LocalLogin,
    rights: Rights,
    service: str,
    session: str | None,
    authorization: str | None,
    expected: str | None,
) -> Iterator[tuple[PreviewStore, str]]:
    """Only the leader configures the clock or Tellurian. Read the run and its
    ID permissions from the same store. Do not lock while consulting ID.
    """
    token = session_of(session, authorization)
    if login.role(token) is None:
        raise HTTPException(401, NOT_LOGGED_IN)
    unavailable = f"{service} ställs in i hubben som leder träffen som kör."
    try:
        store = running.store
        run_id = store.current()
    except MissingRun as error:
        raise HTTPException(409, unavailable) from error
    if store.leader(run_id) is not None:
        raise HTTPException(409, unavailable)
    rights.require_runner(token, run_id, store.package.meet.id_meet)
    with selected_run(running, run_id, expected) as current:
        if current.leader(run_id) is not None:
            raise HTTPException(409, unavailable)
        yield current, run_id
