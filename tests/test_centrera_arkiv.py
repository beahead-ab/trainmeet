"""Prova serverpaketet utan att hämta, packa upp eller starta några program."""

import gzip
import hashlib
import io
import json
import tarfile
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest

from deploy.centrera import arkiv as pk

SHA = "6" * 40


def digest(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def encode(obj: object) -> bytes:
    return json.dumps(obj, separators=(",", ":"), sort_keys=True).encode()


def package(fault: str = "", *, nested: bool = True) -> bytes:
    blobs: dict[str, bytes] = {}
    docker: list[dict[str, Any]] = []
    roots: list[dict[str, Any]] = []

    def store(body: bytes, media: str, **args: Any) -> dict[str, Any]:
        d = digest(body)
        blobs[pk.BLOBS + d] = body
        return dict(mediaType=media, digest="sha256:" + d, size=len(body), **args)

    def blob(obj: object, media: str, **args: Any) -> dict[str, Any]:
        return store(encode(obj), media, **args)

    plain = b"\0" * 10240
    layer = store(gzip.compress(plain, mtime=0), pk.LAYER + "+gzip")
    if fault == "url":
        layer["urls"] = ["https://example.invalid/"]
    if fault == "size":
        layer["size"] += 1
    names = list(pk.APP)
    if fault == "missing":
        names = names[1:]
    for name in names:
        tag = name + ":" + SHA
        env = ["TRAINMEET_COMMIT=" + ("1" * 40 if fault == "commit" else SHA)]
        if fault == "multiple":
            env += env
        label = "0" * 40 if fault == "label" else SHA
        conf = blob(
            {
                "os": "linux",
                "architecture": "arm64" if fault == "platform" else "amd64",
                "config": {
                    "Env": env,
                    "Labels": {"org.opencontainers.image.revision": label},
                },
                "rootfs": {
                    "type": "layers",
                    "diff_ids": ["sha256:" + digest(plain if fault != "diff" else b"")],
                },
            },
            pk.CONFIG,
        )
        docker.append(
            {
                "Config": pk.BLOBS + conf["digest"][7:],
                "RepoTags": [tag + ("x" if fault == "tag" else "")],
                "Layers": [pk.BLOBS + layer["digest"][7:]],
            }
        )
        target = blob(
            {
                "schemaVersion": 2,
                "mediaType": pk.MANIFEST,
                "config": conf,
                "layers": [layer],
            },
            pk.MANIFEST,
            platform={"os": "linux", "architecture": "amd64"},
        )
        root = target
        if nested and name != "trainmeet-id":
            provenance = blob({}, pk.PROVENANCE)
            proof = blob(
                {
                    "schemaVersion": 2,
                    "mediaType": pk.MANIFEST,
                    "config": blob({"os": "unknown", "architecture": "unknown"}, pk.CONFIG),
                    "layers": [provenance],
                },
                pk.MANIFEST,
                platform={"os": "unknown", "architecture": "unknown"},
                annotations={
                    "vnd.docker.reference.type": "attestation-manifest",
                    "vnd.docker.reference.digest": conf["digest"]
                    if fault == "wrong-proof"
                    else target["digest"],
                },
            )
            if fault == "unexpected":
                proof["platform"]["os"] = "linux"
            group = [target, proof]
            if fault == "repeat":
                group.append(target)
            root = blob(
                {"schemaVersion": 2, "mediaType": pk.INDEX, "manifests": group},
                pk.INDEX,
            )
        root["annotations"] = {
            "io.containerd.image.name": "docker.io/library/" + tag,
            "org.opencontainers.image.ref.name": SHA if fault != "mixed" else "0" * 40,
        }
        roots.append(root)
    if fault == "badblob":
        blobs[next(iter(blobs))] = b"wrong"
    if fault == "unused":
        store(b"unused", pk.CONFIG)
    blobs["oci-layout"] = encode({"imageLayoutVersion": "1.0.0"})
    blobs["index.json"] = encode({"schemaVersion": 2, "mediaType": pk.INDEX, "manifests": roots})
    blobs["manifest.json"] = encode(docker)
    if fault == "duplicate-key":
        blobs["oci-layout"] = b'{"imageLayoutVersion":"1.0.0","imageLayoutVersion":"1.0.0"}'
    if fault == "extra":
        blobs["extra"] = b"?"
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        for path, body in blobs.items():
            obj = tarfile.TarInfo(path)
            obj.size = len(body)
            tar.addfile(obj, io.BytesIO(body))
        if fault == "duplicate":
            tar.addfile(tarfile.TarInfo("index.json"), io.BytesIO(b""))
        if fault == "link":
            obj = tarfile.TarInfo("blobs")
            obj.type = tarfile.SYMTYPE
            obj.linkname = "index.json"
            tar.addfile(obj)
    data = stream.getvalue()
    if fault == "tail":
        data += b"X" * 512
    return gzip.compress(data, mtime=0)


def write_package(root: Path, archive: bytes) -> None:
    (root / pk.ARCHIVE).write_bytes(archive)
    (root / pk.SUM).write_text(f"{digest(archive)}  {pk.ARCHIVE}\n")


@pytest.mark.parametrize("nested", [False, True])
def test_six_images_with_one_common_layer(tmp_path: Path, nested: bool) -> None:
    data = package(nested=nested)
    write_package(tmp_path, data)
    result = pk.check(tmp_path, SHA)
    assert result["revision"] == SHA
    assert result["archive"] == digest(data)
    assert result["expanded_layers"] == 10240
    assert set(result["images"]) == {f"{app}:{SHA}" for app in pk.APP}
    assert sorted(p.name for p in tmp_path.iterdir()) == [pk.SUM, pk.ARCHIVE]


@pytest.mark.parametrize(
    "fault",
    [
        "missing",
        "tag",
        "size",
        "commit",
        "multiple",
        "mixed",
        "label",
        "diff",
        "badblob",
        "platform",
        "extra",
        "unused",
        "duplicate-key",
        "link",
        "url",
        "duplicate",
        "tail",
        "wrong-proof",
        "unexpected",
        "repeat",
    ],
)
def test_reject_bad_content_even_if_archive_checksum_is_correct(tmp_path: Path, fault: str) -> None:
    write_package(tmp_path, package(fault))
    assert pk.main([SHA, str(tmp_path)]) == 1


def test_wrong_revision_and_size_limit(tmp_path: Path) -> None:
    write_package(tmp_path, package())
    assert pk.main([SHA, str(tmp_path)]) == 0
    assert pk.main(["f" * 40, str(tmp_path)]) == 1
    with patch.object(pk, "EXPAND", 2048):
        assert pk.main([SHA, str(tmp_path)]) == 1
    (tmp_path / pk.SUM).write_bytes(b"")
    assert pk.main([SHA, str(tmp_path)]) == 1


def test_end_of_file() -> None:
    with pytest.raises(pk.Block):
        pk.Part(io.BytesIO(b""), 10).read()
    with pytest.raises(pk.Block):
        pk.read_tar(io.BytesIO(pk.ZERO))
