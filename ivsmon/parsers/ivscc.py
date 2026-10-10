"""IVS master schedule pages (ivscc.gsfc.nasa.gov/sessions/<year>/ and /sessions/intensive/<year>/)."""

from __future__ import annotations

import html
import re
from datetime import datetime
from pathlib import Path

_ROW = re.compile(r'<tr[^>]*class="session([^"]*)"[^>]*>(.*?)</tr>', re.S | re.I)
_TD = re.compile(r'<td[^>]*class="([^"]*)"[^>]*>(.*?)</td>', re.S | re.I)
_STA = re.compile(r'<li[^>]*class="station-id([^"]*)"[^>]*>(.*?)</li>', re.S | re.I)
_TAG = re.compile(r"<[^>]+>")


def _text(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(_TAG.sub(" ", s))).strip()


def sessions(path: Path | str) -> list[dict]:
    """One dict per session row: code (lower case), type (e.g. 'IVS-INT-1'), start (datetime),
    hours, stations, removed (stations taken out), ops, correlator, analysis, state (set of
    scheduled/observed/correlated/analyzed/upcoming), status ('' or cancelled/failed/released)."""
    out = []
    for cls, body in _ROW.findall(Path(path).read_text(errors="replace")):
        cells = {}
        for c, v in _TD.findall(body):
            if c.split():
                cells.setdefault(c.split()[0], (c, v))
        typ, code = _text(cells.get("session-type", ("", ""))[1]), _text(cells.get("session-id", ("", ""))[1])
        if not re.fullmatch(r"[A-Z0-9]+(?:-[A-Z0-9]+)+", typ) or not re.fullmatch(r"[A-Z0-9]+", code):
            continue
        try:
            start = datetime.strptime(_text(cells["start"][1]), "%Y-%m-%d %H:%M")
        except (KeyError, ValueError):
            continue
        dur = _text(cells.get("duration", ("", "0:00"))[1])
        h, _, m = dur.partition(":")
        stations, removed = [], []
        for scls, sbody in _STA.findall(cells.get("stations", ("", ""))[1]):
            (removed if "removed" in scls else stations).append(_text(sbody))
        status = cells.get("status", ("", ""))[0].split()
        out.append({
            "code": code.lower(), "type": typ, "start": start,
            "hours": (int(h) + int(m or 0) / 60) if h.isdigit() else None,
            "stations": stations, "removed": removed,
            "ops": _text(cells.get("opscenter", ("", ""))[1]),
            "correlator": _text(cells.get("correlator", ("", ""))[1]),
            "analysis": _text(cells.get("analysis-center", ("", ""))[1]),
            "db": _text(cells.get("db-code", ("", ""))[1]).upper(),  # correlator database code (XA, XE, ...)
            "state": set(cls.split()),
            "status": next((s for s in status[1:] if s != "unknown"), ""),
        })
    return out


def session_types(path: Path | str) -> dict[str, str]:
    """{session code (lower case): master type, e.g. 'IVS-INT-1'} from one master page."""
    return {s["code"]: s["type"] for s in sessions(path)}


def station_names(path: Path | str) -> dict[str, str]:
    """{2-letter code (lower case): 8-character IVS name} from the network stations page."""
    out = {}
    for row in re.findall(r"<tr[^>]*>(.*?)</tr>", Path(path).read_text(errors="replace"), re.S | re.I):
        cells = [_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S | re.I)]
        if len(cells) >= 2 and re.fullmatch(r"[A-Za-z0-9]{2}", cells[0]) and cells[1] and not cells[1].startswith("--"):
            out[cells[0].lower()] = cells[1]
    return out
