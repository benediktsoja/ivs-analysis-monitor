"""Reader for AC Intensive UT1 series (.eopi, IVS data centres ivsproducts/eopi/).

The ACs use three layouts (IVS-EOP 3.x with +DATA block, GETPAR 2.1, OPA's own) but the same
column order: epoch [MJD], xPol, yPol, dUT1 [s], dX, dY, five sigmas (sig_UT is the 9th
column), wRMS, correlations (three or four), nObs, session code, span. Missing values are NA, -0 or 0.
OPA gives UT1-TAI; it is converted to UT1-UTC with the leap-second table.
"""

from __future__ import annotations

import gzip
from pathlib import Path

import numpy as np

from ..eop import EopRecord

# TAI-UTC from the given MJD on (leap seconds since 2009).
_TAI_UTC = [(54832, 34.0), (56109, 35.0), (57204, 36.0), (57754, 37.0)]


def tai_utc(mjd: float) -> float:
    out = 33.0
    for start, v in _TAI_UTC:
        if mjd >= start:
            out = v
    return out


def _f(s: str) -> float:
    try:
        x = float(s)
    except ValueError:
        return np.nan
    return x


def read(path: Path | str, ac: str, min_mjd: float = 0.0) -> list[EopRecord]:
    path = Path(path)
    opener = gzip.open if path.suffix == ".gz" else open
    best: dict[str, EopRecord] = {}
    nob: dict[str, int] = {}
    with opener(path, "rt", errors="replace") as fh:
        for line in fh:
            if not line.strip() or line[0] in "#%+-":
                continue
            p = line.split()
            if len(p) < 17:
                continue
            mjd = _f(p[0])
            if not np.isfinite(mjd) or mjd < min_mjd or mjd <= 0:
                continue
            ut1, sig = _f(p[3]), _f(p[8])
            if not np.isfinite(ut1) or ut1 == 0:
                continue
            if ut1 < -10:  # UT1-TAI
                ut1 += tai_utc(mjd)
            if not sig > 0:
                sig = np.nan
            # The session code follows nObs; OPA files have one correlation column fewer.
            k = next((i for i in range(12, min(20, len(p))) if p[i][:1].isalpha() and p[i].upper() not in ("NA", "NAN")), None)
            if k is None:
                continue
            code = p[k].lower()
            try:
                nobs = int(p[k - 1])
            except ValueError:
                nobs = 0
            rec = EopRecord(ac=ac, session=code, mjd=mjd, values={"ut1": ut1}, sigmas={"ut1": sig})
            # Some files list a session more than once: VGOS Intensives with the solution of all
            # baselines plus one per baseline (GSI), or two solutions. Keep the one with the most
            # observations (the whole session), then the more precise one.
            old = best.get(code)
            if old is None or nobs > nob[code] or (nobs == nob[code] and np.isfinite(sig) and not old.sigmas["ut1"] <= sig):
                best[code] = rec
                nob[code] = nobs
    return list(best.values())


def ac_from_filename(name: str) -> str:
    """'usn2025b.eopi.gz' -> 'usn', 'gsiint2d.eopi.gz' -> 'gsi'."""
    return name[:3].lower()
