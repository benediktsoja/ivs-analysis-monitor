"""Radio source positions from the session SINEX files: parsing, incremental extraction, analysis."""

import gzip
import json
import math
from pathlib import Path

import numpy as np
import pytest

from ivsmon import config, sources, trf
from ivsmon.parsers import sources as parser

DATA = Path(__file__).parent / "data"
MAS = 180 / math.pi * 3600e3

SNX = """%=SNX 2.02 IVS 26:125:00000 IVS 26:125:00000 26:125:86400 R 00000 2 S
+SOURCE/ID
*Code IERS nam ICRF designator  IAU name   IVS name
 0001 0017+200 J001937.8+202145 J0019+2021 0017+200
 0002 0016+731 J001945.7+732730 J0019+7327 0016+731
 0003 0000-000 J000000.0-000000 J0000-0000 0000-000
-SOURCE/ID
+SOLUTION/EPOCHS
 NONE ---- A 1 26:125:00000 26:125:86400 26:125:43200
-SOLUTION/EPOCHS
+SOLUTION/APRIORI
     1 RS_RA  0001  A    1 26:125:18058 rad  2  8.62328184246429D-02 0.00000D+00
     2 RS_DE  0001  A    1 26:125:18058 rad  2  3.55395794097239D-01 0.00000D+00
     3 RS_RA  0002  A    1 26:125:18058 rad  2  6.28318000000000D+00 0.00000D+00
     4 RS_DE  0002  A    1 26:125:18058 rad  2  1.28208986503107D+00 0.00000D+00
     5 RS_RA  0003  A    1 26:125:18058 rad  2  1.00000000000000D+00 0.00000D+00
     6 RS_DE  0003  A    1 26:125:18058 rad  2  0.00000000000000D+00 0.00000D+00
-SOLUTION/APRIORI
+SOLUTION/ESTIMATE
     1 RS_RA  0001  A    1 26:125:18058 rad  2  8.62328284246429D-02 1.00000D-09
     2 RS_DE  0001  A    1 26:125:18058 rad  2  3.55395694097239D-01 2.00000D-09
     3 RS_RA  0002  A    1 26:125:18058 rad  2  6.28318000000000D+00 0.00000D+00
     4 RS_DE  0002  A    1 26:125:18058 rad  2  1.28208996503107D+00 3.00000D-09
     5 RS_RA  0003  A    1 26:125:18058 rad  2  1.00000000000000D+00 0.00000D+00
     6 RS_DE  0003  A    1 26:125:18058 rad  2  0.00000000000000D+00 0.00000D+00
-SOLUTION/ESTIMATE
%ENDSNX
"""


@pytest.fixture
def snx(tmp_path):
    p = tmp_path / "x.snx.gz"
    p.write_bytes(gzip.compress(SNX.encode()))
    return p


def test_parse_units_names_and_fixed_parameters(snx):
    s = parser.read(snx)
    assert s is not None and sorted(s.rows) == ["0016+731", "0017+200"]  # 0000-000: nothing estimated
    a = s.rows["0017+200"]
    # rad -> corrections to the a priori, RA not scaled with cos(dec): 1e-8 rad = 2.0626 mas
    assert a["dra"] * MAS == pytest.approx(1e-8 * MAS) and a["ddec"] * MAS == pytest.approx(-1e-7 * MAS)
    assert a["sra"] == pytest.approx(1e-9) and a["sdec"] == pytest.approx(2e-9)
    b = s.rows["0016+731"]
    assert b["dra"] is None and b["sra"] is None  # standard deviation 0: RA not estimated
    assert b["ddec"] == pytest.approx(1e-7)
    assert s.icrf["0017+200"] == "J001937.8+202145"
    assert s.epoch_mjd == pytest.approx(61165.5, abs=1.0)


def test_parse_estimates_block_name_and_other_units(tmp_path):
    txt = SNX.replace("SOLUTION/ESTIMATE", "SOLUTION/ESTIMATES").replace(" rad  2  8.6232828", " mas  2  8.6232828")
    p = tmp_path / "y.snx"
    p.write_text(txt)
    s = parser.read(p)
    assert s is not None and "0016+731" in s.rows
    assert s.skipped_units == 0  # mas is converted, not skipped
    p.write_text(txt.replace(" rad  2  3.55395694", " furlong 2  3.55395694"))
    assert parser.read(p).skipped_units == 1


def test_no_estimates_gives_none(tmp_path):
    p = tmp_path / "z.snx"
    p.write_text(SNX.split("+SOLUTION/ESTIMATE")[0] + "%ENDSNX\n")
    assert parser.read(p) is None
    assert parser.read(DATA / "20260910-r41276_vie2025b.snx.gz") is not None  # a real file (ESTIMATES block)


