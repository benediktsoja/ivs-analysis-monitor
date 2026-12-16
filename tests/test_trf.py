"""SINEX solver, ITRF2020-u2024 reader and datum alignment."""

from pathlib import Path

import numpy as np
import pytest

from ivsmon import trf
from ivsmon.parsers import itrf, sinex
from ivsmon.parsers.sinex import _blocks, _lines, _params, _station_index

DATA = Path(__file__).parent / "data"


@pytest.fixture(scope="module")
def ref():
    return itrf.ITRF(DATA / "ITRF2020-u2024_VLBI.SSC.txt", DATA / "ITRF2020-u2024-psd-vlbi.snx")


def test_itrf_reproduces_vie_apriori(ref):
    """VIE takes its a priori from ITRF2020-u2024: our positions (incl. PSD) agree to < 1 mm."""
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    for code, apr in zip(s.codes, s.apriori):
        assert np.linalg.norm(ref.at(code, s.epoch_mjd) - apr) < 1e-3, code


def test_itrf_psd_terms_and_segments(ref):
    # Ishioka has two logarithmic East terms for the 2011 Tohoku earthquake; both must be kept
    east_2011 = [t for t in ref.psd["7369A"] if t[0] == "LOG" and t[1] == 0 and 55631 < t[2] < 55632]
    assert len(east_2011) == 2
    # AIRA: no solution after its last segment, DOMES mismatch rejected
    assert ref.at("7348A", 61000) is None
    assert ref.at("7297A", 61000, domes="00000X000") is None


def test_neq_solution_reproduces_ac_estimate():
    """Solving GSFC's normal equations gives GSFC's own published baseline lengths."""
    path = DATA / "20260910-r41276_gsf2023a.snx.gz"
    s = sinex.read(path)
    assert s.method == "neq"
    blocks = _blocks(_lines(path))
    est = _params(blocks["SOLUTION/ESTIMATE"][1], 8)
    _, sta = _station_index(est)
    xe = np.array([[est[i].value for i in sta[c]] for c in s.codes])
    for i in range(len(s.codes)):
        for j in range(i + 1, len(s.codes)):
            ours = np.linalg.norm(s.xyz[i] - s.xyz[j])
            theirs = np.linalg.norm(xe[i] - xe[j])
            assert ours == pytest.approx(theirs, abs=1e-4)


def test_align_removes_rigid_motion():
    rng = np.random.default_rng(3)
    ref = rng.normal(0, 4e6, (6, 3))
    rot = np.array([[1, 2e-8, -1e-8], [-2e-8, 1, 3e-8], [1e-8, -3e-8, 1]])
    x = ref @ rot.T + np.array([0.02, -0.01, 0.03])
    x[5] += [0.05, 0, 0]  # one station that is really off
    xa, _ = trf.align(x, np.eye(18) * 1e-6, ref, np.arange(5))
    assert np.abs(xa[:5] - ref[:5]).max() < 1e-4
    assert np.linalg.norm(xa[5] - ref[5]) == pytest.approx(0.05, abs=1e-3)


def test_detrend_is_robust_to_broken_solutions():
    t = np.arange(40.0) * 7
    v = 0.01 * t + np.random.default_rng(1).normal(0, 3, 40)
    v[5] += 30000.0  # one solution kilometres off must not bend the trend for the others
    res = trf._detrend(t, v, np.full(40, 3.0))
    assert np.abs(np.delete(res, 5)).max() < 15
    assert res[5] > 29000


