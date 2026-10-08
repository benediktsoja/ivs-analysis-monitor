"""Synthetic EOP data so the website can be developed and previewed without network access.

Per-AC x-pole offsets and scatter are loosely based on the ccivs rapid/residuals table
(Aug 2025 – Oct 2026). Nothing here is real data; the site shows a DEMO banner.
"""

from __future__ import annotations

from datetime import date, timedelta

import numpy as np

from .config import Config
from .eop import EopRecord
from .parsers.c04 import C04

# AC: (x-pole offset µas, scatter µas, formal error µas)
_AC_PROFILE = {
    "asi": (35, 95, 60), "aus": (57, 130, 80), "bkg": (-21, 135, 70), "dgfi": (27, 110, 65),
    "gfz": (17, 65, 45), "gsfc": (-11, 85, 50), "ige": (40, 135, 75), "nma": (19, 135, 70),
    "opa": (126, 120, 90), "oso": (28, 105, 60), "uav": (-16, 88, 55), "usno": (-38, 100, 55),
    "vie": (-53, 130, 70),
}

_MJD0 = date(1858, 11, 17)


def _mjd(d: date) -> float:
    return float((d - _MJD0).days)


def _truth(mjd: np.ndarray) -> dict[str, np.ndarray]:
    t = (mjd - 59000.0) / 365.25
    return {
        "xpol": 0.15 * np.cos(2 * np.pi * t / 1.19) + 0.08 * np.cos(2 * np.pi * t),
        "ypol": 0.35 + 0.15 * np.sin(2 * np.pi * t / 1.19) + 0.08 * np.sin(2 * np.pi * t),
        "ut1": -0.2 + 0.0004 * np.sin(2 * np.pi * mjd / 13.66) + 0.02 * np.sin(2 * np.pi * t),
        "dx": 1e-4 * np.sin(2 * np.pi * t / 1.2),
        "dy": -1e-4 * np.cos(2 * np.pi * t / 1.2),
    }


def _sessions(cfg: Config, end: date) -> list[tuple[str, float]]:
    out = []
    d, n = cfg.start_date, {"R1": 0, "R4": 0, "VO": 0}
    while d <= end:
        wd = d.weekday()
        if wd == 0:
            out.append((f"r1{900 + n['R1']:04d}", _mjd(d) + 0.5)); n["R1"] += 1
        elif wd == 3:
            out.append((f"r4{900 + n['R4']:04d}", _mjd(d) + 0.5)); n["R4"] += 1
        elif wd == 2 and d.year >= 2022 and d.isocalendar()[1] % 2 == 0:
            out.append((f"vo{2000 + n['VO']:04d}", _mjd(d) + 0.5)); n["VO"] += 1
        d += timedelta(days=1)
    return [s for s in out if cfg.session_type(s[0])]


def generate(cfg: Config, end: date | None = None, seed: int = 1) -> tuple[list[EopRecord], C04]:
    rng = np.random.default_rng(seed)
    end = end or date.today()
    days = np.arange(_mjd(cfg.start_date) - 10, _mjd(end) + 10)
    truth_days = _truth(days)
    c04 = C04(mjd=days, values=truth_days, errors={k: np.full(days.shape, 3e-5) for k in truth_days})

    records = []
    scale = {"xpol": 1e-6, "ypol": 1e-6, "ut1": 1e-6 / 15, "dx": 1e-6, "dy": 1e-6}
    for code, mjd in _sessions(cfg, end):
        vgos = code.startswith("vo")
        truth = {k: float(v[0]) for k, v in _truth(np.array([mjd])).items()}
        comb_vals, comb_sig = {}, {}
        for p in truth:
            comb_vals[p] = truth[p] + rng.normal(0, 40) * scale[p]
            comb_sig[p] = 35 * scale[p]
        records.append(EopRecord(cfg.combined_ac, code, mjd, comb_vals, comb_sig))
        for ac, (off, scat, sig) in _AC_PROFILE.items():
            if rng.random() < 0.12:  # missing submissions
                continue
            f = 0.6 if vgos else 1.0
            vals, sigs = {}, {}
            for p in truth:
                o = off * {"xpol": 1.0, "ypol": -0.5, "ut1": 0.3, "dx": 0.2, "dy": -0.2}[p]
                noise = rng.normal(0, scat * f) if rng.random() > 0.02 else rng.normal(0, 8 * scat)
                vals[p] = comb_vals[p] + (o + noise) * scale[p]
                sigs[p] = sig * f * rng.uniform(0.7, 1.3) * scale[p]
            records.append(EopRecord(ac, code, mjd + rng.normal(0, 0.01), vals, sigs))
    return records, c04
