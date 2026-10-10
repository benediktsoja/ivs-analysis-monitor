"""IERS 20u24 C04 (eopc04.1962-now, the 20 C04 series aligned to ITRF2020-u2024 since
version 4 of 2026-02-05) reader and interpolation to session epochs."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .zonal import ut1_zonal

# Columns of the C04 file after YR MM DD HH:
# MJD x(") y(") UT1-UTC(s) dX(") dY(") xrt yrt LOD(s) then the same 8 errors.
_VALUE_COLS = {"mjd": 4, "xpol": 5, "ypol": 6, "ut1": 7, "dx": 8, "dy": 9}
_ERROR_COLS = {"xpol": 13, "ypol": 14, "ut1": 15, "dx": 16, "dy": 17}


@dataclass
class C04:
    mjd: np.ndarray
    values: dict[str, np.ndarray]  # xpol, ypol, dx, dy in arcsec; ut1 = UT1-UTC in s
    errors: dict[str, np.ndarray]

    def interpolate(self, mjd, param: str) -> np.ndarray:
        """Cubic (4-point Lagrange) interpolation of `param` to the epochs `mjd`.

        UT1-UTC: leap seconds and the zonal tides (5 d - 18.6 y) are removed before interpolating
        and restored at the epoch, as recommended by the IERS EOP Centre (interp.f, UT1R.f);
        linear interpolation of raw UT1 would leave ~20 µs errors from the 13.7 d and 27.6 d terms.
        """
        y = self.values[param]
        if param == "ut1":
            # IERS EOP Centre procedure: leap seconds and zonal tides out, interpolate the smooth
            # UT1R, both back in at the epoch (zonal.py)
            if getattr(self, "_ut1r", None) is None:  # computed once per series
                steps = _leap_steps(y)
                self._ut1r = (steps, y - steps - ut1_zonal(self.mjd))
            steps, smooth = self._ut1r
            return _lagrange4(self.mjd, smooth, mjd) + ut1_zonal(mjd) + _step_at(self.mjd, steps, mjd)
        return _lagrange4(self.mjd, y, mjd)

    def error(self, mjd, param: str) -> np.ndarray:
        """Formal error of `param` at `mjd`: the error of the day the epoch falls on (as ccivs does;
        interpolating between days differs from ccivs by up to 50 µs in UT1 where errors jump)."""
        xi = np.atleast_1d(np.asarray(mjd, dtype=float))
        idx = np.clip(np.searchsorted(self.mjd, xi, side="right") - 1, 0, len(self.mjd) - 1)
        return self.errors[param][idx]


def read(path: Path | str) -> C04:
    rows = []
    for line in Path(path).read_text().splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 18:
            continue
        try:
            rows.append([float(p) for p in parts[:20]])
        except ValueError:
            continue
    if not rows:
        raise ValueError(f"{path}: no C04 data lines found")
    a = np.array(rows)
    order = np.argsort(a[:, _VALUE_COLS["mjd"]])
    a = a[order]
    return C04(
        mjd=a[:, _VALUE_COLS["mjd"]],
        values={k: a[:, c] for k, c in _VALUE_COLS.items() if k != "mjd"},
        errors={k: a[:, c] for k, c in _ERROR_COLS.items()},
    )


def _leap_steps(ut1_utc: np.ndarray) -> np.ndarray:
    """Cumulative leap-second steps (±1 s each) found as jumps in UT1-UTC."""
    jumps = np.diff(ut1_utc)
    leaps = np.where(jumps > 0.5, 1.0, np.where(jumps < -0.5, -1.0, 0.0))  # a negative leap second too
    return np.concatenate([[0.0], np.cumsum(leaps)])


def _step_at(x: np.ndarray, steps: np.ndarray, xi) -> np.ndarray:
    # A leap second applies from 0h UTC of the day whose C04 row first shows it.
    idx = np.clip(np.searchsorted(x, np.asarray(xi, dtype=float), side="right") - 1, 0, len(x) - 1)
    return steps[idx]


def _lagrange4(x: np.ndarray, y: np.ndarray, xi) -> np.ndarray:
    xi = np.atleast_1d(np.asarray(xi, dtype=float))
    out = np.full(xi.shape, np.nan)
    inside = (xi >= x[1]) & (xi <= x[-2])  # keep the 4-point stencil centred
    j = np.clip(np.searchsorted(x, xi[inside]) - 2, 0, len(x) - 4)
    xs = np.stack([x[j + k] for k in range(4)], axis=1)
    ys = np.stack([y[j + k] for k in range(4)], axis=1)
    t = xi[inside][:, None]
    acc = np.zeros(t.shape[0])
    for k in range(4):
        basis = np.ones(t.shape[0])
        for m in range(4):
            if m != k:
                basis *= (t[:, 0] - xs[:, m]) / (xs[:, k] - xs[:, m])
        acc += basis * ys[:, k]
    out[inside] = acc
    return out
