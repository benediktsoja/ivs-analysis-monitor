"""ACo at the station level: a generalized-least-squares combination of the AC SINEX solutions with full
covariances, so that station-to-station correlations (and with them baseline and scale errors) are modelled.

Per session each AC solution is moved onto the ITRF (translation + rotation over its datum stations,
``trf.prepare``; the scale stays the AC's) and written as east / north / up offsets from the ITRF position
of every station (mm). The AC's covariance is then the S-transformed formal covariance, rotated to ENU.

Stochastic model of AC i (this is where the formal errors are not taken as given):

    V_i = k_i² C_i + φ_i² F_i          C_i: formal covariance (full), F_i = diag(s_e², s_n², s_u²)

k_i scales the formal covariance (keeps its correlations), F_i is a white noise floor per component that the
formal errors do not know (start values from the independent per-component fit of ``combine._solve``), φ_i
scales that floor. k_i and φ_i are fitted per AC and session type by maximum likelihood of the leave-one-out
residuals d_i = x_i − x̂_(−i) ~ N(0, V_i + Q_i), Q_i the covariance of the combination of the other ACs, and
iterated with the weights.

Combination: x̂ = (Σ P_iᵀ V_i⁻¹ P_i)⁻¹ Σ P_iᵀ V_i⁻¹ x_i, covariance (Σ P_iᵀ V_i⁻¹ P_i)⁻¹ over all stations seen
by at least ``MIN_ACS`` ACs (P_i selects the stations of AC i). Outliers: single components beyond 4σ of the
independent fit are dropped before, and an AC whose leave-one-out residual vector has a χ² beyond 4σ of its
degrees of freedom (a coherent deviation: scale, a rotated network) is left out of that session.

The common part of the error (the ACs analyse the same observations) is calibrated afterwards in
``trf.analyse`` from the baseline-length repeatability of ACo itself (factor γ ≥ 1 per session type).
"""

from __future__ import annotations

import logging

import numpy as np

from .config import Config
from .eop import Residual

log = logging.getLogger(__name__)

MIN_ACS = 4
CLIP = 4.0
OUTER = 2          # weight / error-model iterations
STATION_CLIP = 5.0   # station left out of a session beyond this many robust σ of its own offsets (≈2 % of station-sessions)
STATION_MIN = 20     # sessions needed for that screening
FIT_VECTORS = 60   # leave-one-out vectors per (AC, type) for the likelihood fit
K_GRID = np.geomspace(0.5, 8.0, 12)
PHI_GRID = np.geomspace(0.25, 4.0, 11)


def _chol_solve(S: np.ndarray, d: np.ndarray) -> tuple[float, float]:
    """(log det S, dᵀ S⁻¹ d) by Cholesky; inf when S is not positive definite."""
    try:
        L = np.linalg.cholesky(S)
    except np.linalg.LinAlgError:
        return np.inf, np.inf
    z = np.linalg.solve(L, d)
    return 2.0 * float(np.log(np.diag(L)).sum()), float(z @ z)


class _Sol:
    """One AC solution of one session in ENU: kept elements (index into the union vector), values, covariance."""

    __slots__ = ("ac", "idx", "x", "C", "comp", "type", "on")

    def __init__(self, ac, idx, x, C, comp, typ):
        self.ac, self.idx, self.x, self.C, self.comp, self.type = ac, idx, x, C, comp, typ
        self.on = True


def _variance(s: _Sol, model) -> np.ndarray:
    k, phi, floor = model
    return k * k * s.C + np.diag((phi * floor[s.comp]) ** 2)


def _gls(sols: list[_Sol], models: dict, n: int, skip=None):
    """Weighted combination of the active solutions (except ``skip``): (x̂, N) with N the normal matrix."""
    N, b = np.zeros((n, n)), np.zeros(n)
    for s in sols:
        if not s.on or s is skip:
            continue
        W = np.linalg.inv(_variance(s, models[(s.ac, s.type)]))
        N[np.ix_(s.idx, s.idx)] += W
        b[s.idx] += W @ s.x
    return b, N


