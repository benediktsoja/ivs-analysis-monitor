"""Zonal tides in UT1 (periods 5 d to 18.6 y), for interpolating UT1 between daily values.

UT1 interpolation per the IERS EOP Centre (Gazette 13; UT1R.f, interp.f): remove the zonal
tides (UT1 -> UT1R), interpolate the smooth UT1R with 4-point Lagrange, restore the tides at the
epoch. The short-period terms (27.6, 13.7, 9.1, 7.1, 5.6 d) are what daily interpolation cannot
follow. Model: Yoder et al. (1981, JGR 86, 881, Table 1) with k = 0.94, as in the IERS EOP
Centre's UT1R.f (hpiers.obspm.fr/iers/models/UT1R.f). The IERS Conventions 2010 model
(RG_ZONT2, Table 8.1) differs slightly in amplitudes; for interpolation only the removed and
restored signal matters, so the difference is negligible.

The sub-daily (ocean tide, libration) terms of interp.f are not added: VLBI 24h and Intensive
EOP are session averages without them, like C04 and finals2000A (ccivs does not add them
either: with them, our AC - C04 UT1 would differ from ccivs by ~24 µs rms).
"""

from __future__ import annotations

import numpy as np

# Multipliers of the Delaunay arguments (l, l', F, D, Omega) and amplitude in 1e-7 s of UT1
# (sine term; ut1_zonal returns +k*amp*sin(arg), the tidal UT1 variation that is removed before and restored after interpolation), Yoder et al. 1981, Table 1, 62 terms.
_TERMS = np.array([
    ( 1,  0,  2,  2,  2,      -25.0),
    ( 2,  0,  2,  0,  1,      -43.0),
    ( 2,  0,  2,  0,  2,     -105.0),
    ( 0,  0,  2,  2,  1,      -54.0),
    ( 0,  0,  2,  2,  2,     -131.0),
    ( 1,  0,  2,  0,  0,      -41.0),
    ( 1,  0,  2,  0,  1,     -437.0),
    ( 1,  0,  2,  0,  2,    -1056.0),
    ( 3,  0,  0,  0,  0,      -19.0),
    (-1,  0,  2,  2,  1,      -87.0),
    (-1,  0,  2,  2,  2,     -210.0),
    ( 1,  0,  0,  2,  0,      -81.0),
    ( 2,  0,  2, -2,  2,       23.0),
    ( 0,  1,  2,  0,  2,       27.0),
    ( 0,  0,  2,  0,  0,     -318.0),
    ( 0,  0,  2,  0,  1,    -3413.0),
    ( 0,  0,  2,  0,  2,    -8252.0),
    ( 2,  0,  0,  0, -1,       23.0),
    ( 2,  0,  0,  0,  0,     -360.0),
    ( 2,  0,  0,  0,  1,       19.0),
    ( 0, -1,  2,  0,  2,      -26.0),
    ( 0,  0,  0,  2, -1,       50.0),
    ( 0,  0,  0,  2,  0,     -781.0),
    ( 0,  0,  0,  2,  1,      -56.0),
    ( 0, -1,  0,  2,  0,      -54.0),
    ( 1,  0,  2, -2,  1,       53.0),
    ( 1,  0,  2, -2,  2,      107.0),
    ( 1,  1,  0,  0,  0,       42.0),
    (-1,  0,  2,  0,  0,       50.0),
    (-1,  0,  2,  0,  1,      188.0),
    (-1,  0,  2,  0,  2,      463.0),
    ( 1,  0,  0,  0, -1,      568.0),
    ( 1,  0,  0,  0,  0,    -8788.0),
    ( 1,  0,  0,  0,  1,      579.0),
    ( 0,  0,  0,  1,  0,       50.0),
    ( 1, -1,  0,  0,  0,      -59.0),
    (-1,  0,  0,  2, -1,      125.0),
    (-1,  0,  0,  2,  0,    -1940.0),
    (-1,  0,  0,  2,  1,      140.0),
    ( 1,  0, -2,  2, -1,       19.0),
    (-1, -1,  0,  2,  0,      -91.0),
    ( 0,  2,  2, -2,  2,      -61.0),
    ( 0,  1,  2, -2,  1,       35.0),
    ( 0,  1,  2, -2,  2,    -2005.0),
    ( 0,  0,  2, -2,  0,      267.0),
    ( 0,  0,  2, -2,  1,     1245.0),
    ( 0,  0,  2, -2,  2,   -51327.0),
    ( 0,  2,  0,  0,  0,     -206.0),
    ( 2,  0,  0, -2, -1,       52.0),
    ( 2,  0,  0, -2,  0,     -582.0),
    ( 2,  0,  0, -2,  1,       39.0),
    ( 0, -1,  2, -2,  1,      -48.0),
    ( 0,  1,  0,  0, -1,       98.0),
    ( 0, -1,  2, -2,  2,      881.0),
    ( 0,  1,  0,  0,  0,   -16339.0),
    ( 0,  1,  0,  0,  1,     -147.0),
    ( 1,  0,  0, -1,  0,       37.0),
    ( 2,  0, -2,  0,  0,     -146.0),
    (-2,  0,  2,  0,  1,      449.0),
    (-1,  1,  0,  1,  0,       43.0),
    ( 0,  0,  0,  0,  2,     8404.0),
    ( 0,  0,  0,  0,  1, -1720500.0),
])
_K = 0.94
_AP = np.radians([134.9629, 357.5254, 93.2728, 297.8503, 125.0433])            # at J2000.0
_AD = np.radians([13.06499295, 0.985600258, 13.22935027, 12.19074911, -0.05295381])  # per day


def ut1_zonal(mjd) -> np.ndarray:
    """Zonal tidal variation of UT1 in seconds at `mjd` (UT1R = UT1 - ut1_zonal)."""
    t = np.atleast_1d(np.asarray(mjd, dtype=float))[:, None] - 51544.5
    arg = (_TERMS[None, :, :5] * (_AP + _AD * t[:, :, None])).sum(-1)
    return (_K * _TERMS[:, 5] * 1e-7 * np.sin(np.mod(arg, 2 * np.pi))).sum(-1)
