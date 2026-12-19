"""Läs GitHubs serverpaket i containerd-format utan att packa upp eller starta avbilder."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import re
import sys
import tarfile
import zlib
from pathlib import Path
from typing import TYPE_CHECKING, Any, Protocol

if TYPE_CHECKING:
    from _typeshed import WriteableBuffer


class Reader(Protocol):
    def read(self, size: int = -1, /) -> bytes: ...


class Block(ValueError):
    """Ett fast felmeddelande som är säkert att visa i körloggen."""


def need(ok: object, why: str) -> None:
    if not ok:
        raise Block(why)


def unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    value = dict(pairs)
    need(len(pairs) == len(value), "Dubbla JSON-nycklar")
    return value


def unpack(data: bytes) -> Any:
    return json.loads(data, object_pairs_hook=unique)


def number(value: object) -> int:
    if type(value) is not int or value <= 0:
        raise Block("Ogiltig storlek")
    return value


# Samtliga sex ska bära TRAINMEET_COMMIT, tre har även en OCI-etikett.
APP = {
    "trainmeet-" + name: name in {"id", "idapi", "tkl"}
    for name in ("id", "hub", "catalog", "cad", "idapi", "tkl")
}
Objects = tuple[dict[str, int], dict[str, bytes], dict[str, tuple[int, str, bool]]]

ARCHIVE = "avbilder.tar.gz"
SUM = "SHA256SUMS"
BLOBS = "blobs/sha256/"
MAIN = {"index.json", "manifest.json", "oci-layout"}
OCI = "application/vnd.oci.image."
INDEX = OCI + "index.v1+json"
MANIFEST = OCI + "manifest.v1+json"
CONFIG = OCI + "config.v1+json"
LAYER = OCI + "layer.v1.tar"
PROVENANCE = "application/vnd.in-toto+json"
MAX = 2 * 1024**3
EXPAND = 10 * 1024**3
META = 2 * 1024**2
BLOCK = 1024**2
ZERO = b"\0" * 512


def consume(stream: Reader, limit: int) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    while part := stream.read(BLOCK):
        size += len(part)
        need(size <= limit, "För stor datamängd")
        digest.update(part)
    return size, digest.hexdigest()


class Part(io.RawIOBase):
    """Stoppa vid exakt filgräns, även om gzip läser framåt i strömmen."""

    def __init__(self, src: Reader, size: int) -> None:
        self.src, self.left = src, size
        self.sha = hashlib.sha256()

    def readable(self) -> bool:
        return True

    def readinto(self, buf: WriteableBuffer, /) -> int:
        if not self.left:
            return 0
        view = memoryview(buf).cast("B")
        body = self.src.read(min(self.left, len(view)))
        need(body, "Ofullständig tar-fil")
        self.left -= len(body)
        self.sha.update(body)
        view[: len(body)] = body
        return len(body)


def read_tar(source: Reader) -> Objects:
    """Docker image save. Avvisa alternativa namn, länkar, dolda tar-tillägg och flera arkiv."""
    seen: set[str] = set()
    sizes: dict[str, int] = {}
    metadata: dict[str, bytes] = {}
    plain: dict[str, tuple[int, str, bool]] = {}
    packed = expanded = stored = 0
    while True:
        block = source.read(512)
        if block == ZERO:
            end = source.read(65537)
            need(
                512 <= len(end) <= 65536 and len(end) % 512 == 0 and not end.strip(b"\0"),
                "Felaktigt tar-slut",
            )
            break
        entry = tarfile.TarInfo.frombuf(block, "utf-8", "strict")
        name = entry.name
        need(
            name not in seen and len(seen) < 1024 and not entry.linkname,
            "Dubblett eller länk",
        )
        seen.add(name)
        if entry.isdir():
            need(name in ("blobs", "blobs/sha256") and entry.size == 0, "Okänd katalog")
            continue
        need(
            entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE)
            and (name in MAIN or re.fullmatch(BLOBS + "[a-f0-9]{64}", name)),
            "Okänd fil",
        )
        need(0 < entry.size <= MAX, "Fel objektstorlek")
        sizes[name] = entry.size
        packed += entry.size
        need(packed <= MAX * 2, "För stort avbildsarkiv")
        part = Part(source, entry.size)
        with io.BufferedReader(part, buffer_size=65536) as body:
            if body.peek(2)[:2] == b"\x1f\x8b":
                with gzip.GzipFile(fileobj=body, mode="rb") as layer:
                    size, checksum = consume(layer, EXPAND - expanded)
                plain[name] = (size, checksum, True)
            else:
                if entry.size <= META and body.peek(1)[:1] in (b"{", b"["):
                    stored += entry.size
                    need(stored <= 32 * META, "För mycket metadata")
                    metadata[name] = body.read()
                else:
                    consume(body, entry.size)
                size = entry.size
                plain[name] = (size, part.sha.hexdigest(), False)
            expanded += size
            need(expanded <= EXPAND, "För stora lager")
        need(
            part.left == 0 and (name in MAIN or BLOBS + part.sha.hexdigest() == name),
            "Fel objektsumma",
        )
        padding = (-entry.size) % 512
        need(source.read(padding) == ZERO[:padding], "Felaktig utfyllnad")
    need(set(metadata) >= MAIN, "Metadata saknas")
    return sizes, metadata, plain


def inspect(objects: Objects, revision: str, expected: dict[str, bool]) -> dict[str, Any]:
    """Kräv samma namn, metadata, konfiguration och lager i Docker och OCI."""
    sizes, metadata, plain = objects
    need(expected and re.fullmatch("[a-f0-9]{40}", revision), "Fel revision")
    names = {name + ":" + revision for name in expected}
    need(
        unpack(metadata["oci-layout"]) == {"imageLayoutVersion": "1.0.0"},
        "Okänt OCI-format",
    )
    pending = set(sizes) - MAIN

    def resolve(desc: dict[str, Any], media: str) -> str:
        digest: str = desc["digest"]
        need(
            re.fullmatch(r"sha256:[a-f0-9]{64}", digest)
            and desc["mediaType"] == media
            and not ("urls" in desc or "data" in desc),
            "Extern eller okänd referens",
        )
        name = BLOBS + digest[7:]
        need(sizes[name] == number(desc["size"]), "Fel referensstorlek")
        pending.discard(name)
        return name

    def document(desc: dict[str, Any], media: str) -> Any:
        return unpack(metadata[resolve(desc, media)])

    def schema(obj: dict[str, Any], media: str) -> dict[str, Any]:
        need(obj["schemaVersion"] == 2 and obj["mediaType"] == media, "Okänd OCI-version")
        return obj

    docker: dict[str, dict[str, Any]] = {}
    for entry in unpack(metadata["manifest.json"]):
        (tag,) = entry["RepoTags"]
        need(
            set(entry) == {"Config", "RepoTags", "Layers"} and tag in names and tag not in docker,
            "Okänd Docker-tagg",
        )
        docker[tag] = entry
    need(set(docker) == names, "Avbilder saknas")
    images: dict[str, dict[str, Any]] = {}
    used = set()
    layout = schema(unpack(metadata["index.json"]), INDEX)
    for root in layout["manifests"]:
        labels = root["annotations"]
        full = labels["io.containerd.image.name"]
        tag = full.removeprefix("docker.io/library/")
        need(
            tag in names
            and tag not in images
            and full == "docker.io/library/" + tag
            and labels["org.opencontainers.image.ref.name"] == revision,
            "Fel OCI-tagg",
        )
        if root["mediaType"] == INDEX:
            group = schema(document(root, INDEX), INDEX)["manifests"]
            (target,) = [
                desc
                for desc in group
                if desc["platform"] == {"os": "linux", "architecture": "amd64"}
            ]
            for extra in group:
                if extra is target:
                    continue
                attrs = extra["annotations"]
                need(
                    extra["platform"] == {"os": "unknown", "architecture": "unknown"}
                    and attrs["vnd.docker.reference.type"] == "attestation-manifest"
                    and attrs["vnd.docker.reference.digest"] == target["digest"],
                    "Oväntad plattform",
                )
                proof = schema(document(extra, MANIFEST), MANIFEST)
                cfg = document(proof["config"], CONFIG)
                need(
                    cfg["architecture"] == cfg["os"] == "unknown" and proof["layers"],
                    "Ogiltigt byggkvitto",
                )
                for layer in proof["layers"]:
                    resolve(layer, PROVENANCE)
        else:
            target = root
        manifest = schema(document(target, MANIFEST), MANIFEST)
        config = resolve(manifest["config"], CONFIG)
        need(config == docker[tag]["Config"], "Docker och OCI skiljer sig")
        obj = unpack(metadata[config])
        need(
            obj["architecture"] == "amd64"
            and obj["os"] == "linux"
            and obj["rootfs"]["type"] == "layers",
            "Ogiltig plattform",
        )
        env = obj["config"].get("Env", [])
        commits = [x for x in env if x.startswith("TRAINMEET_COMMIT=")]
        revision_label = (obj["config"].get("Labels") or {}).get(
            "org.opencontainers.image.revision"
        )
        need(
            commits == ["TRAINMEET_COMMIT=" + revision] and revision_label in (None, revision),
            "Fel versionsmärkning",
        )
        if expected[tag.split(":")[0]]:
            need(revision_label == revision, "Versionsetikett saknas")
        need(manifest["layers"], "Inga lager")
        for desc, item, diff in zip(
            manifest["layers"],
            docker[tag]["Layers"],
            obj["rootfs"]["diff_ids"],
            strict=True,
        ):
            count, digest, compressed = plain[item]
            media = LAYER + ("+gzip" if compressed else "")
            need(
                resolve(desc, media) == item and diff == "sha256:" + digest and count > 0,
                "Fel avbildslager",
            )
            used.add(item)
        images[tag] = {
            "image": root["digest"],
            "config": manifest["config"]["digest"],
            "layers": len(manifest["layers"]),
        }
    need(set(images) == names and not pending, "Oanvända eller saknade objekt")
    return {
        "images": images,
        "packed_layers": sum(sizes[k] for k in used),
        "expanded_layers": sum(plain[k][0] for k in used),
    }


def check(directory: Path, revision: str) -> dict[str, Any]:
    path = directory / ARCHIVE
    with path.open("rb") as stream:
        count, digest = consume(stream, MAX)
        with (directory / SUM).open("rb") as source:
            need(source.read(83) == f"{digest}  {ARCHIVE}\n".encode(), "Fel kontrollsumma")
        stream.seek(0)
        with gzip.GzipFile(fileobj=stream, mode="rb") as tar:
            result = inspect(read_tar(tar), revision, APP)
    return {**result, "revision": revision, "archive": digest, "bytes": count}


def main(args: list[str]) -> int:
    try:
        revision, folder = args
        result = check(Path(folder), revision)
    except Block as exc:
        print("Stopp –", exc, file=sys.stderr)
        return 1
    except (
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        IndexError,
        RecursionError,
        OSError,
        EOFError,
        tarfile.TarError,
        zlib.error,
    ):
        print("Stopp – ofullständigt eller okänt Docker-arkiv", file=sys.stderr)
        return 1
    print("### Verifierat serverpaket")
    print()
    print("```json")
    print(json.dumps(result, indent=2, sort_keys=True))
    print("```")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