def test_itrf_files_found_by_name(tmp_path):
    """The SSC and PSD files of an ITRF solution folder are found whatever the release is called."""
    from ivsmon import cli, config

    for n in ("ITRF2020-u2025_VLBI.SSC.txt", "ITRF2020-u2025-psd-vlbi.snx", "ITRF2020-u2025_DORIS.SSC.txt", "README.txt"):
        (tmp_path / n).write_text("x")
    ssc, psd = cli._itrf_files(tmp_path)
    assert ssc.name == "ITRF2020-u2025_VLBI.SSC.txt" and psd.name == "ITRF2020-u2025-psd-vlbi.snx"
    assert cli._itrf_files(tmp_path / "missing") == (None, None)
    # the configured FTP pattern selects the VLBI files only
    import re
    rx = re.compile(config.load().sources["itrf_u2025"]["pattern"])
    hits = [n for n in ("ITRF2020-u2025_VLBI.SSC.txt", "ITRF2020-u2025-psd-vlbi.snx", "ITRF2020-u2025_DORIS.SSC.txt",
                        "ITRF2020-u2025-psd-gnss.snx", "ITRF2020-u2025_SLR.SSC.txt") if rx.search(n)]
    assert hits == ["ITRF2020-u2025_VLBI.SSC.txt", "ITRF2020-u2025-psd-vlbi.snx"]


def _fake_ac(s, ref, ac, rng, scale_ppb=0.0, noise=0.003):
    """An AC solution of the real VIE session: ITRF positions + noise, scaled by `scale_ppb`."""
    xyz = np.array([ref.at(c, s.epoch_mjd, s.domes.get(c)) for c in s.codes])
    xyz = xyz * (1 + scale_ppb * 1e-9) + rng.normal(0, noise, xyz.shape)
    cov = np.diag(np.full(3 * len(s.codes), (noise * 1.5) ** 2))
    return {"ac": ac, "session": "r41276", "date": "20260910", "version": "", "file": "", "method": "estimate",
            "epoch": s.epoch_mjd, "codes": s.codes, "names": {c: c for c in s.codes}, "domes": s.domes,
            "xyz": xyz, "apriori": xyz.copy(), "cov": cov, "stats": {}}


def test_aco_station_combination_and_scale(ref):
    from ivsmon import combine, config
    cfg = config.load()
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    rng = np.random.default_rng(5)
    exts = [_fake_ac(s, ref, ac, rng, scale_ppb=sc) for ac, sc in
            zip(["asi", "bkg", "dgfi", "gfz", "gsfc", "usno"], [0, 1, -1, 0, 0.5, 60])]  # USNO: +60 ppb outlier
    chk = combine.combine_extracts(cfg, exts, ref)
    assert len(chk) == 1 and chk[0]["ac"] == cfg.check_ac and len(chk[0]["codes"]) == len(s.codes)
    # the scale of the combination (Helmert over the datum stations) follows the six ACs, not the outlier
    prep = trf.prepare(chk[0], ref)
    ok, r, datum, refx, aligned = prep
    hp, _ = trf.helmert(chk[0]["xyz"], chk[0]["cov"], refx, datum)
    assert abs(hp[6]) < 10                     # ppb: the +60 ppb AC is clipped / outweighed
    # station-to-station correlations are kept: the covariance is not block-diagonal
    C = chk[0]["cov"]
    off = C - np.kron(np.eye(len(chk[0]["codes"])), np.ones((3, 3))) * C  # zero the 3x3 blocks on the diagonal
    assert np.abs(off).max() > 0
    full = trf.analyse(cfg, exts, ref, min_sessions=1)
    assert any(a["key"] == cfg.check_ac for a in full["acs"]) and full["check_ac"] == cfg.check_ac
    assert any(f["ac"] == cfg.check_ac for f in full["frame"])


def test_aco_leaves_out_a_station_that_all_acs_agree_on(ref):
    """Common-mode bad data (all ACs see the same shift) is invisible to the AC comparison: the station screening finds it."""
    from ivsmon import combine, config
    cfg = config.load()
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    rng = np.random.default_rng(7)
    acs = ["asi", "bkg", "dgfi", "gfz", "gsfc", "usno"]
    exts = []
    for n in range(24):
        code = f"r4{1300 + n}"
        shift = np.zeros((len(s.codes), 3))
        if n == 5:
            shift[0] = [0.0, 0.0, 0.25]          # station 0: +250 mm (ECEF z) in this session, in every AC
        common = rng.normal(0, 0.002, (len(s.codes), 3))
        for ac in acs:
            e = _fake_ac(s, ref, ac, rng)
            e["session"] = code
            e["xyz"] = e["xyz"] + shift + common
            exts.append(e)
    chk = {d["session"]: d for d in combine.combine_extracts(cfg, exts, ref)}
    bad, good = chk["r41305"], chk["r41306"]
    assert s.codes[0] not in bad["codes"] and s.codes[0] in good["codes"]