def _loo(s: _Sol, sols: list[_Sol], models: dict, n: int):
    """Leave-one-out residual of ``s`` against the other ACs: (d, Q, V, elements) on the elements covered by them."""
    b, N = _gls(sols, models, n, skip=s)
    cov = np.diag(N) > 0
    # elements of s whose station is covered by the others in all three components
    keep = np.array([cov[i] for i in s.idx])
    if keep.sum() < 3:
        return None
    sel = np.where(keep)[0]
    cs = np.where(cov)[0]
    Ns = N[np.ix_(cs, cs)]
    try:
        Ninv = np.linalg.inv(Ns)
    except np.linalg.LinAlgError:
        return None
    pos = {e: j for j, e in enumerate(cs)}
    ids = np.array([pos[s.idx[i]] for i in sel])
    xhat = Ninv @ b[cs]
    d = s.x[sel] - xhat[ids]
    Q = Ninv[np.ix_(ids, ids)]
    V = _variance(s, models[(s.ac, s.type)])[np.ix_(sel, sel)]
    return d, Q, V, sel


def _fit_models(loo: dict, models: dict) -> dict:
    """Maximum-likelihood (k, φ) per (AC, type) by a coordinate search; floors stay."""
    rng = np.random.default_rng(0)
    out = dict(models)
    for key, vecs in loo.items():
        if len(vecs) < 8:
            continue
        if len(vecs) > FIT_VECTORS:
            vecs = [vecs[i] for i in rng.choice(len(vecs), FIT_VECTORS, replace=False)]
        k0, phi0, floor = models[key]

        def nll(k, phi):
            tot = 0.0
            for d, Q, C, comp in vecs:
                ld, q = _chol_solve(k * k * C + np.diag((phi * floor[comp]) ** 2) + Q, d)
                tot += ld + q
            return tot

        k, phi = k0, phi0
        for _ in range(2):
            ks = k * np.geomspace(0.5, 2.0, 9)
            k = float(ks[np.argmin([nll(x, phi) for x in ks])])
            ps = phi * np.geomspace(0.35, 2.8, 9)
            phi = float(ps[np.argmin([nll(k, x) for x in ps])])
        out[key] = (float(np.clip(k, K_GRID[0], K_GRID[-1])), float(np.clip(phi, PHI_GRID[0], PHI_GRID[-1])), floor)
    return out


