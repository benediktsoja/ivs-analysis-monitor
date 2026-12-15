"""USNO finals2000A reader, Intensive (.eopi) readers and references, latest-version selection."""

from pathlib import Path

import numpy as np
import pytest

from ivsmon import config, eop, intensives
from ivsmon.fetch import targets
from ivsmon.parsers import eopi, finals

DATA = Path(__file__).parent / "data"


def test_finals_rapid_only():
    f = finals.read(DATA / "finals_sample.txt")
    # Rapid (I) rows only: the predictions (P) at MJD 61330 are dropped.
    assert f.mjd.max() < 61300
    k = int(np.where(f.mjd == 61290)[0][0])
    assert f.values["xpol"][k] == pytest.approx(0.202440)
    assert f.values["ut1"][k] == pytest.approx(0.0006853)
    assert f.errors["ut1"][k] == pytest.approx(0.0000122)
    assert f.values["dx"][k] == pytest.approx(0.455e-3)  # mas -> arcsec


def test_eopi_layouts():
    usn = {r.session: r for r in eopi.read(DATA / "eopi" / "usn2025b.eopi", "usno")}
    gsf = {r.session: r for r in eopi.read(DATA / "eopi" / "gsf2023a.eopi", "gsfc")}
    assert usn["i26279"].values["ut1"] == pytest.approx(-0.02689060)
    assert usn["i26279"].sigmas["ut1"] == pytest.approx(8.2e-6)
    assert gsf["i26279"].values["ut1"] == pytest.approx(-0.0268930)  # GETPAR 2.1 layout
    # USNO and GSFC agree to a few µs for the same Intensive.
    assert abs(usn["i26279"].values["ut1"] - gsf["i26279"].values["ut1"]) < 5e-6


def test_eopi_opa_tai_to_utc():
    opa = eopi.read(DATA / "eopi" / "opa2026b.eopi", "opa")
    assert opa and all(abs(r.values["ut1"]) < 1 for r in opa)  # UT1-TAI (-37 s) converted
    assert all(r.session[0].isalpha() for r in opa)             # code found despite fewer columns


def test_median_reference():
    cfg = config.load()
    rec = lambda ac, v: eop.EopRecord(ac, "i26279", 61319.75, {"ut1": v}, {"ut1": 1e-5})
    rows = intensives.residuals([rec("usno", 0.10003), rec("vie", 0.10000), rec("bkg", 0.10001)], cfg, None, {})
    med = {r.ac: r.v for r in rows if r.ref == "MED"}
    assert med["usno"] == pytest.approx(25.0)   # 0.10003 - median(0.10000, 0.10001), in µs
    assert med["vie"] == pytest.approx(-20.0)


def test_latest_per_ac(monkeypatch):
    links = [(f"u/{n}", n) for n in ["usn2025a.eopi.gz", "usn2025b.eopi.gz", "bkg2025b.eopi.gz", "bkg2023a.eopi.gz"]]
    monkeypatch.setattr("ivsmon.fetch._links", lambda client, page, pattern: links)
    got = [n for _, n in targets({"index": "x", "pattern": ".", "latest_per": "^([a-z]{3})"})]
    assert got == ["bkg2025b.eopi.gz", "usn2025b.eopi.gz"]


def test_intensive_types():
    cfg = config.load()
    assert cfg.intensive_type("i26279") == "INT1"
    assert cfg.intensive_type("q26277") == "INT2"
    assert cfg.intensive_type("p2026279") == "USNO-P"
    assert cfg.intensive_type("r11276") is None and cfg.session_type("i26279") is None


def test_master_schedule_types():
    """INT3 shares the Q codes of INT2: only the master schedule tells them apart."""
    from ivsmon.parsers import ivscc
    m = ivscc.session_types(DATA / "ivscc_intensive_sample.html")
    assert set(m.values()) == {"IVS-INT-1", "IVS-INT-2", "IVS-INT-3", "VGOS-INT-A", "USNO-INT-Z"}
    q3 = next(c for c, t in m.items() if t == "IVS-INT-3")
    assert q3.startswith("q")
    cfg = config.load()
    assert cfg.intensive_type(q3) == "INT2"          # prefix fallback
    cfg.intensive_codes = {c: cfg.intensive_names[t] for c, t in m.items()}
    assert cfg.intensive_type(q3) == "INT3"          # master schedule


