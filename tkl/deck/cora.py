"""Elgato's CORA framing: the TCP envelope a Network Dock speaks (SD57).

Elgato publishes nothing about the protocol. This is the framing `@elgato-stream-deck/tcp`
7.8.0 uses, the same library family as TKL's WebHID bridge. A frame is a 16-byte little-endian
header and a payload. A keepalive, and the dock's note about the deck plugged into it, are
payloads the host answers or reads. Everything for the deck itself is a USB HID report, byte
for byte, with the verbatim flag set.
"""

from __future__ import annotations

from dataclasses import dataclass

MAGIC = bytes((0x43, 0x93, 0x8A, 0x41))
HEADER = 16
MAX_PAYLOAD = 4096

VERBATIM = 0x8000
ACK_NAK = 0x0200

WRITE = 0
SEND_REPORT = 1
GET_REPORT = 2

DOCK_PRODUCT = 0xFFFF
"""The product id a Network Dock reports over TCP. It is not a USB product id."""
CHILD = 0x1C
"""The host command that asks what is plugged into the dock, and the port to reach it on."""


@dataclass(frozen=True)
class Frame:
    """One CORA frame."""

    flags: int
    hid_op: int
    message_id: int
    payload: bytes


class Broken(Exception):
    """The peer declared a payload no Stream Deck sends. The connection is not a dock."""


def encode(frame: Frame) -> bytes:
    if len(frame.payload) > MAX_PAYLOAD:
        raise Broken("CORA payload is too large")
    out = bytearray(HEADER + len(frame.payload))
    out[0:4] = MAGIC
    out[4:6] = frame.flags.to_bytes(2, "little")
    out[6] = frame.hid_op & 0xFF
    out[8:12] = (frame.message_id & 0xFFFFFFFF).to_bytes(4, "little")
    out[12:16] = len(frame.payload).to_bytes(4, "little")
    out[HEADER:] = frame.payload
    return bytes(out)


def take(buf: bytearray) -> Frame | None:
    """Take one whole frame off the front of `buf`, or None while it is still arriving.

    Bytes before the magic are dropped: a stream can arrive misaligned. A declared length past
    `MAX_PAYLOAD` raises `Broken` and the caller closes the socket.
    """
    start = buf.find(MAGIC)
    if start < 0:
        if len(buf) > 3:
            del buf[:-3]
        return None
    if start:
        del buf[:start]
    if len(buf) < HEADER:
        return None
    length = int.from_bytes(buf[12:16], "little")
    if length > MAX_PAYLOAD:
        raise Broken("CORA payload is too large")
    total = HEADER + length
    if len(buf) < total:
        return None
    frame = Frame(
        flags=int.from_bytes(buf[4:6], "little"),
        hid_op=buf[6],
        message_id=int.from_bytes(buf[8:12], "little"),
        payload=bytes(buf[HEADER:total]),
    )
    del buf[:total]
    return frame


def keepalive_of(payload: bytes) -> int | None:
    """The connection number a keepalive carries, or None when this payload is not one.

    The dock pings and the host answers with that number. A host that never answers is
    disconnected after about five seconds. The number tells one client from another.
    """
    if len(payload) > 5 and payload[0] == 0x01 and payload[1] == 0x0A:
        return payload[5]
    return None


def keepalive_ack(connection: int, message_id: int, hid_op: int) -> Frame:
    body = bytearray(32)
    body[0] = 0x03
    body[1] = 0x1A
    body[2] = connection & 0xFF
    return Frame(ACK_NAK, hid_op, message_id, bytes(body))


def child_request(message_id: int) -> Frame:
    """Ask the dock which deck is plugged in, and on which port."""
    return Frame(0, GET_REPORT, message_id, bytes((0x03, CHILD)))


def identity_payload(vendor: int = 0x0FD9, product: int = DOCK_PRODUCT) -> bytes:
    """What a dock answers about itself: vendor and product at the offsets the library reads."""
    body = bytearray(32)
    body[0] = 0x03
    body[1] = 0x80
    body[12:14] = vendor.to_bytes(2, "little")
    body[14:16] = product.to_bytes(2, "little")
    return bytes(body)


@dataclass(frozen=True)
class Child:
    """What a Network Dock says about the deck plugged into it."""

    present: bool
    vendor: int
    product: int
    serial: str
    port: int


def parse_child(payload: bytes) -> Child | None:
    """The deck behind a dock, from the `01 0b` note the dock sends.

    The offsets are the library's, checked against a dock with a Neo: present at byte 4
    (`02` when a deck is there), vendor and product at 26 and 28, the serial from 94, and the
    TCP port at 126, all little-endian.
    """
    if len(payload) < 128 or payload[0] != 0x01 or payload[1] != 0x0B:
        return None
    raw = bytes(payload[94:125]).split(b"\x00", 1)[0]
    return Child(
        present=payload[4] == 0x02,
        vendor=int.from_bytes(payload[26:28], "little"),
        product=int.from_bytes(payload[28:30], "little"),
        serial=raw.decode("ascii", "replace"),
        port=int.from_bytes(payload[126:128], "little"),
    )


def child_payload(child: Child) -> bytes:
    """The `01 0b` note a dock sends, as `parse_child` reads it."""
    body = bytearray(128)
    body[0] = 0x01
    body[1] = 0x0B
    body[4] = 0x02 if child.present else 0x00
    body[26:28] = (child.vendor & 0xFFFF).to_bytes(2, "little")
    body[28:30] = (child.product & 0xFFFF).to_bytes(2, "little")
    raw = child.serial.encode("ascii", "replace")[:31]
    body[94 : 94 + len(raw)] = raw
    body[126:128] = (child.port & 0xFFFF).to_bytes(2, "little")
    return bytes(body)


def is_input(payload: bytes) -> bool:
    """A key, a dial or a touch: a USB input report, not a keepalive and not the dock's note."""
    return (
        bool(payload)
        and payload[0] == 0x01
        and keepalive_of(payload) is None
        and (len(payload) < 2 or payload[1] != 0x0B)
    )
