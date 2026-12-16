"""Several ITRF solutions: FTP mirror, build loop, manifest, labels, frame parameters."""

import json
import logging
from pathlib import Path

import numpy as np
import pytest

from ivsmon import cli, config, eop, fetch, trf
from ivsmon.parsers import itrf, sinex

DATA = Path(__file__).parent / "data"


# ---- FTP mirror ---------------------------------------------------------------------------------

class FakeFTP:
    """Just enough of ftplib.FTP for mirror_ftp: a directory of files with modification times."""

    files: dict[str, bytes] = {}
    stamps: dict[str, str] = {}
    fail: set[str] = set()
    downloads: list[str] = []

    def __init__(self, host, timeout=None):
        self.host = host

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def login(self):
        pass

    def cwd(self, path):
        self.path = path

    def nlst(self):
        return list(self.files)

    def voidcmd(self, cmd):
        return "213 " + self.stamps[cmd.split(" ", 1)[1]]

    def size(self, name):
        return len(self.files[name])

    def retrbinary(self, cmd, callback):
        name = cmd.split(" ", 1)[1]
        FakeFTP.downloads.append(name)
        if name in self.fail:
            import ftplib
            raise ftplib.error_temp("421 try later")
        callback(self.files[name])


@pytest.fixture
def ftp(monkeypatch):
    import ftplib
    FakeFTP.files = {"ITRF2020-u2025_VLBI.SSC.txt": b"ssc\n", "ITRF2020-u2025-psd-vlbi.snx": b"psd\n",
                     "ITRF2020-u2025_DORIS.SSC.txt": b"doris\n", "README": b"read me\n"}
    FakeFTP.stamps = {n: "20261101000000" for n in FakeFTP.files}
    FakeFTP.fail = set()
    FakeFTP.downloads = []
    monkeypatch.setattr(ftplib, "FTP", FakeFTP)
    return FakeFTP


SRC = {"ftp": "ftp://example.org/pub/ITRF2020-u2025/", "pattern": config.load().sources["itrf_u2025"]["pattern"]}


def test_mirror_ftp_downloads_matching_files_once(ftp, tmp_path):
    got = fetch.mirror("itrf_u2025", SRC, tmp_path)
    assert sorted(p.name for p in got) == ["ITRF2020-u2025-psd-vlbi.snx", "ITRF2020-u2025_VLBI.SSC.txt"]
    assert not list((tmp_path / "itrf_u2025").glob("*.part"))
    ftp.downloads.clear()
    assert fetch.mirror("itrf_u2025", SRC, tmp_path) == [] and ftp.downloads == []  # same stamp: nothing to do
    ftp.stamps["ITRF2020-u2025_VLBI.SSC.txt"] = "20261201000000"  # re-issued file: fetched again
    assert [p.name for p in fetch.mirror("itrf_u2025", SRC, tmp_path)] == ["ITRF2020-u2025_VLBI.SSC.txt"]


def test_mirror_ftp_bad_file_does_not_stop_the_rest(ftp, tmp_path, caplog):
    ftp.fail = {"ITRF2020-u2025-psd-vlbi.snx"}
    with caplog.at_level(logging.WARNING):
        got = fetch.mirror("itrf_u2025", SRC, tmp_path)
    assert [p.name for p in got] == ["ITRF2020-u2025_VLBI.SSC.txt"]
    assert "psd-vlbi" in caplog.text and not list((tmp_path / "itrf_u2025").glob("*.part"))
    manifest = json.loads((tmp_path / "itrf_u2025" / ".manifest.json").read_text())  # saved although a file failed
    assert list(manifest) == ["ITRF2020-u2025_VLBI.SSC.txt"]


def test_mirror_ftp_everything_failing_is_an_error(ftp, tmp_path):
    ftp.fail = set(ftp.files)
    with pytest.raises(RuntimeError):
        fetch.mirror("itrf_u2025", SRC, tmp_path)


