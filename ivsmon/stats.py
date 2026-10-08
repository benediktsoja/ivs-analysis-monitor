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
