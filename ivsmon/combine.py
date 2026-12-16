"""ACo: an independent EOP combination of the AC series, built here from the ACs' own session values
(EOP level, no normal equations), for S/X (R1, R4) and VGOS (VO) and all EOP parameters.

It works on the AC − C04 residuals (the AC values on a common reference, which exist for the S/X and
the VGOS series alike): the weighted mean of AC − C04 is ACo − C04, and AC − IVS and AC − finals follow
from the IVS − C04 and finals − C04 differences of the same session.

Stochastic model. The formal errors of the ACs are known to be far too small, so they are not used as they
are. Per AC, parameter and session type the variance of a solution is

    σ²_i = k² f_i² + s²          (f: formal error, k: error scale, s: constant noise floor)

with k and s estimated from the data (variance components): the residual of each AC against the weighted
mean of the *other* ACs of the same session has the variance σ²_i + 1/Σ_{j≠i} w_j, which is fitted over the
formal-error range (binned robust variances, non-negative least squares) and iterated with the weights.
Solutions further than ``CLIP`` standard deviations from that mean are left out of the combination. The
weighted mean has the error σ_w = 1/sqrt(Σw) *if the ACs were independent*. They are not: they analyse the
same observations, with the same models, so part of the error is common to all of them. This common part
cannot be seen from the ACs; it is estimated by comparing ACo with C04 (``stats.error_scale``, which allows
for C04's own error) as a factor γ ≥ 1 on σ_w per parameter and session type. C04 (and the finals) can only judge the pole at
the level of the AC errors: their own errors, and for dX/dY the dependence on the IVS combination, explain
the scatter of UT1 and dX/dY completely. For these γ is taken from the pole parameters of the same session
type, assuming the same share of common error (same observations, same models).

ACo is a validation of the official IVS combination (Combination Centre), not an IVS product.
"""

from __future__ import annotations

import numpy as np

from .config import Config
from .eop import Residual
from .stats import error_scale

MIN_ACS = 4          # solutions per session and parameter
CLIP = 4.0           # standard deviations
K_MIN, K_MAX = 0.5, 10.0   # limits of the error scale k
MIN_FIT = 12         # solutions needed for the two-parameter (k, s) fit; fewer: k only
ITER = 3
MAX_FIT = 1500       # solutions per error-model fit (a fixed random subset beyond)
POLE = ("xpol", "ypol")  # parameters C04 can judge at the level of the AC errors


def _rstd(x) -> float:
    x = np.asarray(x, dtype=float)
    return float(1.4826 * np.median(np.abs(x - np.median(x))))


def fit_error_model(d, f, c) -> tuple[float, float]:
    """(k, s) of σ² = k² f² + s² from leave-one-out residuals d, formal errors f and the variance c of the
    consensus each residual was taken against: Gaussian maximum likelihood of d ~ N(0, σ² + c) on a grid,
    after dropping residuals beyond 4 robust standard deviations (k only, s = 0, below ``MIN_FIT`` values)."""
    d, f, c = (np.asarray(a, dtype=float) for a in (d, f, c))
    ok = np.isfinite(d) & np.isfinite(f) & (f > 0) & np.isfinite(c)
    d, f, c = d[ok], f[ok], c[ok]
    if d.size < 6:
        return 1.0, 0.0
    keep = np.abs(d) <= 4 * max(_rstd(d), 1e-12)
    d, f, c = d[keep], f[keep], c[keep]
    if d.size > MAX_FIT:  # a fixed subset: the likelihood grid needs memory and time in proportion
        sel = np.random.default_rng(0).choice(d.size, MAX_FIT, replace=False)
        d, f, c = d[sel], f[sel], c[sel]
    ks = np.geomspace(K_MIN, K_MAX, 50)
    mf = float(np.median(f))
    ss = np.concatenate([[0.0], np.geomspace(0.02 * mf, 4 * max(float(np.std(d)), mf), 40)]) if d.size >= MIN_FIT else np.zeros(1)
    var = (ks[:, None, None] * f[None, None, :]) ** 2 + ss[None, :, None] ** 2 + c[None, None, :]
    nll = (np.log(var) + d[None, None, :] ** 2 / var).sum(axis=2)
    a, b = np.unravel_index(np.argmin(nll), nll.shape)
    return float(ks[a]), float(ss[b])


