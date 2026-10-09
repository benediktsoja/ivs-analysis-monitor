"""IVS analysis reports (observations scheduled / correlated / recoverable / used)."""

from pathlib import Path

from ivsmon.parsers import report

DATA = Path(__file__).parent / "data" / "reports"


def test_ivs_report():
    r = report.read(DATA / "r11276-IVS-analysis-report-20260924-1555.txt")
    assert (r["ac"], r["session"]) == ("IVS", "r11276")
    assert (r["scheduled"], r["correlated"], r["recoverable"], r["used"]) == (6612, 2644, 2120, 2019)
    assert r["fit_ps"] == 43.785
    assert "Minused out" in r["problems"] and "Parameterization" not in r["problems"]
    st = r["stations"]
    assert st["AGGO"] == {"scheduled": 396, "recoverable": 277, "used": 274, "flag": ""}
    assert st["MATERA"]["flag"] == "MISSED" and st["MATERA"]["used"] is None
    assert st["ONSALA60"]["flag"] == "NOT CORR"
    assert len(st) == 11


def test_ac_and_old_reports():
    b = report.read(DATA / "r11276-bkg-analysis-report-20260925-0824.txt")
    assert (b["ac"], b["used"], b["fit_ps"]) == ("BKG", 2039, 34.52)
    o = report.read(DATA / "r4927-IVS-analysis-report-20200121-1400.txt")
    assert (o["scheduled"], o["used"]) == (3514, 1753)
    assert o["stations"]["NYALE13S"]["flag"] == "NOT CORR"