def test_aco_scale_is_the_mean_of_the_ac_scales(ref):
    """The scale of ACo is the (weighted) mean of the AC scales: the alignment must not let scale leak into translation/rotation."""
    from ivsmon import combine, config
    cfg = config.load()
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    rng = np.random.default_rng(11)
    exts = [_fake_ac(s, ref, ac, rng, scale_ppb=sc) for ac, sc in
            zip(["asi", "bkg", "dgfi", "gfz", "gsfc", "usno"], [3, 4, 5, 6, 7, 5])]   # mean 5 ppb
    chk = combine.combine_extracts(cfg, exts, ref)[0]
    ok, r, datum, refx, _ = trf.prepare(chk, ref)
    assert abs(trf.helmert(chk["xyz"], chk["cov"], refx, datum)[0][6] - 5.0) < 0.7
    # the aligned AC keeps its own Helmert scale
    ok, r, datum, refx, (xa, Ca) = trf.prepare(exts[0], ref, joint_scale=True)
    assert abs(trf.helmert(xa, Ca, refx, datum)[0][6] - 3.0) < 0.5


def test_aco_baseline_errors_are_calibrated(ref):
    """Simulated ACs with correlated formal errors, scaled up, and an error common to all of them: the ACo baseline
    residuals about their trend agree with its formal errors (the common-error factor), the ACs' do not."""
    from ivsmon import config
    cfg = config.load()
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    n = len(s.codes)
    truth = np.array([ref.at(c, s.epoch_mjd, s.domes.get(c)) for c in s.codes])
    L = np.linalg.cholesky(s.cov + 1e-12 * np.eye(3 * n))
    rng = np.random.default_rng(11)
    exts = []
    for sn in range(40):
        common = L @ rng.normal(size=3 * n)
        for ac, k in zip(["asi", "bkg", "dgfi", "gfz", "gsfc", "usno"], [1.6, 1.2, 2.0, 1.4, 1.2, 2.4]):
            x = truth.reshape(-1) + common + L @ rng.normal(size=3 * n) * k + rng.normal(0, 0.002, 3 * n)
            exts.append({"ac": ac, "session": f"r1{sn:04d}", "date": "", "version": "", "file": "", "method": "estimate",
                         "epoch": s.epoch_mjd + sn, "codes": s.codes, "names": {c: c for c in s.codes}, "domes": s.domes,
                         "xyz": x.reshape(-1, 3), "apriori": truth.copy(), "cov": s.cov.copy(), "stats": {}})
    out = trf.analyse(cfg, exts, ref, min_sessions=5)

    def ratio(ac):
        z = np.concatenate([np.array(b["v"]) / np.array(b["s"]) for b in out["bl"] if b["ac"] == ac])
        return 1.4826 * np.median(np.abs(z - np.median(z)))
    assert ratio("asi") > 1.4           # the AC's formal errors are optimistic
    assert ratio(cfg.check_ac) == pytest.approx(1.0, abs=0.25)


def test_aco_without_station_names(ref):
    """ACs that give no IVS 8-character names (free-text SITE/ID) must not break the combination."""
    from ivsmon import combine, config
    cfg = config.load()
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    rng = np.random.default_rng(2)
    exts = [{**_fake_ac(s, ref, ac, rng), "names": {}} for ac in ["asi", "bkg", "dgfi", "gfz", "gsfc"]]
    chk = combine.combine_extracts(cfg, exts, ref)
    assert len(chk) == 1 and chk[0]["names"] == {c: c for c in chk[0]["codes"]}


def test_constrained_solution_is_skipped(ref):
    """A solution with fixed/constrained positions (formal errors ~0.01 mm) is not used: it would dominate the WRMS."""
    s = sinex.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    d = _fake_ac(s, ref, "uav", np.random.default_rng(1))
    assert trf.prepare(d, ref) != "invalid"
    d["cov"] = np.eye(len(d["cov"])) * (1e-5) ** 2
    assert trf.prepare(d, ref) == "invalid"
