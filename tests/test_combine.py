"""ACo (ivsmon/combine.py): stochastic model, outlier rejection, minimum number of ACs, VGOS, payload."""

import numpy as np
import pytest

from ivsmon import combine, config, eop
from ivsmon.eop import Residual

ACS = ["asi", "bkg", "dgfi", "gfz", "gsfc", "usno"]


def rows_for(sessions, values, f, ref_sig=5.0, param="xpol"):
    """AC − C04 rows (and the IVS combination) for sessions {code: {ac: value}}."""
    out = []
    for code, vals in sessions.items():
        for ac, v in vals.items():
            out.append(Residual(ac, "C04", param, code, 60000.5, v, float(np.hypot(f[ac], ref_sig)), f[ac]))
        out.append(Residual("ivs", "C04", param, code, 60000.5, float(np.median(list(vals.values()))), 5.0, 2.0))
    return out


def test_weighted_mean_and_outlier():
    cfg = config.load()
    f = dict.fromkeys(ACS, 10.0)
    rows = rows_for({"r10001": dict(zip(ACS, [10, 12, 8, 10, 11, 90]))}, None, f)
    out = [r for r in combine.combine(rows, cfg) if r.ref == "C04"]
    assert len(out) == 1 and out[0].ac == cfg.check_ac
    assert out[0].v == pytest.approx(10.2, abs=0.5)   # the 90 is rejected, the rest averaged
    assert out[0].f >= 10.0 / np.sqrt(5) * 0.5        # not below a fraction of the formal error of the mean
    assert any(r.ref == "IVS" for r in combine.combine(rows, cfg))


def test_needs_enough_acs():
    cfg = config.load()
    f = dict.fromkeys(ACS, 10.0)
    assert combine.combine(rows_for({"r10002": {a: 1.0 for a in ACS[:3]}}, None, f), cfg) == []


def test_error_model_recovers_scale_and_floor():
    rng = np.random.default_rng(1)
    f = rng.uniform(5, 20, 400)
    s_true, k_true = 12.0, 2.0
    d = rng.normal(0, np.sqrt((k_true * f) ** 2 + s_true**2))
    k, s = combine.fit_error_model(d, f, np.zeros_like(f))
    assert k == pytest.approx(k_true, rel=0.3) and s == pytest.approx(s_true, rel=0.3)


def test_underestimated_errors_are_inflated():
    """ACs scatter by ~30 while claiming 10: the combined error must reflect the scatter, not the claim."""
    cfg = config.load()
    rng = np.random.default_rng(2)
    f = dict.fromkeys(ACS, 10.0)
    sessions = {f"r1{n:04d}": {a: float(rng.normal(0, 30)) for a in ACS} for n in range(60)}
    out = [r for r in combine.combine(rows_for(sessions, None, f), cfg) if r.ref == "C04"]
    assert len(out) == 60
    assert np.median([r.f for r in out]) > 2.5 * 10.0 / np.sqrt(6)


def test_vgos_sessions_and_payload():
    cfg = config.load()
    f = dict.fromkeys(ACS, 10.0)
    rows = rows_for({"vo5001": dict(zip(ACS, [1, 2, 0, 1, 3, 1]))}, None, f)
    chk = combine.combine(rows, cfg)
    assert {r.session for r in chk} == {"vo5001"}
    pay = eop.payload(rows + chk, cfg)
    assert pay["check_ac"] == cfg.check_ac and "chk" not in cfg.analysis_centres
    assert [a["name"] for a in pay["acs"]][-1] == "ACo" or [a["key"] for a in pay["acs"]][-2] == cfg.check_ac
