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


@dataclass(frozen=True)
class EopRecord:
    """One session's EOP estimate from one AC. Angles in arcsec, UT1-UTC in seconds."""

    ac: str        # AC key from the config, e.g. "dgfi"; the combined solution is config.combined_ac
    session: str   # IVS session code, e.g. "r11234"
    mjd: float     # epoch of the estimate
    values: dict   # param -> value
    sigmas: dict   # param -> formal error


def residuals(records: list[EopRecord], cfg: Config, c04: C04 | None) -> dict:
    """Build the site's eop.json payload: per (ac, reference, param) residual series.

    References are "C04" (interpolated to the AC epoch) and "IVS" (the combined solution
    of the same session). Residual sigmas are the AC formal errors alone, as on ccivs.
    """
    recs = [r for r in records if cfg.session_type(r.session)]
    combined = {r.session: r for r in recs if r.ac == cfg.combined_ac}
    epoch: dict[str, float] = {}
    for r in recs:  # session epoch: the combined solution's if present, else the first seen
        epoch.setdefault(r.session, combined[r.session].mjd if r.session in combined else r.mjd)
    codes = sorted(epoch, key=lambda c: (epoch[c], c))
    index = {c: i for i, c in enumerate(codes)}
    ac_keys = sorted({r.ac for r in recs}, key=lambda a: (a == cfg.combined_ac, a))

    series: dict[tuple, dict] = {}

    def add(ac, ref, param, sess, v, e):
        s = series.setdefault((ac, ref, param), {"ac": ac, "ref": ref, "param": param,
                                                 "i": [], "v": [], "e": []})
        s["i"].append(index[sess])
        s["v"].append(round(float(v) * TO_DISPLAY, 2))
        s["e"].append(round(float(e) * TO_DISPLAY, 2))

    for r in recs:
        for p in cfg.eop_params:
            if p not in r.values or not np.isfinite(r.values[p]):
                continue
            sig = r.sigmas.get(p, np.nan)
            if c04 is not None:
                ref = float(c04.interpolate(r.mjd, p)[0])
                if np.isfinite(ref):
                    add(r.ac, "C04", p, r.session, r.values[p] - ref, sig)
            comb = combined.get(r.session)
            if r.ac != cfg.combined_ac and comb is not None and p in comb.values:
                add(r.ac, "IVS", p, r.session, r.values[p] - comb.values[p], sig)

    return {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "acs": [{"key": a, "name": cfg.analysis_centres.get(a, a.upper())} for a in ac_keys],
        "combined_ac": cfg.combined_ac,
        "session_types": list(cfg.session_types),
        "params": cfg.eop_params,
        "ccivs_url": cfg.ccivs_residual_url,
        "sessions": {
            "code": codes,
            "type": [cfg.session_type(c) for c in codes],
            "mjd": [round(epoch[c], 4) for c in codes],
        },
        "series": list(series.values()),
    }


def write(payload: dict, out: Path, demo: bool = False) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    payload = {**payload, "demo": demo}
    path = out / "eop.json"
    path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
    return path
