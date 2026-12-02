"""Long-term performance evolution for the dashboard (sliding windows).

One-year windows, stepped monthly, from the first data on:

- IVS combined minus C04: WRMS per EOP parameter and session type (R1, R4, VO), and the baseline
  length repeatability at 6000 km of the IVS combined solution per type;
- each AC (S/X sessions R1 + R4): WRMS of AC minus IVS combined for the pole (x and y), UT1 and
  the nutation offsets (dX, dY), and its baseline repeatability at 6000 km;
- each station (IVS combined solution, S/X): WRMS of the Up residuals and the repeatability at
  6000 km of its baselines.

The statistics are those of the site (stats.summarize; the repeatability curve
sqrt(a² + (b·L)²) fitted by least absolute deviations on the same grid as site/stats.js
fitRep, evaluated at 6000 km; per-baseline RMS of the trend residuals about zero).
"""

from __future__ import annotations

from collections import defaultdict

import numpy as np

from . import stats
from .config import Config
from .eop import Residual

WINDOW = 365.25  # days
STEP = 30        # days between window ends
REP_L = 6000.0   # km
MIN_EOP = 8      # sessions per window for an EOP WRMS
MIN_BL_SESSIONS = 5
MIN_BASELINES = 5
SX = ("R1", "R4")



FIT_TOP = 8  # as site/stats.js


def fit_rep(L, w) -> tuple[float, float] | None:
    """(a mm, b mm/km) minimising sum |w - sqrt(a² + (b·L)²)| on the fitRep grid, searched as in
    site/stats.js fitRep: coarse grid (every 4th a, 5th b), then the fine grid around the FIT_TOP
    best coarse points; ties to the smaller a, then b (= the full grid's first minimum; pinned
    against the JS by tests/test_site_fit.py)."""
    L = np.asarray(L, float)
    w = np.asarray(w, float)
    if L.size < MIN_BASELINES:
        return None

    def cost(ia, ib):
        ia, ib = np.asarray(ia), np.asarray(ib)
        model = np.sqrt((ia * 0.25)[..., None] ** 2 + ((ib * 0.05e-3)[..., None] * L) ** 2)
        return np.abs(w - model).sum(axis=-1)

    ca, cb = np.meshgrid(np.arange(0, 121, 4), np.arange(0, 301, 5), indexing="ij")
    ca, cb = ca.ravel(), cb.ravel()
    cc = cost(ca, cb)
    top = np.argsort(cc, kind="stable")[:FIT_TOP]
    cand = set()
    for k in top:
        for ia in range(max(0, ca[k] - 8), min(120, ca[k] + 8) + 1):
            for ib in range(max(0, cb[k] - 10), min(300, cb[k] + 10) + 1):
                cand.add((ia, ib))
    cand = sorted(cand)  # (a, b) order: argmin returns the first, i.e. the smallest a, then b
    ia = np.array([c[0] for c in cand])
    ib = np.array([c[1] for c in cand])
    k = int(np.argmin(cost(ia, ib)))
    return float(ia[k] * 0.25), float(ib[k] * 0.05e-3)


def rep_at(fit, L: float = REP_L) -> float:
    return float(np.hypot(fit[0], fit[1] * L)) if fit else float("nan")


def _wrms0(v: np.ndarray, s: np.ndarray) -> float:
    w = 1 / s ** 2
    return float(np.sqrt((w * v * v).sum() / w.sum()))


def _ends(first: float, last: float) -> np.ndarray:
    return np.arange(first + WINDOW, last + STEP, STEP)


def _round(x: float, nd: int = 2):
    return round(x, nd) if np.isfinite(x) else None


def _eop_series(rows: list[Residual], ends: np.ndarray) -> list:
    """WRMS of the residuals (display units) in each window ending at `ends`."""
    if not rows:
        return [None] * len(ends)
    t = np.array([r.mjd for r in rows])
    v = np.array([r.v for r in rows])
    e = np.array([r.e for r in rows])
    order = np.argsort(t)
    t, v, e = t[order], v[order], e[order]
    out = []
    for end in ends:
        lo, hi = np.searchsorted(t, end - WINDOW), np.searchsorted(t, end)
        st = stats.summarize(v[lo:hi], e[lo:hi]) if hi - lo >= MIN_EOP else None
        out.append(_round(st.wrms, 1) if st else None)
    return out


def _combine(a: list, b: list) -> list:
    """Quadratic mean of two WRMS series (x and y pole, dX and dY)."""
    return [_round(float(np.sqrt((x * x + y * y) / 2)), 1) if x is not None and y is not None else None
            for x, y in zip(a, b)]