def test_real_vie_file_is_free_and_in_rad():
    s = parser.read(DATA / "20260910-r41276_vie2025b.snx.gz")
    d = [abs(v["ddec"]) * MAS / (v["sdec"] * MAS) for v in s.rows.values() if v["ddec"] is not None]
    assert len(s.rows) > 40 and 0.2 < float(np.median(d)) < 3  # offsets of the size of the formal errors: not constrained


# ---- incremental extraction ---------------------------------------------------------------------------

def _cand(n, ac="vie"):
    return {"ac": ac, "session": f"r4127{n}", "date": f"2026091{n}", "version": "vie2025b", "file": f"f{n}.snx",
            "url": f"https://example.org/f{n}.snx"}


@pytest.fixture
def served(monkeypatch):
    import requests

    body = (DATA / "20260910-r41276_vie2025b.snx.gz").read_bytes()
    calls = []

    class Resp:
        status_code, content = 200, body

        def raise_for_status(self):
            pass

    monkeypatch.setattr(requests.Session, "get", lambda self, url, timeout=None: calls.append(url) or Resp())
    monkeypatch.setattr(trf.time, "sleep", lambda s: None)
    return calls


def test_extract_writes_stations_and_sources_and_flags_them(served, tmp_path):
    assert trf.extract([_cand(1), _cand(2)], tmp_path, 60, 0) == 2
    done = json.loads((tmp_path / ".done.json").read_text())
    assert sorted(done[".src"]) == ["20260911-r41271_vie.json.gz", "20260912-r41272_vie.json.gz"]
    assert (tmp_path / "20260911-r41271_vie.json.gz").exists() and (tmp_path / "src" / "20260911-r41271_vie.json.gz").exists()
    assert len(trf.load_extracts(tmp_path)) == 2          # the station loader does not see the source files
    assert len(sources.load_extracts(tmp_path)) == 2
    served.clear()
    assert trf.extract([_cand(1), _cand(2)], tmp_path, 60, 0) == 0 and not served  # nothing left to do


def test_old_files_are_extracted_again_for_sources_only_newest_first(served, tmp_path):
    trf.extract([_cand(1), _cand(2), _cand(3)], tmp_path, 60, 0)
    st = {p.name: p.read_bytes() for p in tmp_path.glob("*.json.gz")}
    # as before the sources existed: no source files, no .src records
    done = json.loads((tmp_path / ".done.json").read_text())
    del done[".src"]
    (tmp_path / ".done.json").write_text(json.dumps(done))
    for p in (tmp_path / "src").glob("*"):
        p.unlink()
    served.clear()
    # a new file comes first, then the backfill newest first; the budget (here: stop after the third) is respected
    new = _cand(4)
    n = trf.extract([_cand(1), _cand(2), _cand(3), new], tmp_path, 60, 0)
    assert n == 4 and [u[-6:] for u in served] == ["f4.snx", "f3.snx", "f2.snx", "f1.snx"]
    assert {p.name: p.read_bytes() for p in tmp_path.glob("*.json.gz") if "r41274" not in p.name} == st  # stations untouched
    assert len(sources.load_extracts(tmp_path)) == 4
    served.clear()
    assert trf.extract([_cand(n) for n in (1, 2, 3, 4)], tmp_path, 60, 0) == 0


def test_source_format_version_triggers_reextraction(served, tmp_path, monkeypatch):
    trf.extract([_cand(1)], tmp_path, 60, 0)
    served.clear()
    monkeypatch.setattr(sources, "SRC_VERSION", sources.SRC_VERSION + 1)
    assert trf.extract([_cand(1)], tmp_path, 60, 0) == 1 and len(served) == 1
    assert json.loads((tmp_path / "src" / "20260911-r41271_vie.json.gz").read_bytes() and
                      gzip.open(tmp_path / "src" / "20260911-r41271_vie.json.gz", "rt").read())["format"] == sources.SRC_VERSION


def test_combination_is_not_downloaded_again_for_sources(served, tmp_path):
    trf.extract([_cand(1, "ivs")], tmp_path, 60, 0, src_skip={"ivs"})
    done = json.loads((tmp_path / ".done.json").read_text())
    done[".src"] = {}
    (tmp_path / ".done.json").write_text(json.dumps(done))
    served.clear()
    assert trf.extract([_cand(1, "ivs")], tmp_path, 60, 0, src_skip={"ivs"}) == 0 and not served


def test_source_problem_does_not_stop_stations(served, tmp_path, monkeypatch):
    def boom(*a, **k):
        raise ValueError("odd file")

    monkeypatch.setattr(sources, "extract_file", boom)
    assert trf.extract([_cand(1)], tmp_path, 60, 0) == 1
    done = json.loads((tmp_path / ".done.json").read_text())
    assert "20260911-r41271_vie.json.gz" in done and ".src" in done and not done[".src"]  # retried by a later run


# ---- analysis ----------------------------------------------------------------------------------------

