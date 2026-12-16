"""EOP records and the AC-minus-reference residual table exported to the website."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .config import Config
from .parsers.c04 import C04

# Factor from the record unit (arcsec / s) to the display unit (µas / µs).
TO_DISPLAY = 1e6
CHECK_NAME = "ACo check"  # display name of the check combination (combine.py)


@dataclass(frozen=True)
class EopRecord:
    """One session's EOP estimate from one AC. Angles in arcsec, UT1-UTC in seconds."""

    ac: str        # AC key from the config, e.g. "dgfi"; the combined solution is config.combined_ac
    session: str   # IVS session code, e.g. "r11234"
    mjd: float     # epoch of the estimate
    values: dict   # param -> value
    sigmas: dict   # param -> formal error


@dataclass(frozen=True)
class Residual:
    """AC minus reference for one session and parameter, in display units (µas / µs).

    `e` is the residual sigma (AC and reference formal errors in quadrature, as on ccivs),
    `f` the AC formal error alone (nan when unknown).
    """

    ac: str
    ref: str       # "IVS" or "C04"
    param: str
    session: str
    mjd: float
    v: float
    e: float
    f: float


def residuals(records: list[EopRecord], cfg: Config, c04: C04 | None,
              refs: dict[str, C04] | None = None, type_of=None) -> list[Residual]:
    """AC − C04 and AC − each series in `refs` (interpolated to the AC epoch, e.g. "FINALS":
    USNO finals2000A), and AC − IVS (combined, same session). `type_of` selects the sessions
    (default: the monitored 24h types)."""
    type_of = type_of or cfg.session_type
    recs = [r for r in records if type_of(r.session)]
    combined = {r.session: r for r in recs if r.ac == cfg.combined_ac}
    epochs = np.array([r.mjd for r in recs])
    series = {"C04": c04, **(refs or {})}
    interp = {}  # interpolate once per reference and parameter, vectorised over all records
    for name, ref in series.items():
        if ref is None:
            continue
        interp[name] = {p: (ref.interpolate(epochs, p), ref.error(epochs, p))
                        for p in cfg.eop_params if p in ref.values}

    out = []
    for k, r in enumerate(recs):
        for p in cfg.eop_params:
            if p not in r.values or not np.isfinite(r.values[p]):
                continue
            sig = r.sigmas.get(p, np.nan)
            for name, by_param in interp.items():
                if p not in by_param:
                    continue
                val, err = by_param[p][0][k], by_param[p][1][k]
                if np.isfinite(val):
                    out.append(Residual(r.ac, name, p, r.session, r.mjd, (r.values[p] - val) * TO_DISPLAY,
                                        np.hypot(sig, err) * TO_DISPLAY, sig * TO_DISPLAY))
            comb = combined.get(r.session)
            if r.ac != cfg.combined_ac and comb is not None and p in comb.values:
                out.append(Residual(r.ac, "IVS", p, r.session, r.mjd,
                                    (r.values[p] - comb.values[p]) * TO_DISPLAY,
                                    np.hypot(sig, comb.sigmas.get(p, np.nan)) * TO_DISPLAY,
                                    sig * TO_DISPLAY))
    return out


def payload(rows: list[Residual], cfg: Config, type_of=None, types=None) -> dict:
    """The site's eop.json: sessions plus one columnar series per (ac, reference, param)."""
    type_of = type_of or cfg.session_type
    types = types if types is not None else cfg.session_types
    rows = [r for r in rows if type_of(r.session)]
    epoch: dict[str, float] = {}
    for r in rows:  # session epoch: the combined solution's if present ...
        if r.ac == cfg.combined_ac:
            epoch[r.session] = r.mjd
    others: dict[str, list[float]] = {}
    for r in rows:  # ... else the median over the ACs (one mislabelled AC solution cannot move it)
        if r.session not in epoch:
            others.setdefault(r.session, []).append(r.mjd)
    for code, m in others.items():
        epoch[code] = float(np.median(m))
    codes = sorted(epoch, key=lambda c: (epoch[c], c))
    index = {c: i for i, c in enumerate(codes)}
    ac_keys = sorted({r.ac for r in rows}, key=lambda a: (a == cfg.combined_ac, a == cfg.check_ac, a))

    def num(x):
        return round(float(x), 2) if np.isfinite(x) else None

    series: dict[tuple, dict] = {}
    for r in rows:
        s = series.setdefault((r.ac, r.ref, r.param), {"ac": r.ac, "ref": r.ref, "param": r.param,
                                                       "i": [], "v": [], "e": [], "f": []})
        s["i"].append(index[r.session])
        s["v"].append(num(r.v))
        s["e"].append(num(r.e))
        s["f"].append(num(r.f))

    return {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "acs": [{"key": a, "name": CHECK_NAME if a == cfg.check_ac else cfg.analysis_centres.get(a, a.upper()),
                 "role": "check" if a == cfg.check_ac else cfg.ac_roles.get(a, "")} for a in ac_keys],
        "combined_ac": cfg.combined_ac,
        "check_ac": cfg.check_ac,
        "session_types": [t for t in types if any(type_of(c) == t for c in codes)],
        "params": cfg.eop_params,
        "ccivs_url": cfg.ccivs_residual_url,
        "sessions": {
            "code": codes,
            "type": [type_of(c) for c in codes],
            "mjd": [round(epoch[c], 4) for c in codes],
        },
        "series": list(series.values()),
    }


def write_json(data: dict, out: Path, name: str, demo: bool = False) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    path = out / name
    path.write_text(json.dumps({**data, "demo": demo}, separators=(",", ":"), ensure_ascii=False))
    return path