def _rep_series(bl: list[dict], smjd: np.ndarray, stype: list, lengths: dict, types, ends) -> list:
    """Baseline repeatability at REP_L km per window, from trf.json-style baseline series
    (windows not fully covered by the SINEX data are left empty)."""
    full = smjd.min() + WINDOW if smjd.size else np.inf
    prep = []
    for s in bl:
        idx = np.array(s["i"])
        keep = np.array([stype[i] in types for i in idx], bool)
        if keep.sum() < MIN_BL_SESSIONS:
            continue
        t = smjd[idx[keep]]
        o = np.argsort(t)
        prep.append((lengths[s["bl"]], t[o], np.array(s["v"], float)[keep][o], np.array(s["s"], float)[keep][o]))
    out = []
    for end in ends:
        if end < full:
            out.append(None)
            continue
        L, w = [], []
        for length, t, v, sg in prep:
            lo, hi = np.searchsorted(t, end - WINDOW), np.searchsorted(t, end)
            if hi - lo >= MIN_BL_SESSIONS:
                L.append(length)
                w.append(_wrms0(v[lo:hi], sg[lo:hi]))
        out.append(_round(rep_at(fit_rep(L, w)), 1) if len(L) >= MIN_BASELINES else None)
    return out


def build(cfg: Config, eop_rows: list[Residual], trf: dict | None) -> dict:
    ivs = cfg.combined_ac
    params = [p for p in ("xpol", "ypol", "ut1", "dx", "dy") if p in cfg.eop_params]
    first = min((r.mjd for r in eop_rows), default=np.nan)
    last = max((r.mjd for r in eop_rows), default=np.nan)
    if trf and trf.get("sessions", {}).get("mjd"):
        first = min(first, min(trf["sessions"]["mjd"]))
        last = max(last, max(trf["sessions"]["mjd"]))
    if not np.isfinite(first):
        return {}
    ends = _ends(first, last)

    by = defaultdict(list)  # (ac, ref, param, type or 'SX') -> residuals
    for r in eop_rows:
        t = cfg.session_type(r.session)
        if t is None:
            continue
        if r.ac == ivs and r.ref in ("C04", "FINALS"):  # the dashboard offers both references
            by[(ivs, r.ref, r.param, t)].append(r)
        elif r.ac != ivs and r.ref == "IVS" and t in SX:
            by[(r.ac, "IVS", r.param, "SX")].append(r)

    types = [t for t in cfg.session_types if any(k[3] == t and k[1] != "FINALS" for k in by)]
    out = {"window_days": WINDOW, "step_days": STEP, "rep_km": REP_L,
           "ends": [round(float(x), 1) for x in ends], "types": types, "params": params,
           "ivs": {}, "acs": {}, "stations": {}}
    out["ivs_finals"] = {}  # the same series against USNO finals2000A (the baselines do not depend on the reference)
    for t in types:
        out["ivs"][t] = {p: _eop_series(by.get((ivs, "C04", p, t), []), ends) for p in params}
        out["ivs_finals"][t] = {p: _eop_series(by.get((ivs, "FINALS", p, t), []), ends) for p in params}

    acs = sorted({k[0] for k in by if k[1] == "IVS"})
    for ac in acs:
        s = {p: _eop_series(by.get((ac, "IVS", p, "SX"), []), ends) for p in params}
        out["acs"][ac] = {"pole": _combine(s.get("xpol", []), s.get("ypol", [])), "ut1": s.get("ut1", [None] * len(ends)),
                          "nut": _combine(s.get("dx", []), s.get("dy", []))}

    if trf:
        smjd = np.array(trf["sessions"]["mjd"], float)
        stype = trf["sessions"]["type"]
        lengths = trf["baselines"]
        bl_by_ac = defaultdict(list)
        for s in trf["bl"]:
            bl_by_ac[s["ac"]].append(s)
        for t in types:
            out["ivs"][t]["blr"] = _rep_series(bl_by_ac.get(ivs, []), smjd, stype, lengths, {t}, ends)
        for ac in out["acs"]:
            out["acs"][ac]["blr"] = _rep_series(bl_by_ac.get(ac, []), smjd, stype, lengths, set(SX), ends)
        # stations of the IVS combined solution (S/X): Up WRMS and the repeatability of their baselines
        for s in trf["pos"]:
            if s["ac"] != ivs:
                continue
            idx = np.array(s["i"])
            keep = np.array([stype[i] in SX for i in idx], bool)
            if keep.sum() < MIN_EOP:
                continue
            rows = [Residual(ivs, "ITRF", "u", "", float(smjd[i]), float(u), float(su), float(su))
                    for i, u, su, k in zip(idx, s["u"], s["su"], keep) if k]
            up = [x if end >= smjd.min() + WINDOW else None for x, end in zip(_eop_series(rows, ends), ends)]
            if not any(x is not None for x in up):
                continue
            mine = [b for b in bl_by_ac.get(ivs, []) if s["st"] in b["bl"].split("-")]
            out["stations"][s["st"]] = {"name": trf["stations"].get(s["st"], s["st"]), "up": up,
                                        "blr": _rep_series(mine, smjd, stype, lengths, set(SX), ends)}
    return out
