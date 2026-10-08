"""VO sessions from the ccivs VGOS residual CSVs.

ccivs publishes no VGOS eoxy series, only per-AC residuals (about the last two years):
``plotly_<AC>.<param>`` (combined minus AC) and ``plotly_<AC>.c04.<param>`` (C04 minus AC).
The AC formal error is not given separately; for the C04 files it is recovered by removing
the C04 formal error from the residual sigma.
"""

from __future__ import annotations

import logging
import re
from pathlib import Path

import numpy as np

from .config import Config
from .eop import Residual
from .parsers import ccivs
from .parsers.c04 import C04

log = logging.getLogger(__name__)

_NAME = re.compile(r"^plotly_([A-Za-z]+)\.(c04\.)?([A-Za-z0-9]+)$")


def residuals(folder: Path, cfg: Config, c04: C04 | None, refs: dict[str, C04] | None = None) -> list[Residual]:
    """AC − IVS VGOS combination and AC − C04 from ccivs; with `refs` (e.g. FINALS:
    finals2000A) also AC − ref, rebuilt as (AC − C04) + (C04 − ref) with our C04 at the epoch.
    That is exact when ccivs uses the same C04, as it does for the R1/R4 series (tests)."""
    out = []
    for path in sorted(folder.glob("plotly_*")):
        m = _NAME.match(path.name)
        if not m:
            continue
        ac = cfg.ac_key(m.group(1))
        param = ccivs.CCIVS_PARAMS.get(m.group(3))
        if ac is None or param is None or param not in cfg.eop_params:
            continue
        ref = "C04" if m.group(2) else "IVS"
        rows = [r for r in ccivs.read_residual_csv(path) if cfg.session_type(r.session) == "VO"]
        if not rows:
            continue
        mjd = np.array([r.mjd for r in rows])
        f = np.full(mjd.shape, np.nan)
        if ref == "C04" and c04 is not None:
            c04_sig = c04.error(mjd, param) * 1e6
            e = np.array([r.sigma for r in rows])
            f = np.sqrt(np.clip(e**2 - c04_sig**2, 0, None))
        out += [Residual(ac, ref, param, r.session, r.mjd, r.value, r.sigma, fk)
                for r, fk in zip(rows, f)]
        if ref == "C04" and c04 is not None:
            base = c04.interpolate(mjd, param)
            for name, other in (refs or {}).items():
                if param not in other.values:
                    continue
                d = (base - other.interpolate(mjd, param)) * 1e6   # C04 − ref
                e_ref = other.error(mjd, param) * 1e6
                out += [Residual(ac, name, param, r.session, r.mjd, r.value + dk, float(np.hypot(fk, ek)), fk)
                        for r, fk, dk, ek in zip(rows, f, d, e_ref) if np.isfinite(dk)]
    log.info("vgos: %d residuals from %s", len(out), folder)
    return out
