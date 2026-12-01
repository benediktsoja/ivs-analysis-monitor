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
