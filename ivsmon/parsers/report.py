"""IVS session analysis reports (ivsdata/aux/<year>/<session>/<session>-<AC>-analysis-report-*.txt).

The official IVS report and the ACs' contributed reports share one layout: a 'Problems:'
block, 'Session statistics' (observations scheduled, correlated, recoverable, used; session
fit in ps) and a 'Station Performance' table (scheduled / recoverable / used per station, or
MISSED, NOT CORR, NOT USED).
"""

from __future__ import annotations

import re
from pathlib import Path

_FLAGS = ("MISSED", "NOT CORR", "NOT USED")
_VAL = r"(\d+|MISSED|NOT CORR|NOT USED)"
_STATION = re.compile(r"^\s{1,4}(\S(?:.*?\S)?)\s{2,}(\d+)\s+" + _VAL + r"\s+" + _VAL + r"\s+([\d.]+)\s*%")


def _num(s: str):
    return int(s) if s.isdigit() else None


def read(path: Path | str) -> dict:
    """{ac, session, scheduled, correlated, recoverable, used, fit_ps, problems, stations:
    {name: {scheduled, recoverable, used, flag}}}; missing numbers are None."""
    text = Path(path).read_text(errors="replace")
    lines = text.splitlines()
    out = {"ac": None, "session": None, "scheduled": None, "correlated": None, "recoverable": None,
           "used": None, "fit_ps": None, "problems": "", "stations": {}}
    m = re.search(r"^\s*(\S+)\s+Analysis Report for\s+(\S+)", text, re.M | re.I)
    if m:
        out["ac"], out["session"] = m.group(1), m.group(2).lower()
    for key in ("scheduled", "correlated", "recoverable", "used"):
        m = re.search(r"^\s*(?:Observations:)?\s*(\d+)\s+" + key + r"\b", text, re.M | re.I)
        if m:
            out[key] = int(m.group(1))
    m = re.search(r"Session fit:\s*([\d.]+)\s*ps", text, re.I)
    if m:
        out["fit_ps"] = float(m.group(1))
    # Problems: from 'Problems:' to the next section header ('Parameterization comments', ...)
    m = re.search(r"^Problems:(.*?)^(?:Parameteri[sz]ation comments|Other comments|-{5,})", text, re.M | re.S | re.I)
    if m:
        out["problems"] = re.sub(r"\s+", " ", m.group(1)).strip()
    # station table between 'Station Performance' and the '----' line before the totals
    try:
        start = next(i for i, l in enumerate(lines) if re.match(r"\s*Station Performance", l, re.I))
    except StopIteration:
        return out
    for line in lines[start + 1:]:
        if re.match(r"\s*-{5,}", line) and out["stations"]:
            break
        m = _STATION.match(line)
        if not m or m.group(1).lower().startswith("station total"):
            continue
        rec, used = m.group(3), m.group(4)
        flag = next((f for f in _FLAGS if f in (rec, used)), "")
        out["stations"][m.group(1).strip()] = {"scheduled": int(m.group(2)), "recoverable": _num(rec),
                                               "used": _num(used), "flag": flag}
    return out