def test_mirror_ftp_pattern_matching_nothing_is_logged(ftp, tmp_path, caplog):
    ftp.files = {"README": b"x"}
    with caplog.at_level(logging.WARNING):
        assert fetch.mirror("itrf_u2025", SRC, tmp_path) == []
    assert "matches the pattern" in caplog.text


# ---- build loop ---------------------------------------------------------------------------------

class Cfg:
    """Config with ITRF sources only (the build loop does not look at anything else)."""

    def __init__(self, **sources):
        self.sources = sources
        self.trf = {"min_sessions": 5}
        self.check_ac = "chk"


def _files(folder: Path, release: str):
    folder.mkdir(parents=True)
    (folder / f"{release}_VLBI.SSC.txt").write_text("x")
    (folder / f"{release}-psd-vlbi.snx").write_text("x")


class FakeRef:
    def __init__(self, ssc, psd, segments=1):
        self.segments = {"7369A": [1]} if segments else {}
        self.psd_skipped = 0


@pytest.fixture
def stubs(monkeypatch):
    monkeypatch.setattr(itrf, "ITRF", FakeRef)
    monkeypatch.setattr(trf, "analyse", lambda cfg, ex, ref, n, label, check=None: {"pos": [1], "bl": [], "label": label})
    from ivsmon import combine
    monkeypatch.setattr(combine, "combine_extracts", lambda cfg, ex, ref: [])
    monkeypatch.setattr(eop, "write_json", lambda data, out, name, demo=False: (out / name).write_text(json.dumps(data)) or out / name)


def test_build_itrf_order_names_and_default(stubs, tmp_path):
    data, out = tmp_path / "raw", tmp_path / "site"
    _files(data / "itrf", "ITRF2020-u2024")
    _files(data / "itrf_u2025", "ITRF2020-u2025")
    cfg = Cfg(itrf={"id": "u2024", "label": "ITRF2020-u2024"}, itrf_u2025={"id": "u2025", "label": "ITRF2020-u2025"},
              other={"files": []})
    sols = cli._build_itrf(cfg, [{"x": 1}], data, out)
    assert [s["id"] for s in sols] == ["u2024", "u2025"]
    assert (out / "trf-u2024.json").exists() and (out / "trf-u2025.json").exists()
    cli._write_itrf_manifest(sols, out)
    manifest = json.loads((out / "itrf.json").read_text())
    assert manifest["default"] == "u2025" and manifest["solutions"][0]["trf"] == "trf-u2024.json"
    assert "data" not in manifest["solutions"][0]


def test_build_itrf_skips_a_solution_that_reads_nothing(stubs, tmp_path, monkeypatch, caplog):
    data, out = tmp_path / "raw", tmp_path / "site"
    _files(data / "itrf", "ITRF2020-u2024")
    _files(data / "itrf_u2025", "ITRF2020-u2025")
    monkeypatch.setattr(itrf, "ITRF", lambda ssc, psd: FakeRef(ssc, psd, segments=0 if "u2025" in ssc.name else 1))
    cfg = Cfg(itrf={"id": "u2024", "label": "ITRF2020-u2024"}, itrf_u2025={"id": "u2025", "label": "ITRF2020-u2025"})
    with caplog.at_level(logging.ERROR):
        sols = cli._build_itrf(cfg, [{"x": 1}], data, out)
    assert [s["id"] for s in sols] == ["u2024"]  # the empty one is not published, so it cannot become the default
    assert "no VLBI positions" in caplog.text and not (out / "trf-u2025.json").exists()
    cli._write_itrf_manifest(sols, out)
    assert json.loads((out / "itrf.json").read_text())["default"] == "u2024"


