"""Regression test against the published ccivs x-pole residual statistics.

Table from https://ccivs.bkg.bund.de/index.php?uri=rapid/residuals/xpol, period
Aug 2025 – Oct 2026 (first session 2025-08-18, MJD 60905). The fixtures in tests/data/ccivs
are the real rapid series trimmed to that period.
"""

from pathlib import Path

import numpy as np
import pytest

from ivsmon import config, eop, stats
from ivsmon.parsers import eoxy

DATA = Path(__file__).parent / "data" / "ccivs"

# AC: offset, sigma, RMS, WRMS [µas], N
CCIVS_XPOL = {
    "asi": (34.92, 10.51, 127.19, 95.17, 83),
    "bkg": (-20.81, 13.50, 188.23, 138.95, 107),
    "gfz": (16.80, 8.22, 124.61, 64.74, 63),
    "opa": (125.57, 25.42, 148.71, 121.92, 24),
}


@pytest.fixture(scope="module")
def payload():
    cfg = config.load()
    records = []
    for f in DATA.glob("*.eoxy"):
        records += eoxy.read(f, eoxy.ac_from_filename(f.name))
    return eop.residuals(records, cfg, c04=None)


@pytest.mark.parametrize("ac", CCIVS_XPOL)
def test_xpol_vs_ivs_matches_ccivs(payload, ac):
    s = next(x for x in payload["series"] if x["ac"] == ac and x["ref"] == "IVS" and x["param"] == "xpol")
    got = stats.summarize(np.array(s["v"], float), np.array(s["e"], float))
    offset, sigma, rms, wrms, n = CCIVS_XPOL[ac]
    assert got.n == n
    assert got.offset == pytest.approx(offset, abs=0.01)
    assert got.sigma == pytest.approx(sigma, abs=0.01)
    assert got.rms == pytest.approx(rms, abs=0.01)
    assert got.wrms == pytest.approx(wrms, abs=0.01)


def test_eoxy_reader_handles_headerless_and_placeholders():
    recs = eoxy.read(DATA / "opa25r1X.eoxy", "opa")
    assert len(recs) == 24  # placeholder rows of sessions without OPA contribution dropped
    r = recs[-1]
    assert set(r.values) == {"xpol", "ypol", "ut1", "dx", "dy"}
    assert r.session.startswith(("r1", "r4"))
    comb = eoxy.read(DATA / "ivs2025a.eoxy", "ivs")
    assert comb[-1].session == "r41276"
    assert comb[-1].sigmas["dx"] == pytest.approx(0.129556e-3)  # mas -> arcsec


def test_ac_from_filename():
    assert eoxy.ac_from_filename("dgfi25r1X.eoxy") == "dgfi"
    assert eoxy.ac_from_filename("ivs2025a.eoxy") == "ivs"
    assert eoxy.ac_from_filename("asi2025a.eoxy.gz") == "asi"
