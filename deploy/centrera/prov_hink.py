"""Makes a bucket in a pretend S3 storage for the check "Centreras villkor": a PUT of the bucket,
signed with AWS's SigV4. Only the standard library, so that it runs on the build machine before
anything is installed. The secret is read from a file and never written out.

    python deploy/centrera/prov_hink.py <adress> <hink> <region> <nyckel> <fil med hemligheten>
"""

from __future__ import annotations

import hashlib
import hmac
import sys
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import urlsplit

EMPTY = hashlib.sha256(b"").hexdigest()


def _sign(key: bytes, text: str) -> bytes:
    return hmac.new(key, text.encode("utf-8"), hashlib.sha256).digest()


def signed_put(
    address: str, region: str, access: str, secret: str, now: datetime
) -> dict[str, str]:
    """The headers for an empty PUT to the address, signed for S3 in the region."""
    return signed("PUT", address, region, access, secret, now)


def signed(
    method: str,
    address: str,
    region: str,
    access: str,
    secret: str,
    now: datetime,
    body: bytes = b"",
) -> dict[str, str]:
    """The headers for a request with the body to the address, signed for S3 in the region."""
    parts = urlsplit(address)
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    day = stamp[:8]
    digest = hashlib.sha256(body).hexdigest() if body else EMPTY
    headers = {"host": parts.netloc, "x-amz-content-sha256": digest, "x-amz-date": stamp}
    names = ";".join(sorted(headers))
    canonical = "\n".join(
        [
            method,
            parts.path or "/",
            "",
            "".join(f"{name}:{headers[name]}\n" for name in sorted(headers)),
            names,
            digest,
        ]
    )
    scope = f"{day}/{region}/s3/aws4_request"
    to_sign = "\n".join(
        ["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()]
    )
    key = _sign(_sign(_sign(_sign(f"AWS4{secret}".encode(), day), region), "s3"), "aws4_request")
    signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
    headers["authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access}/{scope}, SignedHeaders={names}, "
        f"Signature={signature}"
    )
    return headers


def make_bucket(endpoint: str, bucket: str, region: str, access: str, secret: str) -> int:
    address = f"{endpoint.rstrip('/')}/{bucket}"
    headers = signed_put(address, region, access, secret, datetime.now(UTC))
    request = urllib.request.Request(address, data=b"", method="PUT", headers=headers)
    with urllib.request.urlopen(request, timeout=30) as answer:
        status: int = answer.status
    return status


def main(argv: list[str]) -> None:
    if len(argv) != 6:
        raise SystemExit(__doc__)
    endpoint, bucket, region, access, secret_file = argv[1:]
    secret = Path(secret_file).read_text(encoding="utf-8").strip()
    print(f"{bucket}: {make_bucket(endpoint, bucket, region, access, secret)}")


if __name__ == "__main__":
    main(sys.argv)