def combine_extracts(cfg: Config, extracts: list[dict], ref) -> list[dict]:
    """ACo as extracts of the pseudo-AC ``cfg.check_ac`` (method "combined", full covariance)."""
    from . import combine, trf
    from .parsers.itrf import _enu_matrix
    skip = (cfg.combined_ac, cfg.check_ac)
    by_session: dict[str, list] = {}
    for d in extracts:
        if d["ac"] in skip or not cfg.session_type(d["session"]) or not np.isfinite(d.get("epoch", np.nan)):
            continue
        prep = trf.prepare(d, ref, joint_scale=True)
        if isinstance(prep, str) or prep[4] is None:
            continue
        by_session.setdefault(d["session"], []).append((d, prep))

    # --- per session: ENU offsets of the stations from the ITRF positions ----------------------------------
    data: dict[str, dict] = {}
    stage1: dict[tuple, list[Residual]] = {}
    for code, items in by_session.items():
        if len(items) < MIN_ACS:
            continue
        at: dict[str, list] = {}
        for d, (ok, r, datum, refx, (xa, Ca)) in items:
            for i, c in enumerate(d["codes"]):
                if not ok[i] or r[i] is None or np.linalg.norm(xa[i] - refx[i]) > trf.MAX_DEV:
                    continue
                at.setdefault(c, []).append((d["ac"], i, refx[i]))
        stations = [c for c, lst in at.items() if len(lst) >= MIN_ACS]
        if len(stations) < 3:
            continue
        sidx = {c: n for n, c in enumerate(stations)}
        x0 = {c: at[c][0][2] for c in stations}
        Rm = {c: _enu_matrix(x0[c]) for c in stations}
        sols = []
        for d, (ok, r, datum, refx, (xa, Ca)) in items:
            rows = [(i, c) for i, c in enumerate(d["codes"]) if c in sidx and ok[i] and r[i] is not None
                    and np.linalg.norm(xa[i] - refx[i]) <= trf.MAX_DEV]
            if len(rows) < 3:
                continue
            xi = np.concatenate([Rm[c] @ (xa[i] - x0[c]) * 1e3 for i, c in rows])
            comp = np.tile(np.arange(3), len(rows))
            Rb = np.zeros((3 * len(rows), 3 * len(rows)))
            sub = np.zeros_like(Rb)
            for a, (i, c) in enumerate(rows):
                Rb[3 * a:3 * a + 3, 3 * a:3 * a + 3] = Rm[c]
                for b_, (j, c2) in enumerate(rows):
                    sub[3 * a:3 * a + 3, 3 * b_:3 * b_ + 3] = Ca[3 * i:3 * i + 3, 3 * j:3 * j + 3]
            Ce = Rb @ sub @ Rb.T * 1e6
            idx = np.concatenate([3 * sidx[c] + np.arange(3) for _, c in rows])
            sols.append(_Sol(d["ac"], idx, xi, 0.5 * (Ce + Ce.T), comp, cfg.session_type(code)))
            sd = np.sqrt(np.abs(np.diag(Ce)))
            for k, (a, e) in enumerate(zip(idx, xi)):
                c, comp_k = stations[a // 3], a % 3
                stage1.setdefault((f"{code}|{c}", "enu"[comp_k]), []).append(
                    Residual(d["ac"], "ITRF", "enu"[comp_k], code, d["epoch"], float(e), float(sd[k]), float(sd[k])))
        if len([s for s in sols]) >= MIN_ACS:
            data[code] = {"stations": stations, "x0": x0, "Rm": Rm, "sols": sols, "n": 3 * len(stations),
                          "mjd": float(np.median([d["epoch"] for d, _ in items])),
                          "names": {c: next((d["names"][c] for d, _ in items if c in d["names"]), c) for c in stations},
                          "domes": {c: next((d["domes"][c] for d, _ in items if d["domes"].get(c)), None) for c in stations}}
    stage1 = {k: v for k, v in stage1.items() if len(v) >= MIN_ACS}
    if not data:
        return []

    # --- stage 1: independent per-component error model (k, s) and element outliers -------------------------
    _, m1, keep1 = combine._solve(stage1, lambda s: cfg.session_type(s.split("|")[0]), MIN_ACS, detail=True)
    models: dict[tuple, tuple] = {}
    acs_types = {(s.ac, s.type) for dd in data.values() for s in dd["sols"]}
    for ac, typ in acs_types:
        ks = [m1[(ac, c, typ)] for c in "enu" if (ac, c, typ) in m1]
        k = float(np.median([a for a, _ in ks])) if ks else 1.0
        floor = np.array([m1[(ac, c, typ)][1] if (ac, c, typ) in m1 else 0.0 for c in "enu"])
        models[(ac, typ)] = (k, 1.0, np.maximum(floor, 0.05))   # 0.05 mm: a positive floor keeps V well-conditioned
    # element outliers of stage 1 are dropped
    for code, dd in data.items():
        for s in dd["sols"]:
            drop = np.zeros(len(s.idx), bool)
            for n_, e in enumerate(s.idx):
                c, comp = dd["stations"][e // 3], "enu"[e % 3]
                lst = stage1.get((f"{code}|{c}", comp))
                kp = keep1.get((f"{code}|{c}", comp))
                if lst is None or kp is None:
                    continue
                for r_, kk in zip(lst, kp):
                    if r_.ac == s.ac and not kk:
                        drop[n_] = True
            if drop.any() and (~drop).sum() >= 3:
                s.idx, s.x, s.comp = s.idx[~drop], s.x[~drop], s.comp[~drop]
                s.C = s.C[np.ix_(~drop, ~drop)]

    # --- stage 2: full-covariance model, AC-level outliers, maximum-likelihood (k, φ) -------------------------
    for it in range(OUTER):
        loo: dict[tuple, list] = {}
        for code, dd in data.items():
            sols, n = dd["sols"], dd["n"]
            for s in sols:
                s.on = True
            for _ in range(3):   # drop the worst coherent outlier AC, up to three times
                worst, wchi = None, 0.0
                for s in sols:
                    if not s.on or sum(x.on for x in sols) <= MIN_ACS:
                        continue
                    r = _loo(s, sols, models, n)
                    if r is None:
                        continue
                    d, Q, V, sel = r
                    _, q = _chol_solve(V + Q, d)
                    dof = len(d)
                    z = (q - dof) / np.sqrt(2.0 * dof)
                    if np.isfinite(q) and z > CLIP and z > wchi:
                        worst, wchi = s, z
                if worst is None:
                    break
                worst.on = False
            for s in sols:
                if not s.on:
                    continue
                r = _loo(s, sols, models, n)
                if r is None:
                    continue
                d, Q, V, sel = r
                k, phi, floor = models[(s.ac, s.type)]
                loo.setdefault((s.ac, s.type), []).append((d, Q, s.C[np.ix_(sel, sel)], s.comp[sel]))
        models = _fit_models(loo, models)
        log.info("combine: station-level error model, iteration %d: %d AC groups", it + 1, len(loo))

    # --- final combination -----------------------------------------------------------------------------------
    def combine_session(dd):
        """AC-level outliers, then the GLS combination: (stations, x̂ [mm], covariance [mm²]) or None."""
        sols, n = dd["sols"], dd["n"]
        for s in sols:
            s.on = True
        for _ in range(3):
            worst, wchi = None, 0.0
            for s in sols:
                if not s.on or sum(x.on for x in sols) <= MIN_ACS:
                    continue
                r = _loo(s, sols, models, n)
                if r is None:
                    continue
                d, Q, V, sel = r
                _, q = _chol_solve(V + Q, d)
                z = (q - len(d)) / np.sqrt(2.0 * len(d))
                if np.isfinite(q) and z > CLIP and z > wchi:
                    worst, wchi = s, z
            if worst is None:
                break
            worst.on = False
        b, N = _gls(sols, models, n)
        have = np.diag(N) > 0
        # a station of ACo rests on at least MIN_ACS active ACs (after the AC and element outliers)
        n_ac = np.zeros(n, int)
        for s in sols:
            if s.on:
                n_ac[np.unique(s.idx)] += 1
        st = [c for k, c in enumerate(dd["stations"]) if have[3 * k:3 * k + 3].all() and n_ac[3 * k:3 * k + 3].min() >= MIN_ACS]
        if len(st) < 3:
            return None
        el = np.concatenate([3 * dd["stations"].index(c) + np.arange(3) for c in st])
        try:
            cov_e = np.linalg.inv(N[np.ix_(el, el)])
        except np.linalg.LinAlgError:
            return None
        return st, cov_e @ b[el], cov_e

    done = {code: combine_session(dd) for code, dd in data.items()}

    # --- station screening against the station's own series ---------------------------------------------------
    # The ACs share their observations, so a session in which one station's data are bad gives consistent
    # solutions: the comparison between ACs cannot see it. Such a station is detected from its position
    # relative to the ITRF in all sessions (median ± STATION_CLIP robust σ per component) and left out.
    series: dict[str, list] = {}
    for code, res in done.items():
        if res:
            for a, c in enumerate(res[0]):
                series.setdefault(c, []).append((code, res[1][3 * a:3 * a + 3], data[code]["mjd"]))
    flagged: dict[str, set] = {}
    for c, lst in series.items():
        if len(lst) < STATION_MIN:
            continue
        # about a robust linear trend per component: a displacement or velocity error since the ITRF
        # (offsets growing in time) must not flag the station in all its later sessions
        t = np.array([m for _, _, m in lst])
        v = np.column_stack([trf._detrend(t, np.array([x[j] for _, x, _ in lst]), np.ones(len(lst))) for j in range(3)])
        med = np.median(v, axis=0)
        rsd = np.maximum(1.4826 * np.median(np.abs(v - med), axis=0), 1.0)
        bad = np.abs(v - med) > STATION_CLIP * rsd
        for (code, _, _), flag in zip(lst, bad.any(axis=1)):
            if flag:
                flagged.setdefault(code, set()).add(c)
    n_flag = 0
    for code, stas in flagged.items():
        dd = data[code]
        for s in dd["sols"]:
            drop = np.array([dd["stations"][e // 3] in stas for e in s.idx])
            if drop.any() and (~drop).sum() >= 3:
                s.idx, s.x, s.comp = s.idx[~drop], s.x[~drop], s.comp[~drop]
                s.C = s.C[np.ix_(~drop, ~drop)]
        done[code] = combine_session(dd)
        n_flag += len(stas)
    log.info("combine: ACo screening left out %d station-sessions", n_flag)

    out = []
    for code, dd in data.items():
        if not done.get(code):
            continue
        st, xh, cov_e = done[code]
        Rb = np.zeros((3 * len(st), 3 * len(st)))
        xyz = []
        for a, c in enumerate(st):
            R = dd["Rm"][c]
            Rb[3 * a:3 * a + 3, 3 * a:3 * a + 3] = R
            xyz.append(dd["x0"][c] + R.T @ (xh[3 * a:3 * a + 3] / 1e3))
        cov = Rb.T @ cov_e @ Rb / 1e6          # mm² -> m², back in XYZ
        out.append({"ac": cfg.check_ac, "session": code, "date": "", "version": "", "file": "", "method": "combined",
                    "epoch": dd["mjd"], "codes": st, "names": {c: dd["names"][c] for c in st},
                    "domes": {c: dd["domes"][c] for c in st if dd["domes"].get(c)},
                    "xyz": np.array(xyz), "apriori": np.array(xyz), "cov": 0.5 * (cov + cov.T), "stats": {}})
    log.info("combine: ACo station level: %d sessions", len(out))
    return out