def test_vgos_vs_finals(tmp_path):
    """VO: AC − finals2000A = (AC − C04 from ccivs) + (C04 − finals2000A) at the epoch."""
    from ivsmon import vgos
    from ivsmon.parsers.c04 import C04
    cfg = config.load()
    # ccivs stores C04 minus AC: +100 µas means AC − C04 = −100 µas
    (tmp_path / "plotly_BKG.c04.xpol").write_text("MJD;date;year;residual;sigma;session\n61000.5;x;x;100.0;30.0;vo6001\n")
    days = np.arange(60990.0, 61011.0)
    flat = lambda v: {"xpol": np.full(days.shape, v)}
    c04 = C04(mjd=days, values=flat(0.1), errors=flat(10e-6))
    fin = C04(mjd=days, values=flat(0.1 + 40e-6), errors=flat(20e-6))   # finals 40 µas above C04
    rows = {r.ref: r for r in vgos.residuals(tmp_path, cfg, c04, {"FINALS": fin})}
    assert rows["C04"].v == pytest.approx(-100.0)
    assert rows["FINALS"].v == pytest.approx(-140.0)
    assert rows["FINALS"].e == pytest.approx(np.hypot(np.sqrt(30.0**2 - 10.0**2), 20.0))


def test_vgos_formal_errors_from_three_sigmas(tmp_path):
    """σ_IVS and σ_AC follow exactly from the AC − IVS, AC − C04 and IVS − C04 sigmas."""
    from ivsmon import vgos
    cfg = config.load()
    s_ac, s_ivs, s_c04 = 30.0, 10.0, 45.0
    line = lambda sig: f"MJD;date;year;residual;sigma;session\n61000.5;x;x;0.0;{sig};vo6001\n"
    (tmp_path / "plotly_BKG.xpol").write_text(line(np.hypot(s_ac, s_ivs)))
    (tmp_path / "plotly_BKG.c04.xpol").write_text(line(np.hypot(s_ac, s_c04)))
    (tmp_path / "plotly_COMBI.c04.xpol").write_text(line(np.hypot(s_ivs, s_c04)))
    f = {(r.ac, r.ref): r.f for r in vgos.residuals(tmp_path, cfg, None)}
    assert f[("bkg", "IVS")] == pytest.approx(s_ac, rel=1e-6)
    assert f[("ivs", "C04")] == pytest.approx(s_ivs, rel=1e-5)


def test_median_reference_different_epochs():
    """ACs at different epochs: compared as AC − C04 at their own epoch (UT1 drifts ~1 ms/day)."""
    from ivsmon.parsers.c04 import C04
    cfg = config.load()
    days = np.arange(61310.0, 61330.0)
    drift = -1e-3  # s/day
    from ivsmon.parsers.zonal import ut1_zonal
    truth = lambda m: 0.05 + drift * (m - 61310) + ut1_zonal(m)[0]   # UT1 with zonal tides, as C04
    c04 = C04(mjd=days, values={"ut1": np.array([truth(m) for m in days])}, errors={"ut1": np.full(days.shape, 1e-5)})
    recs = [eop.EopRecord(ac, "i26279", m, {"ut1": truth(m) + off}, {"ut1": 1e-5})
            for ac, m, off in [("usno", 61319.75, 20e-6), ("vie", 61319.80, 0.0), ("bkg", 61319.70, 0.0), ("gsfc", 61314.75, 0.0)]]
    med = {r.ac: r.v for r in intensives.residuals(recs, cfg, c04, {}) if r.ref == "MED"}
    assert med["usno"] == pytest.approx(20.0, abs=0.5)   # an hour apart would be ~40 µs with raw values
    assert med["gsfc"] == pytest.approx(0.0, abs=0.5)    # a mislabelled epoch (5 days) is harmless


def test_finals_with_predictions_keeps_ut1_p_rows():
    f = finals.read(DATA / "finals_sample.txt", predictions=True)
    assert f.mjd.max() >= 61330                     # the P rows are kept (relative comparisons only)
    assert finals.read(DATA / "finals_sample.txt").mjd.max() < 61300


