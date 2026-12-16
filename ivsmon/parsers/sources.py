"""Radio source positions from an AC session SINEX file.

The per-session solutions of most ACs estimate the position of the observed sources freely:
``SOLUTION/ESTIMATE`` (some ACs: ``SOLUTION/ESTIMATES``) has one ``RS_RA`` and one ``RS_DE`` line per source,
``SOLUTION/APRIORI`` the a priori values the estimate refers to. Checked against real files of 15 ACs (2026-12):

- the unit column says ``rad``; RA is an angle (not time) and the values are absolute positions, not corrections;
- the code column is a per-file index into ``SOURCE/ID`` (``0001``, ``S001`` or ``1``), whose second column is the
  IERS name (``0017+200``): that name is the key between ACs;
- a standard deviation of 0 marks a parameter that was not estimated (IAA fixes about half of its sources);
- the ACs do not share one a priori (ICRF versions differ by up to 0.2 mas), so differences between ACs are taken
  from a common reference position (see ``ivsmon.sources``), not from each file's own a priori.

Files without estimates (the IVS combination, normal equations only) give no sources.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path

from . import sinex

# unit text -> factor to radians (SINEX gives "rad"; the others are tolerated, anything else is skipped)
_UNITS = {"rad": 1.0, "mas": math.pi / 180 / 3600e3, "as": math.pi / 180 / 3600, "deg": math.pi / 180}


@dataclass
class SessionSources:
    """Source positions of one session from one AC. Rows: name -> dict(ra, dec [rad, a priori], dra, ddec [rad,
    estimate minus a priori, None = fixed], sra, sdec [rad, standard deviations, RA not scaled with cos(dec)])."""

    epoch_mjd: float
    rows: dict[str, dict] = field(default_factory=dict)
    icrf: dict[str, str] = field(default_factory=dict)  # IERS name -> ICRF designator (J...)
    skipped_units: int = 0


def _names(lines: list[str]) -> tuple[dict[str, str], dict[str, str]]:
    """SOURCE/ID: code -> IERS name, IERS name -> ICRF designator."""
    names, icrf = {}, {}
    for line in lines:
        t = line.split()
        if len(t) < 2 or t[1].startswith("-"):
            continue
        names[t[0]] = t[1]
        if len(t) > 2 and t[2].startswith("J") and len(t[2]) >= 10:
            icrf[t[1]] = t[2]
    return names, icrf


def _source_params(lines: list[str]) -> tuple[dict[tuple[str, str], tuple[float, float, float]], int]:
    """(type, code) -> (value [rad], std [rad], unit factor) for RS_RA / RS_DE lines; number of lines with an unknown unit."""
    out, bad = {}, 0
    for line in lines:
        t = line.split()
        if len(t) < 9 or t[1] not in ("RS_RA", "RS_DE"):
            continue
        k = _UNITS.get(t[6].lower())
        if k is None:
            bad += 1
            continue
        try:
            val = sinex._float(t[8]) * k
            std = sinex._float(t[9]) * k if len(t) > 9 else 0.0
        except ValueError:
            bad += 1
            continue
        out[(t[1], t[2])] = (val, abs(std), k)
    return out, bad


def read(path: Path | str) -> SessionSources | None:
    """Source estimates of a session file, None when it has none (normal equations only, combination)."""
    blocks = sinex._blocks(sinex._lines(Path(path)))
    est_key = next((k for k in blocks if k in ("SOLUTION/ESTIMATE", "SOLUTION/ESTIMATES")), None)
    if est_key is None or "SOLUTION/APRIORI" not in blocks or "SOURCE/ID" not in blocks:
        return None
    est, bad1 = _source_params(blocks[est_key][1])
    apr, bad2 = _source_params(blocks["SOLUTION/APRIORI"][1])
    names, icrf = _names(blocks["SOURCE/ID"][1])
    epochs = [l.split()[6] for l in blocks.get("SOLUTION/EPOCHS", ("", []))[1] if len(l.split()) >= 7]
    epoch = sorted(sinex._epoch_mjd(e) for e in epochs)[len(epochs) // 2] if epochs else float("nan")
    out = SessionSources(epoch, skipped_units=bad1 + bad2)
    for code, name in names.items():
        ra, de = apr.get(("RS_RA", code)), apr.get(("RS_DE", code))
        if ra is None or de is None:
            continue
        er, ed = est.get(("RS_RA", code)), est.get(("RS_DE", code))
        # a component counts when it was estimated (standard deviation > 0)
        dra = er[0] - ra[0] if er and er[1] > 0 else None
        dde = ed[0] - de[0] if ed and ed[1] > 0 else None
        if dra is None and dde is None:
            continue
        out.rows[name] = {"ra": ra[0], "dec": de[0], "dra": dra, "ddec": dde,
                          "sra": er[1] if dra is not None else None, "sdec": ed[1] if dde is not None else None}
        if name in icrf:
            out.icrf[name] = icrf[name]
    return out if out.rows else None
