"""VO sessions from the ccivs VGOS residual CSVs.

ccivs publishes no VGOS eoxy series, only per-AC residuals (about the last two years):
``plotly_<AC>.<param>`` (combined minus AC) and ``plotly_<AC>.c04.<param>`` (C04 minus AC).
The AC formal error is not given separately; it is recovered from the residual sigmas of
AC − IVS, AC − C04 and IVS − C04 of the same session (see _formal_errors).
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


def _formal_errors(files: dict[tuple, dict], combi: str) -> dict[tuple, float]:
    """Formal errors (session, param, ac) -> sigma from the three ccivs residual sigmas.

    Per session and parameter: A = σ²_AC + σ²_IVS (AC − IVS), B = σ²_AC + σ²_C04 (AC − C04),
    D = σ²_IVS + σ²_C04 (IVS − C04), so σ²_IVS = (A − B + D) / 2 for every AC (median over ACs)
    and σ²_AC = A − σ²_IVS: no C04 error model needed."""
    out = {}
    params = {p for (_, p, _) in files}
    for param in params:
        d = files.get((combi, param, "C04"), {})
        ivs2: dict[str, list[float]] = {}
        for (ac, p, ref), rows in files.items():
            if p != param or ref != "IVS" or ac == combi:
                continue
            b = files.get((ac, param, "C04"), {})
            for s, r in rows.items():
                if s in b and s in d:
                    ivs2.setdefault(s, []).append((r.sigma**2 - b[s].sigma**2 + d[s].sigma**2) / 2)
        sig_ivs = {s: float(np.median(v)) for s, v in ivs2.items()}
        for s, v in sig_ivs.items():
            out[(s, param, combi)] = np.sqrt(v) if v > 0 else np.nan
        for (ac, p, ref), rows in files.items():
            if p != param or ref != "IVS" or ac == combi:
                continue
            for s, r in rows.items():
                if s in sig_ivs:
                    a2 = r.sigma**2 - sig_ivs[s]
                    out[(s, param, ac)] = np.sqrt(a2) if a2 > 0 else np.nan
    return out


def residuals(folder: Path, cfg: Config, c04: C04 | None, refs: dict[str, C04] | None = None) -> list[Residual]:
    """AC − IVS VGOS combination and AC − C04 from ccivs; with `refs` (e.g. FINALS:
    finals2000A) also AC − ref, rebuilt as (AC − C04) + (C04 − ref) with our C04 at the epoch.
    For the R1/R4 series our AC − C04 reproduces ccivs exactly for the pole; UT1 and dX/dY differ
    by ~1.5 µs / ~2.5 µas rms (ccivs interpolates C04 slightly differently), and so does this."""
    files: dict[tuple, dict] = {}   # (ac, param, ref) -> {session: row}
    for path in sorted(folder.glob("plotly_*")):
        m = _NAME.match(path.name)
        if not m:
            continue
        ac = cfg.ac_key(m.group(1))
        param = ccivs.CCIVS_PARAMS.get(m.group(3))
        if ac is None or param is None or param not in cfg.eop_params:
            continue
        ref = "C04" if m.group(2) else "IVS"
        rows = {r.session: r for r in ccivs.read_residual_csv(path) if cfg.session_type(r.session) == "VO"}
        if rows:
            files[(ac, param, ref)] = rows
    formal = _formal_errors(files, cfg.combined_ac)

    out = []
    for (ac, param, ref), by_session in sorted(files.items()):
        rows = list(by_session.values())
        mjd = np.array([r.mjd for r in rows])
        f = np.array([formal.get((r.session, param, ac), np.nan) for r in rows])
        if ref == "C04" and c04 is not None:
            # fallback where the three sigmas are not all available: remove our C04 error
            c04_sig = c04.error(mjd, param) * 1e6
            e = np.array([r.sigma for r in rows])
            f = np.where(np.isfinite(f), f, np.sqrt(np.clip(e**2 - c04_sig**2, 0, None)))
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
