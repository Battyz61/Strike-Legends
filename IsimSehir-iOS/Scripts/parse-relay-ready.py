#!/usr/bin/env python3
"""Parse completed JSON lines from local-relay-server.mjs or sim-relay-peer.mjs logs.

Ignores non-JSON noise (such as Node.js stderr warnings), malformed JSON,
unterminated trailing lines (missing trailing newline), and invalid field types
(e.g., bool ports, string ports, out-of-range ports, or non-boolean ready flags).
"""

from __future__ import annotations

import argparse
import json
import sys


def parse_relay_port(raw_text: str) -> int | None:
    for line in raw_text.splitlines(keepends=True):
        if not line.endswith("\n"):
            continue
        stripped = line.strip()
        if not stripped or not stripped.startswith("{"):
            continue
        try:
            obj = json.loads(stripped)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get("ready") is not True:
            continue
        port = obj.get("port")
        if isinstance(port, bool) or not isinstance(port, int):
            continue
        if 1 <= port <= 65535:
            return port
    return None


def parse_peer_ready(raw_text: str, expected_room: str | None = None) -> bool:
    for line in raw_text.splitlines(keepends=True):
        if not line.endswith("\n"):
            continue
        stripped = line.strip()
        if not stripped or not stripped.startswith("{"):
            continue
        try:
            obj = json.loads(stripped)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get("peerReady") is not True:
            continue
        if expected_room is not None and obj.get("roomCode") != expected_room:
            continue
        return True
    return False


def parse_web_peer_ready(raw_text: str, expected_mode: str) -> str | None:
    for line in raw_text.splitlines(keepends=True):
        if not line.endswith("\n"):
            continue
        stripped = line.strip()
        if not stripped or not stripped.startswith("{"):
            continue
        try:
            obj = json.loads(stripped)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        if obj.get("ready") is not True or obj.get("mode") != expected_mode:
            continue
        if expected_mode in ("web-host", "web-host-lifecycle"):
            room = obj.get("room") or obj.get("roomCode")
            if isinstance(room, str) and len(room) == 6 and room.isdigit():
                return room
            continue
        return "ready"
    return None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Parse readiness JSON lines from simulator relay logs.")
    parser.add_argument(
        "--mode",
        choices=("relay", "peer", "web-host", "web-guest", "web-host-lifecycle", "web-guest-lifecycle"),
        required=True,
    )
    parser.add_argument("--room", default=None, help="Expected 6-digit room code (for --mode peer)")
    parser.add_argument("log_path", help="Path to log file")
    args = parser.parse_args(argv)

    try:
        with open(args.log_path, "r", encoding="utf-8", errors="replace") as fh:
            raw_text = fh.read()
    except OSError:
        return 1

    if args.mode == "relay":
        port = parse_relay_port(raw_text)
        if port is None:
            return 1
        print(port)
        return 0

    if args.mode in ("web-host", "web-guest", "web-host-lifecycle", "web-guest-lifecycle"):
        val = parse_web_peer_ready(raw_text, expected_mode=args.mode)
        if val is None:
            return 1
        print(val)
        return 0

    if parse_peer_ready(raw_text, expected_room=args.room):
        print("ready")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
