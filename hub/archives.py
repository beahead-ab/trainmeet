"""Completed hub runs (F27). Never open a writable store or resume an old clock."""

from __future__ import annotations

import hashlib
import sqlite3
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response

from contracts import drift
from contracts.common import Id, Text
from contracts.meet import MeetPackage
from drift.engine import Drift, now_utc
from drift.now import now
from drift.run_packages import RunPackages
from drift.store import PreviewStore
from hub.hubben import Authorization, SessionCookie, session_of
from hub.id_roles import PLANS
from hub.local import ADMIN, PERSON
from hub.rights import NOT_LOGGED_IN, Rights
from hub.running import PROVBANAN, NeedsNewerHub, Running, UnknownMeet


@dataclass(frozen=True)
class Saved:
    item: drift.ArchivedRun
    path: Path
    run: str
    package: MeetPackage
    checksum: str
    version: int


def _open(path: Path) -> sqlite3.Connection:
    # Even if the file disappears between listing and opening, never create it.
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    db.execute("BEGIN")
    return db


def _saved(running: Running, may: Rights, token: str | None, key: str | None = None) -> list[Saved]:
    """Only PIN or a planner of this ID meet. No inherited role from the live run."""
    if may.login.role(token) not in (ADMIN, PERSON):
        raise HTTPException(401, NOT_LOGGED_IN)
    checked: dict[UUID | None, bool] = {}
    # One ID request for the picker, regardless of how many meetings are saved.
    # On a Pi the per-meet check uses the signed ticket instead.
    grants = may.roles_by_meet(token) if key is None and may.roles is not None else None
    found: list[Saved] = []
    for path, meet, version in running.saved_files():
        try:
            package, checksum = running._package(meet, version)
            linked = package.meet.id_meet
            if grants is not None and not (grants.get(str(linked), set()) & PLANS):
                continue
            if key is None and grants is None and linked not in checked:
                checked[linked] = may.may_plan(token, linked)
            if key is None and grants is None and not checked[linked]:
                continue
            packages = RunPackages(package, checksum, preview=meet == PROVBANAN, version=version)
            with closing(_open(path)) as db:
                rows = db.execute(
                    "SELECT id, package FROM preview_run WHERE expires>? ORDER BY rowid DESC",
                    (now_utc().timestamp(),),
                ).fetchall()
                if running.selected_version() == (meet, version):
                    rows = rows[1:]  # The latest one in the selected file is live.
                for run, stored_key in rows:
                    if stored_key not in packages.by_key:
                        continue
                    original = packages.by_key[stored_key]
                    identifier = hashlib.sha256(f"{meet}/{version}/{run}".encode()).hexdigest()
                    if key is not None and key != identifier:
                        continue
                    if key is not None and not may.may_plan(token, linked):
                        return []
                    # Two indexed reads even when a run contains a million events.
                    start, end = db.execute(
                        "SELECT (SELECT body FROM preview_event WHERE run_id=? AND seq=1), "
                        "(SELECT body FROM preview_event WHERE run_id=? ORDER BY seq DESC LIMIT 1)",
                        (run, run),
                    ).fetchone()
                    if not start or not end:
                        continue
                    first = drift.DriftEvent.model_validate_json(start)
                    last = drift.DriftEvent.model_validate_json(end)
                    if first.seq != 1 or first.meet_id != meet or last.meet_id != meet:
                        continue
                    # The switch event itself still carries the preceding version.
                    final = last.version
                    if last.kind == drift.EventKind.VERSION_SWITCHED:
                        final = drift.VersionSwitch.model_validate(last.data).version
                    current = original
                    if final != version:
                        current, _ = running._package(meet, final)
                    if current.meet.id_meet != linked:
                        continue
                    item = drift.ArchivedRun(
                        key=identifier,
                        meet_id=meet,
                        name=current.meet.name,
                        version=final,
                        started=first.wall_time,
                    )
                    found.append(Saved(item, path, run, original, stored_key, version))
                    if key is not None:
                        return found
        except (sqlite3.Error, UnknownMeet, NeedsNewerHub, ValueError):
            # A missing package or unreadable older file never falls back to the current plan.
            continue
    return sorted(found, key=lambda row: row.item.started, reverse=True)


def _refusals(
    db: sqlite3.Connection, run: str, place: str | None, number: str | None
) -> list[drift.Refusal]:
    columns = {row[1] for row in db.execute("PRAGMA table_info(drift_refusal)")}
    if not columns:
        return []
    second = "model_second" if "model_second" in columns else "NULL"
    train = "train_number" if "train_number" in columns else "NULL"
    return [
        drift.Refusal(
            wall_time=datetime.fromtimestamp(at, UTC),
            model_time=model,
            model_second=sec,
            client_id=client,
            place=where,
            train_number=named,
            what=what,
            reason=reason,
            message=message,
        )
        for at, model, sec, client, where, what, reason, message, named in db.execute(
            f"SELECT at, model_time, {second}, client_id, place, what, reason, message, {train} "
            "FROM drift_refusal WHERE run_id=? ORDER BY at DESC, rowid DESC",
            (run,),
        )
        if (not place or place == where) and (not number or number == named)
    ]


def _read(
    running: Running, saved: Saved, place: str | None, number: str | None
) -> drift.ArchivedLog:
    with closing(_open(saved.path)) as db:
        if not db.execute(
            "SELECT 1 FROM preview_run WHERE id=? AND package=? AND expires>?",
            (saved.run, saved.checksum, now_utc().timestamp()),
        ).fetchone():
            raise LookupError()
        history = [
            drift.DriftEvent.model_validate_json(body)
            for (body,) in db.execute(
                "SELECT body FROM preview_event WHERE run_id=? ORDER BY seq", (saved.run,)
            )
        ]
        if not history or any(e.meet_id != saved.item.meet_id for e in history):
            raise LookupError()
        refusals = _refusals(db, saved.run, place, number)
    at = history[-1].wall_time
    plan = Drift(
        saved.package,
        history,
        now=at,
        version=saved.version,
        packages=running._versions(saved.item.meet_id),
    )
    if plan.package.meet.id_meet != saved.package.meet.id_meet:
        raise LookupError()
    rows = [e for e in reversed(history) if PreviewStore.matches_log(plan, e, place, None, number)]
    context = now(plan, at).model_copy(update={"jump": None})
    return drift.ArchivedLog(run=saved.item, context=context, events=rows, refusals=refusals)


def archives(running: Running, may: Rights) -> APIRouter:
    routes = APIRouter()

    @routes.get("/archives")
    def index(
        response: Response, session: SessionCookie = None, authorization: Authorization = None
    ) -> list[drift.ArchivedRun]:
        response.headers["Cache-Control"] = "no-store"
        return [s.item for s in _saved(running, may, session_of(session, authorization))]

    @routes.get("/archives/{key}")
    def read(
        key: Id,
        response: Response,
        place: Id | None = None,
        number: Text | None = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> drift.ArchivedLog:
        response.headers["Cache-Control"] = "no-store"
        token = session_of(session, authorization)
        missing = "Körningen är borttagen eller så saknar du behörighet."
        saved = _saved(running, may, token, key)
        if not saved:
            raise HTTPException(404, missing)
        try:
            result = _read(running, saved[0], place, number)
        except (sqlite3.Error, LookupError, ValueError) as error:
            raise HTTPException(404, missing) from error
        # A long export can outlive a role assignment or even the run itself.
        if not _saved(running, may, token, key):
            raise HTTPException(404, missing)
        return result

    return routes