def test_build_itrf_one_failing_solution_does_not_stop_the_build(stubs, tmp_path, monkeypatch, caplog):
    data, out = tmp_path / "raw", tmp_path / "site"
    _files(data / "itrf", "ITRF2020-u2024")
    _files(data / "itrf_u2025", "ITRF2020-u2025")

    def boom(ssc, psd):
        if "u2024" in ssc.name:
            raise IndexError("psd layout changed")
        return FakeRef(ssc, psd)

    monkeypatch.setattr(itrf, "ITRF", boom)
    cfg = Cfg(itrf={"id": "u2024", "label": "ITRF2020-u2024"}, itrf_u2025={"id": "u2025", "label": "ITRF2020-u2025"})
    with caplog.at_level(logging.ERROR):
        sols = cli._build_itrf(cfg, [{"x": 1}], data, out)
    assert [s["id"] for s in sols] == ["u2025"] and "psd layout changed" in caplog.text


def test_build_itrf_bad_or_duplicate_ids_and_stale_files(stubs, tmp_path, caplog):
    data, out = tmp_path / "raw", tmp_path / "site"
    out.mkdir()
    (out / "trf-old.json").write_text("{}")
    (out / "evolution.json").write_text("{}")
    _files(data / "itrf", "ITRF2020-u2024")
    _files(data / "itrf_b", "ITRF2020-u2024")
    _files(data / "itrf_c", "ITRF2020-u2024")
    cfg = Cfg(itrf={"id": "u2024", "label": "A"}, itrf_b={"id": "u2024", "label": "B"}, itrf_c={"id": "../x", "label": "C"})
    with caplog.at_level(logging.ERROR):
        sols = cli._build_itrf(cfg, [{"x": 1}], data, out)
    assert [s["label"] for s in sols] == ["A"] and caplog.text.count("not usable") == 2
    assert not (out / "trf-old.json").exists() and not (out / "evolution.json").exists()


def test_build_itrf_without_extracts_builds_nothing(stubs, tmp_path):
    data, out = tmp_path / "raw", tmp_path / "site"
    _files(data / "itrf", "ITRF2020-u2024")
    assert cli._build_itrf(Cfg(itrf={"id": "u2024", "label": "A"}), [], data, out) == []


def test_itrf_files_prefer_the_newest_release(tmp_path):
    for n in ("ITRF2020-u2024_VLBI.SSC.txt", "ITRF2020-u2025_VLBI.SSC.txt", "ITRF2020-u2024-psd-vlbi.snx",
              "ITRF2020-u2025-psd-vlbi.snx", "ITRF2020-u2025_GNSS.SSC.txt"):
        (tmp_path / n).write_text("x")
    ssc, psd = cli._itrf_files(tmp_path)
    assert "u2025" in ssc.name and "VLBI" in ssc.name and "u2025" in psd.name


# ---- analysis with a label, scale and the missing T/R of normal-equation solutions ---------------------

def _extract(path, ac, session="r41276", date="20260910"):
    st = sinex.read(path)
    return {"ac": ac, "session": session, "date": date, "version": "x", "file": path.name, "method": st.method,
            "epoch": st.epoch_mjd, "codes": st.codes, "names": st.names, "domes": st.domes, "xyz": st.xyz,
            "apriori": st.apriori, "cov": st.cov, "stats": st.stats}


def test_analyse_label_and_frame_parameters():
    cfg = config.load()
    ref = itrf.ITRF(DATA / "ITRF2020-u2024_VLBI.SSC.txt", DATA / "ITRF2020-u2024-psd-vlbi.snx")
    ex = [_extract(DATA / "20260910-r41276_vie2025b.snx.gz", "vie")]
    out = trf.analyse(cfg, ex, ref, min_sessions=1, label="ITRF2020-uTEST")
    assert out["reference"] == "ITRF2020-uTEST (NNT/NNR)" and out["itrf"] == "ITRF2020-uTEST"
    assert out["frame"], "a frame parameter set is expected for the session"
    for f in out["frame"]:
        # normal-equation solutions: translation and rotation are our datum (not shown), the scale is the AC's
        assert all(v is None or not np.isfinite(v) for p in ("tx", "ty", "tz", "rx", "ry", "rz") for v in f[p])
        assert all(v is not None and np.isfinite(v) for v in f["sc"])


