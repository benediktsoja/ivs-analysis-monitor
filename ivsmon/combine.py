"""ACo check combination: a second, independent EOP combination of the AC series, built here from the
ACs' own session values (level 1: EOP level; no normal equations).

Per session and parameter the AC values are weighted with 1/(k·σ)², where σ is the AC's formal error and
k its formal-error scale factor (AC − C04, ``stats.error_scale``: the factor that makes the formal errors
match the observed scatter). ACs further than ``CLIP`` robust standard deviations from the median of the
session are left out. The result is the weighted mean; its error is the formal error of the mean scaled by
the Birge ratio sqrt(max(1, χ²/(n−1))), because the ACs analyse the same observations and agree less well
than their errors suggest. Sessions need at least ``MIN_ACS`` ACs per parameter.

The product is a validation of the official IVS combination (Combination Centre), not an IVS product.
"""

from __future__ import annotations

import numpy as np

from .config import Config
from .eop import EopRecord, Residual
from .stats import error_scale

MIN_ACS = 4
CLIP = 4.0   # robust standard deviations
K_MIN, K_MAX = 0.5, 10.0  # limits of the formal-error scale factor


def scale_factors(rows: list[Residual], cfg: Config) -> dict[tuple[str, str], float]:
    """k per (AC, parameter) from the AC − C04 residuals (NaN → 1)."""
    by: dict[tuple[str, str], list[Residual]] = {}
    for r in rows:
        if r.ref == "C04" and r.ac != cfg.combined_ac:
            by.setdefault((r.ac, r.param), []).append(r)
    out = {}
    for key, rs in by.items():
        k = error_scale([r.v for r in rs], [r.f for r in rs], [r.e for r in rs])
        out[key] = float(np.clip(k, K_MIN, K_MAX)) if np.isfinite(k) else 1.0
    return out


def combine(records: list[EopRecord], rows: list[Residual], cfg: Config) -> list[EopRecord]:
    """The check combination as EopRecords of the pseudo-AC ``cfg.check_ac``."""
    sessions: dict[str, list[EopRecord]] = {}
    for r in records:
        if r.ac not in (cfg.combined_ac, cfg.check_ac) and cfg.session_type(r.session):
            sessions.setdefault(r.session, []).append(r)
    k = scale_factors([r for r in rows if r.session in sessions], cfg)
    out = []
    for code, recs in sessions.items():
        values, sigmas = {}, {}
        for p in cfg.eop_params:
            v, s = [], []
            for r in recs:
                x, e = r.values.get(p, np.nan), r.sigmas.get(p, np.nan)
                if np.isfinite(x) and np.isfinite(e) and e > 0:
                    v.append(x)
                    s.append(e * k.get((r.ac, p), 1.0))
            if len(v) < MIN_ACS:
                continue
            v, s = np.array(v), np.array(s)
            med = np.median(v)
            keep = np.abs(v - med) <= CLIP * max(1.4826 * np.median(np.abs(v - med)), np.median(s))
            if keep.sum() < MIN_ACS:
                continue
            v, w = v[keep], 1.0 / s[keep] ** 2
            m = float((w * v).sum() / w.sum())
            chi2 = float((w * (v - m) ** 2).sum() / (len(v) - 1))
            values[p] = m
            sigmas[p] = float(np.sqrt(1.0 / w.sum()) * np.sqrt(max(1.0, chi2)))
        if values:
            out.append(EopRecord(cfg.check_ac, code, float(np.median([r.mjd for r in recs])), values, sigmas))
    return out