def _combine_session(x, f, models, prev_keep=None):
    """Weights, leave-one-out residuals and consensus variances of one session and parameter."""
    var = np.array([(k * fi) ** 2 + s**2 for fi, (k, s) in zip(f, models)])
    w = 1.0 / var
    keep = np.ones(len(x), bool) if prev_keep is None else prev_keep
    wk = np.where(keep, w, 0.0)
    sw, swx = wk.sum(), (wk * x).sum()
    sw_i, swx_i = sw - wk, swx - wk * x
    with np.errstate(divide="ignore", invalid="ignore"):
        d = x - swx_i / sw_i
        c = 1.0 / sw_i
    return var, w, d, c


def _solve(sess: dict[tuple, list[Residual]], type_of, min_acs: int) -> dict[tuple, tuple[float, float]]:
    """Weighted means and independent-error σ_w per (session, parameter) with the fitted error model."""
    keys = list(sess)
    x = {k: np.array([r.v for r in sess[k]]) for k in keys}
    f = {k: np.array([r.f for r in sess[k]]) for k in keys}
    groups = {k: [(r.ac, k[1], type_of(k[0])) for r in sess[k]] for k in keys}

    # start: all formal errors as given, outliers by the median of the session
    models: dict[tuple, tuple[float, float]] = {}
    keep = {}
    for k in keys:
        med = np.median(x[k])
        keep[k] = np.abs(x[k] - med) <= CLIP * max(_rstd(x[k] - med), float(np.median(f[k])))
        if keep[k].sum() < min_acs:
            keep[k] = np.ones(len(x[k]), bool)
    for _ in range(ITER):
        loo = {}
        for k in keys:
            mod = [models.get(g, (1.0, 0.0)) for g in groups[k]]
            _, _, d, c = _combine_session(x[k], f[k], mod, keep[k])
            loo[k] = (d, c, mod)
        pooled: dict[tuple, list] = {}
        for k in keys:
            d, c, _ = loo[k]
            for j, g in enumerate(groups[k]):
                pooled.setdefault(g, []).append((d[j], f[k][j], c[j]))
        models = {g: fit_error_model(*zip(*v)) for g, v in pooled.items()}
        for k in keys:  # outliers against the model
            mod = [models[g] for g in groups[k]]
            var, _, d, c = _combine_session(x[k], f[k], mod, keep[k])
            kp = np.abs(d) <= CLIP * np.sqrt(var + c)
            keep[k] = kp if kp.sum() >= min_acs else np.ones(len(x[k]), bool)

    # combination
    res: dict[tuple, tuple[float, float]] = {}  # (session, param) -> (value, σ_w)
    for k in keys:
        mod = [models[g] for g in groups[k]]
        var, w, _, _ = _combine_session(x[k], f[k], mod, keep[k])
        wk = np.where(keep[k], w, 0.0)
        res[k] = (float((wk * x[k]).sum() / wk.sum()), float(1.0 / np.sqrt(wk.sum())))
    return res