def test_newest_sessions_compared_among_acs_without_reference():
    """Sessions beyond C04 and the rapid finals: AC-against-AC (MED) and REL values exist, from
    the series with predictions; a constant prediction error cancels."""
    cfg = config.load()
    mjd = np.arange(61300, 61400, 1.0)
    rate = -1.6e-3                                   # s/day, like the real UT1 drift

    from ivsmon.parsers.c04 import C04
    cfg = config.load()
    # ccivs stores C04 minus AC: +100 µas means AC − C04 = −100 µas
    (tmp_path / "plotly_BKG.c04.xpol").write_text("MJD;date;year;residual;sigma;session\n61000.5;x;x;100.0;30.0;vo6001\n")
    days = np.arange(60990.0, 61011.0)
    flat = lambda v: {"xpol": np.full(days.shape, v)}
    c04 = C04(mjd=days, values=flat(0.1), errors=flat(10e-6))
    fin = C04(mjd=days, values=flat(0.1 + 40e-6), errors=flat(20e-6))   # finals 40 µas above C04
    rows = {r.ref: r for r in vgos.residuals(tmp_path, cfg, c04, {"FINALS": fin})}
    assert rows["C04"].v == pytest.approx(-100.0)
    assert rows["FINALS"].v == pytest.approx(-140.0)
    assert rows["FINALS"].e == pytest.approx(np.hypot(np.sqrt(30.0**2 - 10.0**2), 20.0))


def test_vgos_formal_errors_from_three_sigmas(tmp_path):
    """σ_IVS and σ_AC follow exactly from the AC − IVS, AC − C04 and IVS − C04 sigmas."""
    from ivsmon import vgos
    cfg = config.load()
    s_ac, s_ivs, s_c04 = 30.0, 10.0, 45.0
    line = lambda sig: f"MJD;date;year;residual;sigma;session\n61000.5;x;x;0.0;{sig};vo6001\n"
    (tmp_path / "plotly_BKG.xpol").write_text(line(np.hypot(s_ac, s_ivs)))
    (tmp_path / "plotly_BKG.c04.xpol").write_text(line(np.hypot(s_ac, s_c04)))
    (tmp_path / "plotly_COMBI.c04.xpol").write_text(line(np.hypot(s_ivs, s_c04)))
    f = {(r.ac, r.ref): r.f for r in vgos.residuals(tmp_path, cfg, None)}
    assert f[("bkg", "IVS")] == pytest.approx(s_ac, rel=1e-6)
    assert f[("ivs", "C04")] == pytest.approx(s_ivs, rel=1e-5)


def test_median_reference_different_epochs():
    """ACs at different epochs: compared as AC − C04 at their own epoch (UT1 drifts ~1 ms/day)."""
    from ivsmon.parsers.c04 import C04
    cfg = config.load()
    days = np.arange(61310.0, 61330.0)
    drift = -1e-3  # s/day
    from ivsmon.parsers.zonal import ut1_zonal
    truth = lambda m: 0.05 + drift * (m - 61310) + ut1_zonal(m)[0]   # UT1 with zonal tides, as C04
    c04 = C04(mjd=days, values={"ut1": np.array([truth(m) for m in days])}, errors={"ut1": np.full(days.shape, 1e-5)})
    recs = [eop.EopRecord(ac, "i26279", m, {"ut1": truth(m) + off}, {"ut1": 1e-5})
            for ac, m, off in [("usno", 61319.75, 20e-6), ("vie", 61319.80, 0.0), ("bkg", 61319.70, 0.0), ("gsfc", 61314.75, 0.0)]]
    med = {r.ac: r.v for r in intensives.residuals(recs, cfg, c04, {}) if r.ref == "MED"}
    assert med["usno"] == pytest.approx(20.0, abs=0.5)   # an hour apart would be ~40 µs with raw values
    assert med["gsfc"] == pytest.approx(0.0, abs=0.5)    # a mislabelled epoch (5 days) is harmless


def test_finals_with_predictions_keeps_ut1_p_rows():
    f = finals.read(DATA / "finals_sample.txt", predictions=True)
    assert f.mjd.max() >= 61330                     # the P rows are kept (relative comparisons only)
    assert finals.read(DATA / "finals_sample.txt").mjd.max() < 61300


