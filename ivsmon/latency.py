"""Intensive latency from the OPAR data centre directory listings.

- ``ivsproducts/int_sinex/<ac><version>/<date>-<session>_<ac><version>.sni.gz``: the AC's
  Intensive SINEX; its modification time is when the AC's solution reached the data centre.
- ``ivsdata/vgosdb/<year>/<date>-<session>.tgz``: the session database; modification time is
  when the correlated data were available for analysis.

Listings give Paris local time (Apache), converted to UTC here. A file that is uploaded again
gets a new time, so a time shared by many files of one listing (a bulk re-upload or mirror
rebuild) says nothing about the session and is dropped. When several series versions of an AC
hold the session, the earliest time counts (the first submission).
"""

from __future__ import annotations

import json
import logging
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .config import Config
from .fetch import _Client

log = logging.getLogger(__name__)
INT_SINEX = "https://ivsopar.obspm.fr/vlbi/ivsproducts/int_sinex/"
VGOSDB = "https://ivsopar.obspm.fr/vlbi/ivsdata/vgosdb/{year}/"
PARIS = ZoneInfo("Europe/Paris")
BULK = 8  # files sharing one listing minute beyond this are a re-upload, not a submission
_ROW = re.compile(r'href="([^"?/][^"]*)".*?(\d{4}-\d{2}-\d{2} \d{2}:\d{2})')
_DIR = re.compile(r"^([a-z]{3})(\d{4}[a-z])/$")
_SNX = re.compile(r"^\d{8}-([a-z0-9]+)_([a-z]{3})\d{4}[a-z]\.sni(?:\.gz)?$")
_DB = re.compile(r"^\d{8}-([a-z0-9]+)\.tgz$")
_MJD0 = datetime(1858, 11, 17, tzinfo=timezone.utc)


def listing(html: str) -> list[tuple[str, float]]:
    """(name, MJD in UTC) of the rows of an Apache directory listing in Paris time."""
    out = []
    for line in html.splitlines():
        m = _ROW.search(line)
        if not m:
            continue
        t = datetime.strptime(m.group(2), "%Y-%m-%d %H:%M").replace(tzinfo=PARIS).astimezone(timezone.utc)
        out.append((m.group(1), round((t - _MJD0).total_seconds() / 86400, 4)))
    return out


def _unbulk(rows: list[tuple[str, float]]) -> list[tuple[str, float]]:
    n = Counter(t for _, t in rows)
    return [(name, t) for name, t in rows if n[t] <= BULK]


def fetch(cfg: Config, data: Path, delay: float = 0.5) -> int:
    """Refresh the listings in data/opar_latency/; returns the number of listings fetched."""
    dest = data / "opar_latency"
    dest.mkdir(parents=True, exist_ok=True)
    state_path = dest / "state.json"
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    client = _Client(delay)
    n = 0
    try:
        root = client.get(INT_SINEX)
        root.raise_for_status()
        (dest / "int_sinex.html").write_text(root.text)
        first = cfg.start_date.year
        for name, mjd in listing(root.text):
            m = _DIR.match(name)
            # series directories still written to since the start date; refetch only when changed
            if not m or mjd < (datetime(first, 1, 1, tzinfo=timezone.utc) - _MJD0).days or state.get(name) == mjd:
                continue
            try:
                r = client.get(INT_SINEX + name)
            except Exception as exc:  # one listing must not stop the others
                log.warning("latency: %s: %s", name, exc)
                continue
            if r.status_code == 200:
                (dest / f"int_sinex_{name.strip('/')}.html").write_text(r.text)
                state[name] = mjd
                n += 1
        this_year = datetime.now(timezone.utc).year
        for year in range(first, this_year + 1):
            path = dest / f"vgosdb_{year}.html"
            if path.exists() and year < this_year - 1:
                continue
            try:
                r = client.get(VGOSDB.format(year=year))
            except Exception as exc:
                log.warning("latency: vgosdb %d: %s", year, exc)
                continue
            if r.status_code == 200:
                path.write_text(r.text)
                n += 1
    finally:
        state_path.write_text(json.dumps(state, indent=0))
    log.info("latency: %d OPAR listings fetched", n)
    return n


MAX_DAYS = 60  # later times are re-uploads (e.g. the 2023 OPAR mirror rebuild), not submissions


def payload(cfg: Config, data: Path, ends: dict[str, float]) -> dict:
    """{"db": {session: MJD}, "sinex": {ac: {session: MJD}}} for the sessions in `ends`
    (session -> MJD of the session end); times outside [-1 h, MAX_DAYS] after the end are dropped."""
    ok = lambda code, t: code in ends and -1 / 24 <= t - ends[code] <= MAX_DAYS
    folder = data / "opar_latency"
    db: dict[str, float] = {}
    sinex: dict[str, dict[str, float]] = {}
    for p in sorted(folder.glob("vgosdb_*.html")):
        for name, t in _unbulk(listing(p.read_text(errors="replace"))):
            m = _DB.match(name)
            if m and ok(m.group(1), t):
                db[m.group(1)] = min(t, db.get(m.group(1), t))
    for p in sorted(folder.glob("int_sinex_*.html")):
        for name, t in _unbulk(listing(p.read_text(errors="replace"))):
            m = _SNX.match(name)
            if not m or not ok(m.group(1), t):
                continue
            ac = cfg.ac_key(m.group(2))
            if ac:
                d = sinex.setdefault(ac, {})
                d[m.group(1)] = min(t, d.get(m.group(1), t))
    return {"db": db, "sinex": sinex}