def combine(rows: list[Residual], cfg: Config) -> list[Residual]:
    """ACo as Residual rows of the pseudo-AC ``cfg.check_ac``, for the references C04, FINALS and IVS."""
    skip = (cfg.combined_ac, cfg.check_ac)
    # session, param -> list of AC rows against C04
    sess: dict[tuple[str, str], list[Residual]] = {}
    for r in rows:
        if r.ref == "C04" and r.ac not in skip and cfg.session_type(r.session) and np.isfinite(r.v) \
                and np.isfinite(r.f) and r.f > 0:
            sess.setdefault((r.session, r.param), []).append(r)
    sess = {k: v for k, v in sess.items() if len(v) >= MIN_ACS}
    if not sess:
        return []
    keys = list(sess)
    res = _solve(sess, lambda s: cfg.session_type(s), MIN_ACS)

    # reference errors per session: from AC − ref rows (e² = f² + σ²_ref)
    ref_err: dict[tuple, float] = {}
    byref: dict[tuple, list[float]] = {}
    for r in rows:
        if r.ac not in skip and np.isfinite(r.e) and np.isfinite(r.f) and (r.session, r.param) in sess:
            byref.setdefault((r.ref, r.session, r.param), []).append(max(r.e**2 - r.f**2, 0.0))
    for key, v in byref.items():
        ref_err[key] = float(np.sqrt(np.median(v)))

    # common-mode part: factor γ ≥ 1 on σ_w per (param, type) from the comparison with C04
    gamma: dict[tuple, float] = {}
    by_gt: dict[tuple, list] = {}
    for k in keys:
        by_gt.setdefault((k[1], cfg.session_type(k[0])), []).append(k)
    raw: dict[tuple, float] = {}
    for g, ks in by_gt.items():
        v = [res[k][0] for k in ks]
        sw = [res[k][1] for k in ks]
        t = [np.hypot(res[k][1], ref_err.get(("C04", k[0], k[1]), 0.0)) for k in ks]
        kk = error_scale(v, sw, t)
        if np.isfinite(kk) and kk > 0:   # 0: the scatter against C04 is explained by C04's own error alone
            raw[g] = float(np.clip(kk, 1.0, K_MAX))
    for g in by_gt:
        if g in raw:
            gamma[g] = raw[g]
        else:  # C04 cannot judge this parameter (UT1, dX/dY): the common part of the pole's
            pole = [raw[(p, g[1])] for p in POLE if (p, g[1]) in raw]
            gamma[g] = float(np.mean(pole)) if pole else 1.0

    mjd = {}
    for k in keys:
        mjd[k] = float(np.median([r.mjd for r in sess[k]]))
    ivs = {(r.session, r.param): r for r in rows if r.ac == cfg.combined_ac and r.ref == "C04"}
    # finals − C04 (and any other reference) of the same session: median over the ACs
    other: dict[tuple, list[tuple[str, float]]] = {}
    c04v = {(r.ac, r.session, r.param): r.v for r in rows if r.ref == "C04"}
    d_ref: dict[tuple, list[float]] = {}
    for r in rows:
        if r.ref not in ("C04", "IVS") and r.ac not in skip and (r.ac, r.session, r.param) in c04v:
            d_ref.setdefault((r.ref, r.session, r.param), []).append(r.v - c04v[(r.ac, r.session, r.param)])
    for (ref, s2, p2), v in d_ref.items():
        other.setdefault((s2, p2), []).append((ref, float(np.median(v))))

    out = []
    for k in keys:
        session, param = k
        m, sw = res[k]
        sig = sw * gamma[(param, cfg.session_type(session))]
        out.append(Residual(cfg.check_ac, "C04", param, session, mjd[k], m,
                            float(np.hypot(sig, ref_err.get(("C04", session, param), 0.0))), sig))
        for ref, dv in other.get(k, []):
            out.append(Residual(cfg.check_ac, ref, param, session, mjd[k], m + dv,
                                float(np.hypot(sig, ref_err.get((ref, session, param), 0.0))), sig))
        iv = ivs.get(k)
        if iv is not None and np.isfinite(iv.v):
            out.append(Residual(cfg.check_ac, "IVS", param, session, mjd[k], m - iv.v,
                                float(np.hypot(sig, iv.f if np.isfinite(iv.f) else 0.0)), sig))
    return out


MIN_ACS_INT = 3   # Intensives: fewer ACs per session


