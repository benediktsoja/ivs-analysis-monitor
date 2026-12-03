"""USNO finals2000A (IERS Rapid Service / Prediction Centre) reader.

Fixed-width format (readme.finals2000A): MJD, then for polar motion, UT1-UTC and the
celestial pole offsets dX/dY a flag (I = IERS rapid solution, P = prediction) followed by
value and error. Only rapid (I) values are kept by default; with ``predictions=True`` the UT1
predictions (P) are kept as well, for relative comparisons only (a prediction error is common to
everything compared at the same epoch and cancels in differences). Returns a ``C04`` object
(same units: arcsec and seconds) so it can be used as a reference exactly like C04.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from .c04 import C04

MAS = 1e-3


def _num(s: str) -> float:
    s = s.strip()
    return float(s) if s else np.nan


def read(path: Path | str, predictions: bool = False) -> C04:
    mjd, vals, errs = [], {k: [] for k in ("xpol", "ypol", "ut1", "dx", "dy")}, {k: [] for k in ("xpol", "ypol", "ut1", "dx", "dy")}
    for line in Path(path).read_text().splitlines():
        if len(line) < 79:
            continue
        try:
            m = float(line[7:15])
        except ValueError:
            continue
        pm, ut, nut = line[16], line[57], line[95] if len(line) > 95 else " "
        if ut != "I" and not (predictions and ut == "P"):  # no rapid UT1 yet: predictions from here on
            continue
        mjd.append(m)
        rapid_pm = pm == "I"
        vals["xpol"].append(_num(line[18:27]) if rapid_pm else np.nan)
        errs["xpol"].append(_num(line[27:36]) if rapid_pm else np.nan)
        vals["ypol"].append(_num(line[37:46]) if rapid_pm else np.nan)
        errs["ypol"].append(_num(line[46:55]) if rapid_pm else np.nan)
        vals["ut1"].append(_num(line[58:68]))
        errs["ut1"].append(_num(line[68:78]))
        rapid_nut = nut == "I" and len(line) >= 134
        vals["dx"].append(_num(line[97:106]) * MAS if rapid_nut else np.nan)
        errs["dx"].append(_num(line[106:115]) * MAS if rapid_nut else np.nan)
        vals["dy"].append(_num(line[116:125]) * MAS if rapid_nut else np.nan)
        errs["dy"].append(_num(line[125:134]) * MAS if rapid_nut else np.nan)
    if not mjd:
        raise ValueError(f"{path}: no USNO finals2000A data lines found")
    order = np.argsort(mjd)
    return C04(
        mjd=np.asarray(mjd)[order],
        values={k: np.asarray(v)[order] for k, v in vals.items()},
        errors={k: np.asarray(v)[order] for k, v in errs.items()},
    )
