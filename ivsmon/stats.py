"""Summary statistics for residual series (AC minus reference).

The definitions reproduce the ccivs.bkg.bund.de "rapid/residuals" tables exactly
(verified against the x-pole table Aug 2025 – Oct 2026, see tests/test_ccivs.py):

- weights w = 1/sigma², where sigma is the residual sigma, i.e. AC and reference formal
  errors added in quadrature
- offset: weighted mean of the residuals
- sigma:  WRMS / sqrt(n - 1)
- rms:    unweighted RMS of the residuals about the offset
- wrms:   weighted RMS about the offset
- n:      number of residuals used

Formal-error scale factor k (error_scale): residuals about their median, normalized by
sqrt(k²·σ_AC² + σ_ref²) with σ_ref² = σ² − σ_AC², have a robust standard deviation
(1.4826·MAD) of 1. Without a reference error this is k = 1.4826·median(|v − median| / σ_AC).
k > 1: the AC's formal errors are optimistic by that factor. NaN with fewer than 5 residuals,
0 when the reference errors alone explain the scatter.

site/stats.js implements the same formulas; tests/test_core.py pins both to the same numbers.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np


@dataclass(frozen=True)
class Summary:
    offset: float
    sigma: float
    rms: float
    wrms: float
    n: int

    def as_dict(self) -> dict:
        return asdict(self)


def summarize(values, sigmas) -> Summary | None:
    v = np.asarray(values, dtype=float)
    s = np.asarray(sigmas, dtype=float)
    ok = np.isfinite(v) & np.isfinite(s) & (s > 0)
    v, s = v[ok], s[ok]
    if v.size == 0:
        return None
    w = 1.0 / s**2
    offset = float((w * v).sum() / w.sum())
    wrms = float(np.sqrt((w * (v - offset) ** 2).sum() / w.sum()))
    return Summary(
        offset=offset,
        sigma=wrms / np.sqrt(v.size - 1) if v.size > 1 else float("nan"),
        rms=float(np.sqrt(np.mean((v - offset) ** 2))),
        wrms=wrms,
        n=int(v.size),
    )


MIN_SCALE = 5


def _rstd(x):
    # non-finite values (k = 0 with no reference error: division by zero) are left out, as in
    # site/stats.js, whose median ignores them
    a = np.abs(np.asarray(x, dtype=float))
    a = a[np.isfinite(a)]
    return 1.4826 * float(np.median(a)) if a.size else float("nan")


def error_scale(values, formal, sigmas=None) -> float:
    v = np.asarray(values, dtype=float)
    f = np.asarray(formal, dtype=float)
    t = np.full(v.shape, np.nan) if sigmas is None else np.asarray(sigmas, dtype=float)
    ok = np.isfinite(v) & np.isfinite(f) & (f > 0)
    v, f, t = v[ok], f[ok], t[ok]
    if v.size < MIN_SCALE:
        return float("nan")
    c = v - float(np.median(v))
    r2 = np.where(np.isfinite(t), np.maximum(t**2 - f**2, 0.0), 0.0)
    if not (r2 > 0).any():
        return _rstd(c / f)
    def g(k):
        with np.errstate(divide="ignore", invalid="ignore"):
            return _rstd(c / np.sqrt(k * k * f * f + r2))
    if not g(0.0) > 1.0:
        return 0.0
    lo, hi = 0.0, 1.0
    while g(hi) > 1.0 and hi < 1e6:
        hi *= 2.0
    for _ in range(60):
        mid = 0.5 * (lo + hi)
        if g(mid) > 1.0:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)
