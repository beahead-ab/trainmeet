"""W27. Change only saved links to the same hosted hub, never a new partner."""

import re
import sqlite3
import sys
from contextlib import closing

OLD = "https://test.hub.trainmeet.app"
NEW = "https://hub.trainmeet.se"


def target(url: str | None) -> str | None:
    if url and url.startswith(OLD):
        path = url[len(OLD) :]
        # TKL's relay shape (tkl.app.RELAY_PATH). Do not rewrite arbitrary paths.
        if not path or re.fullmatch(r"/relay/[A-Za-z0-9][A-Za-z0-9._:-]{0,79}", path):
            return NEW + path
    return url


def migrate(service: str, path: str) -> None:
    with closing(sqlite3.connect(f"file:{path}?mode=rw", uri=True, timeout=15)) as db, db:
        if service == "pi":
            db.execute("UPDATE sync_leader SET address=? WHERE address=?", (NEW, OLD))
        elif service == "tkl":
            db.create_function("new_target", 1, target)
            db.execute(
                "UPDATE connection SET address=new_target(address), relay=new_target(relay) "
                "WHERE address IS NOT new_target(address) OR relay IS NOT new_target(relay)"
            )
        else:
            raise ValueError(service)


if __name__ == "__main__":
    migrate(sys.argv[1], sys.argv[2])