def _ex(ac, session, epoch, rows):
    return {"ac": ac, "session": session, "date": "2026", "version": "v", "epoch": epoch, "icrf": {}, "rows": rows}


def test_reference_is_common_and_ra_wraps():
    # two ACs with a different a priori for one source near RA = 0: the difference must show as AC difference
    mas = 1 / MAS
    ra0 = 1e-6
    ex = [_ex("asi", f"r1{k:04d}", 61000 + k, [["0000+000", ra0 + 0.1 * mas, 0.0, 0.0, 0.0, 0.3, 0.3]]) for k in range(6)]
    ex += [_ex("bkg", f"r1{k:04d}", 61000 + k, [["0000+000", 2 * math.pi + ra0 - 0.1 * mas, 0.0, 0.0, 0.0, 0.3, 0.3]]) for k in range(6)]
    ex += [_ex("gfz", f"r1{k:04d}", 61000 + k, [["0000+000", ra0, 0.0, 0.0, 0.0, 0.3, 0.3]]) for k in range(6)]
    cfg = config.load()
    out = sources.analyse(cfg, ex, min_sessions=5, ac_order=["asi", "bkg", "gfz", "ivs"])
    by = {s["ac"]: s for s in out["series"]}
    assert by["asi"]["a"][0] == 10 and by["bkg"]["a"][0] == -10 and by["gfz"]["a"][0] == 0  # integers of 0.01 mas
    assert out["acs"][-1]["key"] == "ivs" and out["acs"][-2]["key"] == "chk"


def test_consensus_clips_outliers_and_weights_by_error():
    v = np.array([1.0, 1.1, 0.9, 1.05, 30.0])
    s = np.array([0.2, 0.2, 0.2, 0.2, 0.2])
    val, err, n = sources.consensus(v, s)
    assert n == 4 and val == pytest.approx(1.05, abs=0.06) and 0.19 < err < 0.3  # formal 0.18 plus the AC scatter
    # a loosely constrained AC (formal error 5 mas) does not move the consensus
    v2 = np.array([1.0, 1.0, 1.0, 3.0])
    s2 = np.array([0.2, 0.2, 0.2, 5.0])
    assert sources.consensus(v2, s2)[0] == pytest.approx(1.0)
    assert sources.consensus(v[:2], s[:2]) is None


def test_cos_dec_and_fixed_components_in_series():
    cfg = config.load()
    dec = math.radians(60)
    ex = [_ex(ac, f"r1{k:04d}", 61000 + k, [["0100+600", 1.0, dec, 2.0, 3.0, 0.5, 0.4]]) for ac in ("asi", "bkg", "gfz") for k in range(6)]
    ex += [_ex("iaa", f"r1{k:04d}", 61000 + k, [["0100+600", 1.0, dec, None, 3.0, None, 0.4]]) for k in range(6)]
    out = sources.analyse(cfg, ex, min_sessions=5)
    by = {s["ac"]: s for s in out["series"]}
    assert by["asi"]["a"][0] == 100 and by["asi"]["d"][0] == 300 and by["asi"]["sa"][0] == 25  # 2 mas * cos 60 deg
    assert by["iaa"]["a"][0] is None and by["iaa"]["d"][0] == 300
    assert by["chk"]["a"][0] == 100 and by["chk"]["n"][0] == 3  # IAA has no RA: it joins the Dec consensus only
    assert out["sources"]["0100+600"][1] == pytest.approx(60.0, abs=1e-3)


def test_icrf3_is_the_reference_where_available(tmp_path):
    from ivsmon.parsers import icrf3
    f = tmp_path / "icrf3sx.txt"
    f.write_text("ICRF J000020.3-322101    2357-326       00 00 20.39997606    -32 21 01.2337415     0.00000804     0.0002624 -0.0602   56559.8  52306.7  57776.0     4    237      0\n"
                 "ICRF J000108.6+191433    2358+189   D   00 01 08.62156616     19 14 33.8017136     0.00000260     0.0000472 -0.0314   55771.9  50085.5  58205.8   168   3584      0\n")
    cat = icrf3.read(f)
    ra, de = cat["2357-326"]
    assert abs(math.degrees(ra) - 0.0849999) < 1e-6 and de < 0 and abs(math.degrees(de) + 32.35034) < 1e-4
    assert cat["2358+189"] == cat["J000108.6+191433"]
    ex = [_ex(ac, f"r1{k:04d}", 61000 + k, [["2357-326", ra + 0.1 / MAS, de, 0.0, 0.0, 0.3, 0.3]]) for ac in ("asi", "bkg", "gfz") for k in range(6)]
    out = sources.analyse(config.load(), ex, min_sessions=5, ac_order=["asi", "bkg", "gfz", "ivs"], icrf3=cat)
    assert {s["ac"]: s["a"][0] for s in out["series"]}["asi"] == round(0.1 * math.cos(de) * 100)