def combine_intensives(records: list, cfg: Config, c04, refs: dict, pred=None) -> list:
    """ACo of the Intensives: UT1 only. The AC values are taken relative to one reference series per
    session (C04, else finals2000A, else finals with predictions: the one covering most AC epochs, as in
    ``intensives.residuals``), combined with the same error model as the 24h sessions, and put back onto
    the reference at the median epoch. Returns EopRecords of ``cfg.check_ac``."""
    from .eop import EopRecord, TO_DISPLAY
    series = [x for x in (c04, refs.get("FINALS"), pred) if x is not None]
    recs = [r for r in records if r.ac != cfg.check_ac and "ut1" in r.values and np.isfinite(r.values["ut1"])
            and np.isfinite(r.sigmas.get("ut1", np.nan)) and r.sigmas["ut1"] > 0]
    if not recs or not series:
        return []
    epochs = np.array([r.mjd for r in recs])
    ut1 = np.array([r.values["ut1"] for r in recs])
    per_ref = [ut1 - s.interpolate(epochs, "ut1") for s in series]
    by_session: dict[str, list[int]] = {}
    for k, r in enumerate(recs):
        by_session.setdefault(r.session, []).append(k)
    sess, best, mjd = {}, {}, {}
    for code, idx in by_session.items():
        if len(idx) < MIN_ACS_INT:
            continue
        which = int(np.argmax([int(np.isfinite(d[idx]).sum()) for d in per_ref]))
        ok = [k for k in idx if np.isfinite(per_ref[which][k])]
        if len(ok) < MIN_ACS_INT:
            continue
        mjd[code] = float(np.median(epochs[ok]))
        best[code] = which
        sess[(code, "ut1")] = [Residual(recs[k].ac, "REF", "ut1", code, recs[k].mjd, per_ref[which][k] * TO_DISPLAY,
                                        recs[k].sigmas["ut1"] * TO_DISPLAY, recs[k].sigmas["ut1"] * TO_DISPLAY) for k in ok]
    if not sess:
        return []
    res = _solve(sess, cfg.intensive_type, MIN_ACS_INT)
    # common part: against the reference, where it covers the session (C04 error at the median epoch)
    by_t: dict[str, list] = {}
    for (code, _), (m, sw) in res.items():
        by_t.setdefault(cfg.intensive_type(code), []).append((code, m, sw))
    gamma = {}
    for typ, items in by_t.items():
        ref_sig = [c04.error(np.array([mjd[c]]), "ut1")[0] * TO_DISPLAY if c04 is not None and best[c] == 0 else np.nan
                   for c, _, _ in items]
        use = [i for i, s in enumerate(ref_sig) if np.isfinite(s)]
        kk = error_scale([items[i][1] for i in use], [items[i][2] for i in use],
                         [np.hypot(items[i][2], ref_sig[i]) for i in use]) if use else np.nan
        gamma[typ] = float(np.clip(kk, 1.0, K_MAX)) if np.isfinite(kk) and kk > 0 else 1.0
    out = []
    for (code, _), (m, sw) in res.items():
        t = np.array([mjd[code]])
        base = float(series[best[code]].interpolate(t, "ut1")[0])
        out.append(EopRecord(cfg.check_ac, code, mjd[code], {"ut1": base + m / TO_DISPLAY},
                             {"ut1": sw * gamma[cfg.intensive_type(code)] / TO_DISPLAY}))
    return out


