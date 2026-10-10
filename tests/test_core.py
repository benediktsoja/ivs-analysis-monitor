import json
import math
import subprocess
from pathlib import Path

import numpy as np
import pytest

from ivsmon import config, eop, stats
from ivsmon.demo import generate
from ivsmon.parsers import c04 as c04_mod
from ivsmon.parsers.zonal import ut1_zonal

ROOT = Path(__file__).resolve().parent.parent

# Shared fixture for the Python and JavaScript statistics (site/stats.js).
VALUES = [100.0, -50.0, 20.0, 300.0, 10.0]
SIGMAS = [50.0, 40.0, 60.0, 100.0, 30.0]


def test_summary_definitions():
    s = stats.summarize(VALUES, SIGMAS)
    v = np.array(VALUES)
    w = 1 / np.array(SIGMAS) ** 2
    offset = (w * v).sum() / w.sum()
    wrms = math.sqrt((w * (v - offset) ** 2).sum() / w.sum())
    assert s.offset == pytest.approx(offset)
    assert s.wrms == pytest.approx(wrms)
    assert s.sigma == pytest.approx(wrms / 2)  # sqrt(n - 1) with n = 5
    assert s.rms == pytest.approx(math.sqrt(np.mean((v - offset) ** 2)))
    assert s.n == 5


def test_summary_ignores_invalid():
    assert stats.summarize([1.0, np.nan, 3.0, 4.0], [1.0, 1.0, 0.0, 2.0]).n == 2
    assert stats.summarize([], []) is None


def test_js_stats_match_python():
    node = subprocess.run(["which", "node"], capture_output=True, text=True).stdout.strip()
    if not node:
        pytest.skip("node not installed")
    script = (
        "const S=require(process.argv[1]);"
        f"console.log(JSON.stringify(S.summarize({json.dumps(VALUES)},{json.dumps(SIGMAS)})))"
    )
    out = subprocess.run([node, "-e", script, str(ROOT / "site" / "stats.js")],
                         capture_output=True, text=True, check=True).stdout
    js = json.loads(out)
    py = stats.summarize(VALUES, SIGMAS).as_dict()
    for k in py:
        assert js[k] == pytest.approx(py[k])


SCALE_V = [12.0, -30.0, 5.0, 44.0, -8.0, 20.0, 2.0, -15.0]
SCALE_F = [10.0, 12.0, 8.0, 15.0, 9.0, 11.0, 10.0, 13.0]
SCALE_T = [14.0, 15.0, 11.0, 18.0, 12.0, 13.0, 15.0, 16.0]
# some entries without a reference error (sigma = formal): Python and JS once differed here
MIX_V = [12.0, -30.0, 5.0, 44.0, -8.0, 20.0, 2.0, -15.0, 3.0]
MIX_F = [10.0, 12.0, 8.0, 15.0, 9.0, 11.0, 10.0, 13.0, 10.0]
MIX_T = [10.0, 12.0, 8.0, 15.0, 9.0, 200.0, 200.0, 200.0, 200.0]


def test_error_scale():
    rng = np.random.default_rng(1)
    f = rng.uniform(5, 15, 4000)
    r = rng.uniform(3, 8, 4000)
    v = rng.normal(0, np.sqrt((1.7 * f) ** 2 + r**2))
    assert stats.error_scale(v, f, np.hypot(f, r)) == pytest.approx(1.7, rel=0.05)
    assert stats.error_scale(rng.normal(0, 2.0 * f), f) == pytest.approx(2.0, rel=0.05)
    assert math.isnan(stats.error_scale([1, 2, 3], [1, 1, 1]))
    assert stats.error_scale(SCALE_V, SCALE_F, [100.0] * 8) == 0.0


