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
    return eop.payload(eop.residuals(records, cfg, c04=None), cfg)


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


# ---- session protocols, archive, timeliness, residual CSVs ---------------------------------

from ivsmon.parsers import ccivs  # noqa: E402


def test_protocol():
    p = ccivs.parse_protocol((DATA / "mail_20260910-r41276.txt").read_text(encoding="latin-1"))
    assert p.session == "r41276" and str(p.date) == "2026-09-10"
    assert p.combi_n_obs == 10251
    assert p.acs["AUS"].status == "no contribution" and p.acs["AUS"].weight is None
    gfz = p.acs["GFZ"]
    assert (gfz.status, gfz.weight, gfz.n_obs) == ("passed", 0.72, 1059)
    assert gfz.variance_factor == pytest.approx(1.754662805186222)
    assert (gfz.scale_ppb, gfz.scale_sigma_ppb) == (2.57, 0.88)
    assert p.acs["ASI"].variance_factor == pytest.approx(0.973644034033361)  # Fortran D exponent


def test_protocol_keeps_published_inconsistencies():
    # ccivs lists a weighting factor for UAV although UAV is marked "no contribution"
    p = ccivs.parse_protocol((DATA / "mail_20260319-r41251.txt").read_text(encoding="latin-1"))
    assert p.acs["UAV"].status == "no contribution" and p.acs["UAV"].weight == 25.14


def test_archive_and_timeliness():
    rows = ccivs.parse_archive((DATA / "archive_head.html").read_text(encoding="latin-1"))
    assert rows[0][1] == "r41276" and str(rows[0][2]) == "2026-09-30"
    t = ccivs.parse_timeliness((DATA / "timeliness_head.html").read_text(encoding="latin-1"))
    assert ("ASI/CGS", "r11277", __import__("datetime").date(2026, 10, 6)) in t
    assert {c for c, _, _ in t} <= {"ASI/CGS", "AUS", "BKG", "DGFI-TUM", "GFZ", "GSFC", "IGE",
                                    "NMA", "OPA", "OSO", "UAV", "USNO", "VIE", "COMBI"}


def test_residual_csv_sign():
    rows = ccivs.read_residual_csv(DATA / "plotly_BKG.vgos.xpol")
    first = (DATA / "plotly_BKG.vgos.xpol").read_text().splitlines()[1].split(";")
    assert rows[0].session == first[5] and rows[0].value == -float(first[3])  # AC minus combined


def test_ac_minus_c04_matches_ccivs():
    """Our C04 interpolation and residual sigmas reproduce ccivs' own AC − C04 residuals."""
    from ivsmon.parsers import c04 as c04_mod

    cfg = config.load()
    c04 = c04_mod.read(DATA / "eopc04.tail")
    rows = eop.residuals(eoxy.read(DATA / "bkg25r1X.eoxy", "bkg"), cfg, c04)
    ours = {r.session: r for r in rows if r.ref == "C04" and r.param == "xpol"}
    # stay 2 days inside the trimmed C04 so the 4-point interpolation is centred as with full C04
    theirs = [r for r in ccivs.read_residual_csv(DATA / "plotly_BKG.rapid.c04.xpol")
              if r.session in ours and c04.mjd[0] + 2 < r.mjd < c04.mjd[-1] - 2]
    assert len(theirs) > 20
    for t in theirs:
        assert ours[t.session].v == pytest.approx(t.value, abs=0.02)
        assert ours[t.session].e == pytest.approx(t.sigma, rel=1e-4)


def test_ut1_minus_c04_close_to_ccivs():
    """UT1: with the zonal tides removed before interpolation (IERS EOP Centre procedure) our
    AC − C04 is within ~1.3 µs rms of ccivs (4-point Lagrange on raw UT1: 1.5 µs, linear: 16 µs)."""
    import numpy as np
    from ivsmon.parsers import c04 as c04_mod

    cfg = config.load()
    c04 = c04_mod.read(DATA / "eopc04.tail")
    rows = eop.residuals(eoxy.read(DATA / "bkg25r1X.eoxy", "bkg"), cfg, c04)
    ours = {r.session: r for r in rows if r.ref == "C04" and r.param == "ut1"}
    theirs = [r for r in ccivs.read_residual_csv(DATA / "plotly_BKG.rapid.c04.dut1")
              if r.session in ours and c04.mjd[0] + 2 < r.mjd < c04.mjd[-1] - 2]
    assert len(theirs) > 20
    d = np.array([ours[t.session].v - t.value for t in theirs])
    assert np.sqrt(np.mean(d**2)) < 1.4 and np.abs(d).max() < 4.5