def test_newest_sessions_compared_among_acs_without_reference():
    """Sessions beyond C04 and the rapid finals: AC-against-AC (MED) and REL values exist, from
    the series with predictions; a constant prediction error cancels."""
    cfg = config.load()
    mjd = np.arange(61300, 61400, 1.0)
    rate = -1.6e-3                                   # s/day, like the real UT1 drift

    def series(offset, end):
        k = mjd <= end
        return finals.C04(mjd=mjd[k], values={"ut1": 0.0 + rate * (mjd[k] - 61300) + offset, **{p: np.zeros(k.sum()) for p in ("xpol", "ypol", "dx", "dy")}},
                          errors={p: np.full(k.sum(), 1e-6) for p in ("ut1", "xpol", "ypol", "dx", "dy")}) if hasattr(finals, "C04") else None

    from ivsmon.parsers.c04 import C04
    mk = lambda off, end: C04(mjd=mjd[mjd <= end], values={p: (rate * (mjd[mjd <= end] - 61300) + off if p == "ut1" else np.zeros((mjd <= end).sum())) for p in ("xpol", "ypol", "ut1", "dx", "dy")},
                              errors={p: np.full((mjd <= end).sum(), 1e-6) for p in ("xpol", "ypol", "ut1", "dx", "dy")})
    rapid = mk(0.0, 61330)                           # rapid ends 61330
    pred = mk(2e-4, 61399)                           # predictions carry a constant 200 µs error
    t = 61350.75                                     # session after the rapid series
    true = rate * (t - 61300)
    rec = lambda ac, dv, dt=0.0: eop.EopRecord(ac, "i26350", t + dt, {"ut1": true + rate * dt + dv}, {"ut1": 2e-5})
    recs = [rec("usno", 3e-5), rec("vie", 0.0, 0.002), rec("bkg", 1e-5), rec("gsfc", -4e-5, -0.001)]
    rows = intensives.residuals(recs, cfg, rapid, {"FINALS": rapid}, pred=pred)
    assert not [r for r in rows if r.ref in ("C04", "FINALS")]       # no absolute comparison
    med = {r.ac: r.v for r in rows if r.ref == "MED"}
    rel = {r.ac: r.v for r in rows if r.ref == "REL"}
    assert set(med) == set(rel) == {"usno", "vie", "bkg", "gsfc"}
    assert med["usno"] == pytest.approx(30 - np.median([0, 10, -40]), abs=0.01)   # µs; the 200 µs prediction error cancels
    assert rel["usno"] - rel["vie"] == pytest.approx(30.0, abs=0.01)
    # a covered session gets no REL rows
    t2 = 61310.5
    rec2 = lambda ac, dv: eop.EopRecord(ac, "i26340", t2, {"ut1": rate * (t2 - 61300) + dv}, {"ut1": 2e-5})
    rows2 = intensives.residuals([rec2("usno", 1e-5), rec2("vie", 0.0), rec2("bkg", -1e-5)], cfg, rapid, {"FINALS": rapid}, pred=pred)
    assert not [r for r in rows2 if r.ref == "REL"] and [r for r in rows2 if r.ref == "MED"]


def test_eopi_vgos_session_listed_per_baseline():
    # GSI VGOS-INT files: the solution of all baselines (186 obs) and one per baseline (93 obs each)
    # with the same session code; the whole-session solution must win, not the most precise line
    got = {r.session: r for r in eopi.read(DATA / "eopi" / "gsi2026a.eopi", "gsi")}
    assert got["c26347"].sigmas["ut1"] == pytest.approx(1.2e-5)
    assert got["c26346"].sigmas["ut1"] == pytest.approx(4.3e-6)
    assert len(got) == 3


def test_latest_version_by_year_not_name(monkeypatch):
    # gsi2026a replaces gsiint2d although "gsiint2d" sorts after "gsi2026a"
    links = [(f"u/{n}", n) for n in ["gsiint2d.eopi.gz", "gsi2026a.eopi.gz", "bkg2025b.eopi.gz"]]
    monkeypatch.setattr("ivsmon.fetch._links", lambda client, page, pattern: links)
    got = [n for _, n in targets({"index": "x", "pattern": ".", "latest_per": "^([a-z]{3})"})]
    assert got == ["bkg2025b.eopi.gz", "gsi2026a.eopi.gz"]
    assert [f.name for f in intensives.newest_files(DATA / "eopi")][-1].startswith("usn")
