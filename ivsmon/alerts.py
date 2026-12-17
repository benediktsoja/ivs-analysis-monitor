"""History of dashboard problems (the data of the Alerts tab).

`tools/backtest.js` computes the dashboard statuses headless (the browser code stays the single source of the
rules). This module merges such snapshots into `alerts-history.json`: per date the rows of the dashboard tables
that have a problem cell (st-bad), with the problem cells of each row. The Alerts tab (site/alerts.js) derives
active / pending / resolved alerts from it.

    python -m ivsmon.alerts add --history data/alerts/alerts-history.json --snapshot snap.json
"""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path

# Single sessions (latest-sessions tables) are one-off events, not something that persists
EXCLUDED_TABLES = {"dash-ses", "idash-ses"}
VERSION = 1


# AC tables: an AC that stopped delivering shows "none" / "stopped ..." (status none, not problem) once the dashboard
# no longer compares it with its earlier deliveries; it stays an alert for as long as it is silent.
AC_TABLES = {"dash-acs", "idash-acs"}
STOPPED = re.compile(r"(stopped|none)\b")


def _stop(text: str) -> str:
    """The date of a 'stopped 2025-12' / 'none since 2025-12' text ('' for any other text)."""
    m = STOPPED.match(text or "") and re.search(r"\d{4}-\d{2}(-\d{2})?|\d{2}\.\d{2}\.", text)
    return m.group(0) if m else ""


def problems(cells: list[dict]) -> dict[str, list[str]]:
    """{"table|row": ["column: text", ...]} for the rows with at least one problem cell (st-bad), or, in the
    AC tables, a "stopped" / "none" cell."""
    out: dict[str, list[str]] = {}
    for c in cells:
        if c["table"] in EXCLUDED_TABLES:
            continue
        bad = c.get("status") == "bad"
        stopped = c.get("status") == "none" and c["table"] in AC_TABLES and bool(STOPPED.match(c.get("text") or ""))
        if bad or stopped:
            out.setdefault(f"{c['table']}|{c['row']}", []).append(f"{c['column']}: {c['text']}")
    for k, items in out.items():  # the Status column repeats the problem; columns repeating the Delivery column's stop are dropped
        rest = [i for i in items if not i.startswith("Status: ")]
        dl = next((i[10:] for i in rest if i.startswith("Delivery: ") and STOPPED.match(i[10:])), None)
        if dl is None:
            out[k] = rest or items
            continue
        date = _stop(dl) or next((_stop(i.split(": ", 1)[-1]) for i in rest if _stop(i.split(": ", 1)[-1])), "")
        kept = [i for i in rest if not i.startswith("Delivery: ") and not STOPPED.match(i.split(": ", 1)[-1])]
        out[k] = [f"Delivery: none since {date}" if date and not _stop(dl) else f"Delivery: {dl}"] + kept
    return out


def load(path: Path) -> dict:
    try:
        h = json.loads(Path(path).read_text())
        if isinstance(h, dict) and isinstance(h.get("snapshots"), list):
            return h
    except (OSError, ValueError):
        pass
    return {"version": VERSION, "snapshots": []}


def merge(history: dict, snapshots: dict[str, list[dict]]) -> dict:
    """Add (or replace, same date) the snapshots {date: cells}; keeps the list sorted by date."""
    by_date = {s["date"]: s for s in history["snapshots"]}
    for date, cells in snapshots.items():
        by_date[date] = {"date": date, "bad": problems(cells)}
    history["snapshots"] = [by_date[d] for d in sorted(by_date)]
    history["version"] = VERSION
    history["updated"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return history


def save(history: dict, path: Path) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(history, separators=(",", ":"), ensure_ascii=False))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m ivsmon.alerts")
    sub = ap.add_subparsers(dest="cmd", required=True)
    add = sub.add_parser("add", help="merge snapshots written by tools/backtest.js into the history file")
    add.add_argument("--history", required=True)
    add.add_argument("--snapshot", required=True, help="JSON written by tools/backtest.js --out")
    add.add_argument("--copy-to", help="also write the history file here (e.g. site/data/alerts-history.json)")
    a = ap.parse_args(argv)
    snap = json.loads(Path(a.snapshot).read_text())["snapshots"]
    h = merge(load(Path(a.history)), snap)
    save(h, Path(a.history))
    if a.copy_to:
        save(h, Path(a.copy_to))
    print(f"{len(h['snapshots'])} snapshots in {a.history}; added {', '.join(sorted(snap))}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
