"""The person's data in CAD, for TrainMeet ID (KONTO-31, ID7, ID13).

Only ID's own API calls this (cad/app.py checks its token). export gives the person's modules and
assemblies for the file they fetch before removing the account. remove takes away what the
removed owners had, the person and the clubs that went with the account:

- their modules and assemblies, with every version, the history, the photos and the drawings;
- the person's logins, phones, AnyRail files and consents;
- the person's name on what stays: a club's module, where the club has members left (ID13).

The rows are marked and the names taken off in one transaction, so nobody sees any of it after
ID has its answer. clean then deletes the files and the rows, and does it again now and then
until nothing is left: the store may be down for a while. A module that someone else's assembly
has pinned keeps the pinned version's shape there, as when an owner removes a module, but
without its name, number, photos and history, and goes when no assembly holds it.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any, Final
from uuid import UUID

from psycopg import Connection
from psycopg.rows import DictRow

from cad.assemblies import Assemblies
from cad.db import Database
from cad.drawings import Drawings
from cad.library import Modules
from cad.photos import KEPT, Photos
from contracts.cad import CadExport, ExportedAssembly, ExportedModule

LOGGER = logging.getLogger("cad.accounts")

NOBODY: Final = "Borttaget konto"
"""Instead of the name on what a club keeps."""

NAMELESS: Final = "Borttagen modul"


class Accounts:
    def __init__(
        self,
        db: Database,
        modules: Modules,
        assemblies: Assemblies,
        photos: Photos,
        drawings: Drawings,
    ) -> None:
        self.db = db
        self.modules = modules
        self.assemblies = assemblies
        self.photos = photos
        self.drawings = drawings

    # --- The person's file ----------------------------------------------------------------------

    def export(self, person: UUID) -> CadExport:
        with self.db.transaction() as conn:
            files = conn.execute(
                "SELECT name FROM anyrail_import WHERE person_id = %s ORDER BY created_at",
                (person,),
            ).fetchall()
            return CadExport(
                owner=person,
                modules=self._modules(conn, person),
                assemblies=self._assemblies(conn, person),
                anyrail_files=[row["name"] for row in files],
            )

    def _modules(self, conn: Connection[DictRow], person: UUID) -> list[ExportedModule]:
        rows = self.modules.newest_of(conn, person)
        known = self.modules._profiles_for(conn, [row["gables"] for row in rows])
        photos = conn.execute(
            f"SELECT j.module_id, count(*) AS photos FROM photo_file f JOIN photo_job j "
            f"ON j.id = f.job_id WHERE f.kind = 'measure' AND {KEPT} "
            "AND j.module_id = ANY(%s) GROUP BY j.module_id",
            ([row["id"] for row in rows],),
        ).fetchall()
        counted = {row["module_id"]: int(row["photos"]) for row in photos}
        return [
            ExportedModule(
                **self.modules._brief(row, known).model_dump(),
                positions=row["gables"],
                versions=int(row["latest"]),
                approved_version=row["approved_version"],
                photos=counted.get(row["id"], 0),
                created_at=row["created_at"],
            )
            for row in rows
        ]

    @staticmethod
    def _assemblies(conn: Connection[DictRow], person: UUID) -> list[ExportedAssembly]:
        rows = conn.execute(
            "SELECT id, name, scale, modules, joints, created_at, changed_at FROM assembly "
            "WHERE owner_id = %s AND removed_at IS NULL ORDER BY lower(name), id",
            (person,),
        ).fetchall()
        return [ExportedAssembly.model_validate(dict(row)) for row in rows]

    # --- The account is removed -----------------------------------------------------------------

    def remove(self, owners: Sequence[UUID]) -> int:
        """How many of the owners CAD had something of. ID may say it again: then it is 0."""
        ids = list(owners)
        with self.db.transaction() as conn:
            had = conn.execute(
                "SELECT count(*) AS n FROM unnest(%(ids)s::uuid[]) AS o(id) WHERE "
                "EXISTS (SELECT 1 FROM person WHERE id = o.id) OR "
                "EXISTS (SELECT 1 FROM module WHERE owner_id = o.id AND removed_at IS NULL) OR "
                "EXISTS (SELECT 1 FROM assembly WHERE owner_id = o.id)",
                {"ids": ids},
            ).fetchone()
            conn.execute(
                "INSERT INTO removed_owner (id) SELECT unnest(%s::uuid[]) ON CONFLICT DO NOTHING",
                (ids,),
            )
            self._take_the_names_off(conn, ids)
            modules = self._mark(conn, ids)
        for module in modules:
            self.modules.access.forget(module)
        return int(had["n"]) if had else 0

    @staticmethod
    def _take_the_names_off(conn: Connection[DictRow], ids: list[UUID]) -> None:
        """What a club keeps says Borttaget konto. Some rows have only the name, not the id;
        there a name that someone else in CAD has too is left."""
        given = {"ids": ids, "nobody": NOBODY}
        conn.execute(
            "UPDATE module_version SET saved_by_name = %(nobody)s WHERE saved_by = ANY(%(ids)s)",
            given,
        )
        conn.execute(
            "UPDATE photo_job SET person_name = %(nobody)s WHERE person_id = ANY(%(ids)s)", given
        )
        names = [
            row["name"]
            for row in conn.execute(
                "SELECT p.name FROM person p WHERE p.id = ANY(%(ids)s) AND NOT EXISTS "
                "(SELECT 1 FROM person o WHERE o.name = p.name AND o.id <> ALL(%(ids)s))",
                given,
            ).fetchall()
        ]
        for table, column in (
            ("module_version", "approved_by_name"),
            ("module_event", "by_name"),
            ("assembly", "changed_by_name"),
        ):
            conn.execute(
                f"UPDATE {table} SET {column} = %s WHERE {column} = ANY(%s)", (NOBODY, names)
            )

    @staticmethod
    def _mark(conn: Connection[DictRow], ids: list[UUID]) -> list[UUID]:
        """Out of sight at once: the modules, the assemblies and the login. The files' rows stay
        until the files are gone."""
        rows = conn.execute(
            "UPDATE module SET removed_at = coalesce(removed_at, now()), owner_name = %s, "
            "visibility = 'me', club_id = NULL, club_name = NULL WHERE owner_id = ANY(%s) "
            "RETURNING id",
            (NOBODY, ids),
        ).fetchall()
        modules = [row["id"] for row in rows]
        # A module shown to a club that is gone is its owner's alone again.
        conn.execute(
            "UPDATE module SET visibility = 'me', club_id = NULL, club_name = NULL "
            "WHERE club_id = ANY(%s)",
            (ids,),
        )
        conn.execute(
            "UPDATE photo_job SET state = 'failed', message = NULL WHERE module_id = ANY(%s) "
            "AND state IN ('corners', 'queued', 'running')",
            (modules,),
        )
        conn.execute(
            "DELETE FROM station_use WHERE person = ANY(%(ids)s) OR (source_kind = 'module' AND "
            "source_id = ANY(%(modules)s)) OR (source_kind = 'assembly' AND source_id IN "
            "(SELECT id FROM assembly WHERE owner_id = ANY(%(ids)s)))",
            {"ids": ids, "modules": modules},
        )
        conn.execute("DELETE FROM assembly WHERE owner_id = ANY(%s)", (ids,))
        conn.execute(
            "UPDATE drawing_job SET person_name = %s, message = NULL, state = CASE WHEN state "
            "IN ('waiting', 'queued', 'running') THEN 'failed' ELSE state END "
            "WHERE person_id = ANY(%s)",
            (NOBODY, ids),
        )
        conn.execute(
            "UPDATE drawing_file f SET until = now() FROM drawing_job j WHERE j.id = f.job_id "
            "AND j.person_id = ANY(%s) AND f.removed_at IS NULL",
            (ids,),
        )
        conn.execute(
            "UPDATE gable_profile SET owner_name = %s WHERE owner_id = ANY(%s)", (NOBODY, ids)
        )
        conn.execute("DELETE FROM privacy_event WHERE person_id = ANY(%s)", (ids,))
        # With the logins, the phones and the AnyRail files (ON DELETE CASCADE).
        conn.execute("DELETE FROM person WHERE id = ANY(%s)", (ids,))
        return modules

    # --- Until nothing is left --------------------------------------------------------------------

    def clean(self) -> None:
        """The files, and then the rows whose files are gone."""
        self.photos.sweep()
        self.drawings.sweep()
        self.clean_rows()

    def clean_rows(self) -> None:
        with self.db.transaction() as conn:
            if conn.execute("SELECT 1 FROM removed_owner LIMIT 1").fetchone() is None:
                return
            conn.execute(
                "DELETE FROM drawing_job j USING removed_owner r WHERE j.person_id = r.id "
                "AND NOT EXISTS "
                "(SELECT 1 FROM drawing_file f WHERE f.job_id = j.id AND f.removed_at IS NULL)"
            )
            conn.execute(
                "DELETE FROM photo_job j USING module m, removed_owner r WHERE j.module_id = m.id "
                "AND m.owner_id = r.id AND NOT EXISTS "
                "(SELECT 1 FROM photo_file f WHERE f.job_id = j.id AND f.removed_at IS NULL)"
            )
            conn.execute(
                "DELETE FROM module m USING removed_owner r WHERE m.owner_id = r.id AND NOT EXISTS "
                "(SELECT 1 FROM assembly_module a WHERE a.module_id = m.id) AND NOT EXISTS "
                "(SELECT 1 FROM photo_job j WHERE j.module_id = m.id)"
            )
            self._only_the_outline(conn)
            conn.execute(
                "DELETE FROM gable_profile g USING removed_owner r WHERE g.owner_id = r.id AND NOT "
                "EXISTS (SELECT 1 FROM module_version v WHERE v.gables @> "
                "jsonb_build_array(jsonb_build_object('profile', g.id)))"
            )
            conn.execute(
                "DELETE FROM removed_owner r WHERE NOT EXISTS "
                "(SELECT 1 FROM module WHERE owner_id = r.id) AND NOT EXISTS "
                "(SELECT 1 FROM drawing_job WHERE person_id = r.id) AND NOT EXISTS "
                "(SELECT 1 FROM gable_profile WHERE owner_id = r.id)"
            )

    @staticmethod
    def _only_the_outline(conn: Connection[DictRow]) -> None:
        """The modules other people's assemblies have pinned: the pinned versions' shape, no
        name, no history and no landscape."""
        left: list[dict[str, Any]] = conn.execute(
            "SELECT m.id FROM module m JOIN removed_owner r ON r.id = m.owner_id"
        ).fetchall()
        ids = [row["id"] for row in left]
        if not ids:
            return
        conn.execute(
            "DELETE FROM module_version v WHERE v.module_id = ANY(%s) AND NOT EXISTS (SELECT 1 "
            "FROM assembly_module a WHERE a.module_id = v.module_id AND a.version = v.version)",
            (ids,),
        )
        conn.execute("DELETE FROM module_landscape WHERE module_id = ANY(%s)", (ids,))
        conn.execute("DELETE FROM module_event WHERE module_id = ANY(%s)", (ids,))
        conn.execute(
            "UPDATE module_version SET name = %s, saved_by_name = %s, approved_by_name = CASE "
            "WHEN approved_by_name IS NULL THEN NULL ELSE %s END WHERE module_id = ANY(%s)",
            (NAMELESS, NOBODY, NOBODY, ids),
        )