def test_js_error_scale_matches_python():
    node = subprocess.run(["which", "node"], capture_output=True, text=True).stdout.strip()
    if not node:
        pytest.skip("node not installed")
    script = (
        "const S=require(process.argv[1]);"
        f"console.log(JSON.stringify([S.errorScale({json.dumps(SCALE_V)},{json.dumps(SCALE_F)},{json.dumps(SCALE_T)}),"
        f"S.errorScale({json.dumps(SCALE_V)},{json.dumps(SCALE_F)}),"
        f"S.errorScale({json.dumps(MIX_V)},{json.dumps(MIX_F)},{json.dumps(MIX_T)})]))"
    )
    out = subprocess.run([node, "-e", script, str(ROOT / "site" / "stats.js")],
                         capture_output=True, text=True, check=True).stdout
    js = json.loads(out)
    assert js[2] == pytest.approx(stats.error_scale(MIX_V, MIX_F, MIX_T), rel=1e-9)
    assert js[0] == pytest.approx(stats.error_scale(SCALE_V, SCALE_F, SCALE_T), rel=1e-9)
    assert js[1] == pytest.approx(stats.error_scale(SCALE_V, SCALE_F), rel=1e-9)
    assert js[0] > 0


def test_session_types():
    cfg = config.load()
    assert cfg.session_type("R11180") == "R1"
    assert cfg.session_type("r41180") == "R4"
    assert cfg.session_type("VO5012") == "VO"
    assert cfg.session_type("q25001") is None


def _c04_file(tmp_path, ut1_jump_mjd=None):
    lines = ["# header"]
    for k, mjd in enumerate(range(60000, 60030)):
        # like real C04: UT1 contains the zonal tides (removed and restored by the interpolation)
        ut1 = 0.2 - 0.001 * k + float(ut1_zonal(mjd)[0]) + (1.0 if ut1_jump_mjd and mjd >= ut1_jump_mjd else 0.0)
        x = 0.1 + 1e-3 * np.sin(k / 5)
        vals = [2023, 1, 1, 0, mjd, x, 0.3, ut1, 1e-4, -1e-4, 0, 0, 0.001] + [3e-5] * 8
        lines.append(" ".join(f"{v:.9f}" if isinstance(v, float) else str(v) for v in vals))
    p = tmp_path / "eopc04.1962-now"
    p.write_text("\n".join(lines) + "\n")
    return p


def test_c04_cubic_interpolation(tmp_path):
    c = c04_mod.read(_c04_file(tmp_path))
    mjd = 60010.37
    k = mjd - 60000
    expected = 0.1 + 1e-3 * np.sin(k / 5)
    assert c.interpolate(mjd, "xpol")[0] == pytest.approx(expected, abs=1e-7)
    assert np.isnan(c.interpolate(59000.0, "xpol")[0])


def test_c04_leap_second(tmp_path):
    c = c04_mod.read(_c04_file(tmp_path, ut1_jump_mjd=60015))
    assert c.interpolate(60014.5, "ut1")[0] == pytest.approx(0.2 - 0.0145 + ut1_zonal(60014.5)[0], abs=1e-8)
    assert c.interpolate(60015.5, "ut1")[0] == pytest.approx(1.2 - 0.0155 + ut1_zonal(60015.5)[0], abs=1e-8)


def test_demo_payload_shape():
    cfg = config.load()
    records, c04 = generate(cfg)
    payload = eop.payload(eop.residuals(records, cfg, c04), cfg)
    refs = {s["ref"] for s in payload["series"]}
    assert refs == {"C04", "IVS"}
    assert all(len(s["i"]) == len(s["v"]) == len(s["e"]) for s in payload["series"])
    assert {"R1", "R4", "VO"} <= set(payload["sessions"]["type"])
    # combined solution is not compared with itself
    assert not any(s["ac"] == cfg.combined_ac and s["ref"] == "IVS" for s in payload["series"])


def test_c04_file_preference(tmp_path):
    """The configured C04 source wins; the former hpiers file is the fallback."""
    from ivsmon.cli import _c04_files
    cfg = config.load()
    (tmp_path / "c04").mkdir()
    old = tmp_path / "c04" / "eopc04.1962-now"
    old.write_text("x")
    assert _c04_files(cfg, tmp_path) == [old]
    new = tmp_path / "c04" / "EOP_20u24_C04_one_file_1962-now.txt"
    new.write_text("x")
    assert _c04_files(cfg, tmp_path) == [new, old]