def test_analyse_skips_sessions_without_epoch():
    cfg = config.load()
    ref = itrf.ITRF(DATA / "ITRF2020-u2024_VLBI.SSC.txt", DATA / "ITRF2020-u2024-psd-vlbi.snx")
    ex = [_extract(DATA / "20260910-r41276_vie2025b.snx.gz", "vie")]
    ex[0]["epoch"] = float("nan")
    out = trf.analyse(cfg, ex, ref, min_sessions=1, label="X")
    json.dumps(out, allow_nan=False)  # no NaN reaches the JSON the site parses
    assert not out["pos"]


# ---- extraction: which failures are final -------------------------------------------------------------

def _cand(n):
    return {"ac": "vie", "session": f"r4127{n}", "date": f"2026091{n}", "version": "vie2025b", "file": f"f{n}.snx",
            "url": f"https://example.org/f{n}.snx"}


def _run_extract(monkeypatch, tmp_path, behaviours):
    import requests

    class Resp:
        def __init__(self, status, body=b""):
            self.status_code, self.content = status, body

        def raise_for_status(self):
            if self.status_code >= 400:
                raise requests.HTTPError(f"HTTP {self.status_code}", response=self)

    def get(self, url, timeout=None):
        what = behaviours[url[-5]]
        if isinstance(what, Exception):
            raise what
        return Resp(*what)

    monkeypatch.setattr(requests.Session, "get", get)
    monkeypatch.setattr(trf.time, "sleep", lambda s: None)
    trf.extract([_cand(n) for n in behaviours_keys(behaviours)], tmp_path, budget_s=60, delay=0)
    return json.loads((tmp_path / ".done.json").read_text())


def behaviours_keys(b):
    return sorted(b)


def test_extract_retries_network_errors_but_not_unreadable_or_missing_files(monkeypatch, tmp_path):
    import requests
    done = _run_extract(monkeypatch, tmp_path, {
        "1": requests.ConnectionError("reset"),   # transient: tried again next run
        "2": (503,),                              # server error: tried again next run
        "3": (404,),                              # gone for good
        "4": (200, b"not a sinex file"),          # unreadable (truncated upload, error page): 3 runs, then given up
    })
    assert sorted(k for k in done if not k.startswith(".")) == ["20260913-r41273_vie.json.gz"]
    for _ in range(2):
        done = _run_extract(monkeypatch, tmp_path, {"1": requests.ConnectionError("reset"), "2": (503,),
                                                    "3": (404,), "4": (200, b"not a sinex file")})
    assert sorted(k for k in done if not k.startswith(".")) == ["20260913-r41273_vie.json.gz", "20260914-r41274_vie.json.gz"]


def test_build_itrf_one_aco_for_all_solutions(stubs, monkeypatch, tmp_path):
    """ACo is combined once (on the default, last ITRF) and the same solution is analysed on every ITRF."""
    from ivsmon import combine
    calls, seen = [], []
    aco = [{"ac": "chk"}]
    monkeypatch.setattr(combine, "combine_extracts", lambda cfg, ex, ref: calls.append(ref) or aco)
    monkeypatch.setattr(trf, "analyse", lambda cfg, ex, ref, n, label, check=None: seen.append(check) or {"pos": [1], "bl": [], "label": label})
    data, out = tmp_path / "raw", tmp_path / "site"
    _files(data / "itrf", "ITRF2020-u2024")
    _files(data / "itrf_u2025", "ITRF2020-u2025")
    cfg = Cfg(itrf={"id": "u2024", "label": "ITRF2020-u2024"}, itrf_u2025={"id": "u2025", "label": "ITRF2020-u2025"})
    cli._build_itrf(cfg, [{"ac": "gsfc"}], data, out)
    assert len(calls) == 1 and seen == [aco, aco]
