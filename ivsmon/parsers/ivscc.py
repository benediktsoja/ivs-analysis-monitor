"""IVS master schedule pages (ivscc.gsfc.nasa.gov/sessions/intensive/<year>/): session types."""

from __future__ import annotations

import html
import re
from pathlib import Path

_ROW = re.compile(r"<tr[^>]*class=\"session[^>]*>(.*?)</tr>", re.S | re.I)
_CELL = re.compile(r"<td[^>]*>(.*?)</td>", re.S | re.I)
_TAG = re.compile(r"<[^>]+>")


def _text(s: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(_TAG.sub(" ", s))).strip()


def session_types(path: Path | str) -> dict[str, str]:
    """{session code (lower case): master type, e.g. 'IVS-INT-1'} from one master page."""
    out = {}
    for row in _ROW.findall(Path(path).read_text(errors="replace")):
        cells = [_text(c) for c in _CELL.findall(row)]
        if len(cells) >= 2 and re.fullmatch(r"[A-Z]+-INT-[A-Z0-9]+", cells[0]) and re.fullmatch(r"[A-Z0-9]+", cells[1]):
            out[cells[1].lower()] = cells[0]
    return out
