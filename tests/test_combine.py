"""ACo check combination (ivsmon/combine.py): weighting, outlier rejection, minimum number of ACs."""

import numpy as np
import pytest

from ivsmon import combine, config, eop
from ivsmon.eop import EopRecord


def rec(ac, session, x, s, p="xpol"):
    return EopRecord(ac, session, 60000.5, {p: x}, {p: s})


def test_check_combination_weighted_mean_and_outlier():
    cfg = config.load()
    acs = ["asi", "bkg", "dgfi", "gfz", "gsfc", "usno"]
    recs = [rec(a, "r10001", x, s) for a, x, s in zip(acs, [1e-4, 1.2e-4, 0.8e-4, 1.0e-4, 1.1e-4, 9e-4], [1e-5, 1e-5, 1e-5, 1e-5, 2e-5, 1e-5])]
    recs.append(rec("ivs", "r10001", 5e-4, 1e-6))  # the official combination is never an input
    out = combine.combine(recs, [], cfg)
    assert len(out) == 1 and out[0].ac == cfg.check_ac and out[0].session == "r10001"
    # USNO (9e-4) is rejected; the others weighted 1/σ²: GSFC has a quarter of the weight
    w = np.array([1, 1, 1, 1, 0.25])
    x = np.array([1e-4, 1.2e-4, 0.8e-4, 1.0e-4, 1.1e-4])
    assert out[0].values["xpol"] == pytest.approx((w * x).sum() / w.sum())
    assert out[0].sigmas["xpol"] >= 1e-5 / np.sqrt(w.sum())  # never below the formal error of the mean


def test_check_combination_needs_enough_acs():
    cfg = config.load()
    recs = [rec(a, "r10002", 1e-4, 1e-5) for a in ("asi", "bkg", "dgfi")]
    assert combine.combine(recs, [], cfg) == []


def test_check_ac_in_payload_but_not_a_real_ac():
    cfg = config.load()
    acs = ["asi", "bkg", "dgfi", "gfz", "gsfc"]
    recs = [rec(a, "r10003", 1e-4 * (1 + i / 10), 1e-5) for i, a in enumerate(acs)] + [rec("ivs", "r10003", 1.2e-4, 1e-6)]
    chk = combine.combine(recs, [], cfg)
    rows = eop.residuals(recs + chk, cfg, None)
    pay = eop.payload(rows, cfg)
    assert pay["check_ac"] == cfg.check_ac
    assert [a["key"] for a in pay["acs"]][-1] == cfg.check_ac and "chk" not in cfg.analysis_centres
    assert any(s["ac"] == cfg.check_ac and s["ref"] == "IVS" for s in pay["series"])
