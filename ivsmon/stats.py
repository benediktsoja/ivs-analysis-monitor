"""Summary statistics for residual series (AC minus reference).

The definitions mirror the ccivs.bkg.bund.de "rapid/residuals" tables:

- offset: weighted mean of the residuals, weights 1/sigma²
- sigma:  formal error of that weighted mean (sqrt(1/sum(w)))
- rms:    plain RMS of the residuals (offset not removed)
- wrms:   weighted RMS about the offset
- n:      number of residuals used

site/app.js implements the same formulas; tests/test_stats.py pins both to the same numbers.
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
    sw = w.sum()
    offset = float((w * v).sum() / sw)
    return Summary(
        offset=offset,
        sigma=float(np.sqrt(1.0 / sw)),
        rms=float(np.sqrt(np.mean(v**2))),
        wrms=float(np.sqrt((w * (v - offset) ** 2).sum() / sw)),
        n=int(v.size),
    )


def outliers(values, sigmas, k: float = 3.0) -> np.ndarray:
    """Boolean mask of residuals deviating more than k·WRMS from the offset."""
    v = np.asarray(values, dtype=float)
    summ = summarize(v, sigmas)
    if summ is None or summ.n < 3:
        return np.zeros(v.shape, dtype=bool)
    return np.abs(v - summ.offset) > k * summ.wrms