def combine_extracts(cfg: Config, extracts: list[dict], ref) -> list[dict]:
    """ACo of the SINEX solutions (station level), as extracts of the pseudo-AC ``cfg.check_ac`` that the
    station / baseline / scale analysis treats like any other AC.

    Per session, each AC solution (minimum-datum NEQ solution or the AC's estimate) is moved onto the ITRF
    with translation + rotation over its datum stations (``trf.prepare``; the scale stays the AC's). Per
    station the east / north / up offsets from the ITRF position are combined like the EOP parameters
    (same error model per AC, component and session type, 4σ clipping). Stations need at least ``MIN_ACS``
    ACs. The covariance is block-diagonal (no station–station correlation), so baseline errors are formal
    errors of independent stations; the scale of the combined positions is what the Helmert fit over the
    datum stations sees, i.e. the error-model weighted scale of the ACs. Not combined: the IVS combination
    and ACo itself."""
    from . import trf
    from .parsers.itrf import _enu_matrix
    skip = (cfg.combined_ac, cfg.check_ac)
    by_session: dict[str, list] = {}
    for d in extracts:
        if d["ac"] in skip or not cfg.session_type(d["session"]) or not np.isfinite(d.get("epoch", np.nan)):
            continue
        prep = trf.prepare(d, ref)
        if isinstance(prep, str) or prep[4] is None:
            continue
        by_session.setdefault(d["session"], []).append((d, prep))
    sess: dict[tuple, list[Residual]] = {}
    meta: dict[str, dict] = {}
    for code, items in by_session.items():
        if len(items) < MIN_ACS:
            continue
        at: dict[str, list] = {}
        for d, (ok, r, datum, refx, (xa, Ca)) in items:
            for i, c in enumerate(d["codes"]):
                if not ok[i] or r[i] is None or np.linalg.norm(xa[i] - refx[i]) > trf.MAX_DEV:
                    continue
                R = _enu_matrix(refx[i])
                denu = R @ (xa[i] - refx[i]) * 1e3
                senu = np.sqrt(np.abs(np.diag(R @ Ca[3 * i:3 * i + 3, 3 * i:3 * i + 3] @ R.T))) * 1e3
                at.setdefault(c, []).append((d, refx[i], denu, senu))
        mjd = float(np.median([d["epoch"] for d, _ in items]))
        meta[code] = {"codes": {}, "mjd": mjd, "names": {}, "domes": {}, "n": len(items)}
        for c, lst in at.items():
            if len(lst) < MIN_ACS:
                continue
            meta[code]["codes"][c] = lst[0][1]
            for d, _, _, _ in lst:
                meta[code]["names"].update({c: d["names"].get(c, c)})
                if d["domes"].get(c):
                    meta[code]["domes"][c] = d["domes"][c]
            for k, comp in enumerate("enu"):
                sess[(f"{code}|{c}", comp)] = [
                    Residual(d["ac"], "ITRF", comp, code, d["epoch"], float(denu[k]), float(senu[k]), float(senu[k]))
                    for d, _, denu, senu in lst if np.isfinite(senu[k]) and senu[k] > 0]
    sess = {k: v for k, v in sess.items() if len(v) >= MIN_ACS}
    if not sess:
        return []
    res = _solve(sess, lambda s: cfg.session_type(s.split("|")[0]), MIN_ACS)
    out = []
    for code, m in meta.items():
        codes = [c for c in m["codes"] if all((f"{code}|{c}", comp) in res for comp in "enu")]
        if len(codes) < 3:
            continue
        xyz, cov = [], np.zeros((3 * len(codes), 3 * len(codes)))
        for n, c in enumerate(codes):
            x0 = m["codes"][c]
            R = _enu_matrix(x0)
            dv = np.array([res[(f"{code}|{c}", comp)][0] for comp in "enu"])
            sg = np.array([res[(f"{code}|{c}", comp)][1] for comp in "enu"])
            xyz.append(x0 + R.T @ (dv / 1e3))
            cov[3 * n:3 * n + 3, 3 * n:3 * n + 3] = R.T @ np.diag((sg / 1e3) ** 2) @ R
        xyz = np.array(xyz)
        out.append({"ac": cfg.check_ac, "session": code, "date": "", "version": "", "file": "", "method": "combined",
                    "epoch": m["mjd"], "codes": codes, "names": {c: m["names"][c] for c in codes},
                    "domes": {c: m["domes"][c] for c in codes if c in m["domes"]},
                    "xyz": xyz, "apriori": xyz.copy(), "cov": cov, "stats": {}})
    return out
