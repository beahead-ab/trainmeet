"""Original test dials for the two planners in urtavlor.mjs. No external files."""

import base64
import io
import json
import sys
import zipfile


def svg(shapes: str) -> str:
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">{shapes}</svg>'


def face(name: str, version: str, colour: str) -> bytes:
    layers = {key: key + ".svg" for key in ["dial", "hour", "minute", "second"]}
    manifest = {
        "format": 1,
        "id": "lekby",
        "name": name,
        "version": version,
        "layers": layers,
        "motion": {"minute": "jump", "second": "sweep", "sweep_seconds": 60},
    }
    dial = f'<circle cx="100" cy="100" r="99" fill="{colour}"/>'
    for i in range(60):
        long = i % 5 == 0
        tone = "#ffc459" if i == 0 else "#faf7ef"
        size = 6 if long else 2
        dial += (
            f'<rect x="{100 - size // 2}" y="7" width="{size}" height="{17 if long else 6}" '
            f'fill="{tone}" transform="rotate({i * 6} 100 100)"/>'
        )
    body = io.BytesIO()
    with zipfile.ZipFile(body, "w") as archive:
        archive.writestr("clock.json", json.dumps(manifest))
        archive.writestr("dial.svg", svg(dial))
        for key, y, width in [("hour", 51, 8), ("minute", 25, 6), ("second", 10, 2)]:
            fill = "#ffc459" if key == "second" else "#ffffff"
            archive.writestr(
                layers[key],
                svg(
                    f'<rect x="{100 - width // 2}" y="{y}" width="{width}" height="{108 - y}" '
                    f'fill="{fill}"/>'
                ),
            )
    return body.getvalue()


if __name__ == "__main__":
    for data in [face("Torget", "1.0", "#275b62"), face("Perrongen", "1.1", "#384574")]:
        print(base64.b64encode(data).decode("ascii"), file=sys.stdout)
