"""Start TKL on the station's computer: `uv run python -m tkl`, then open http://localhost:8090.

TKL_DATA_DIR says where the station is kept (default ~/.trainmeet-tkl), TKL_PORT which port it
answers on. Screens and tablets on the same network open the computer's address.
"""

from __future__ import annotations

import os
import sys

import uvicorn


def main() -> None:
    if sys.argv[1:] == ["--uppdateringar"]:
        # Explicit opt-in for a local installation. Never replace the source checkout.
        import subprocess
        from pathlib import Path

        from tkl import launcher

        if os.name != "posix" or os.environ.get("TKL_MODE", "local") != "local":
            raise SystemExit("Programuppdatering kräver en lokal TKL på Linux eller macOS.")
        if not os.environ.get("TRAINMEET_COMMIT"):
            project = Path(__file__).resolve().parents[1]
            if not (project / ".git").exists():
                raise SystemExit("Starta från TrainMeets källkod eller Pi-installationen.")
            os.environ["TRAINMEET_COMMIT"] = subprocess.check_output(
                ["git", "-C", str(project), "rev-parse", "--short=12", "HEAD"], text=True
            ).strip()
        os.environ.setdefault("TKL_DATA_DIR", str(Path.home() / ".trainmeet-tkl"))
        raise SystemExit(
            launcher.main(
                [
                    "-m",
                    "uvicorn",
                    "tkl.app:from_environment",
                    "--factory",
                    "--host",
                    os.environ.get("TKL_HOST", "0.0.0.0"),
                    "--port",
                    os.environ.get("TKL_PORT", "8090"),
                ]
            )
        )
    uvicorn.run(
        "tkl.app:from_environment",
        factory=True,
        host=os.environ.get("TKL_HOST", "0.0.0.0"),
        port=int(os.environ.get("TKL_PORT", "8090")),
        proxy_headers=True,
    )


if __name__ == "__main__":
    main()
