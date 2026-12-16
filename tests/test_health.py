import json
from datetime import datetime, timedelta, timezone

from ivsmon import health

T0 = datetime(2026, 12, 1, 6, tzinfo=timezone.utc)


def run(prev, results, t, extra=()):
    return health.record(prev, results, list(extra), now=t)


def daily(n, source="c04", fail_from=None):
    st = None
    for i in range(n):
        t = T0 + timedelta(days=i)
        err = "HTTP 500" if fail_from is not None and i >= fail_from else None
        st = run(st, {source: (0 if err else 1, err)}, t)
    return st


def test_record_tracks_new_data_and_failures():
    st = run(None, {"a": (2, None), "b": (0, None)}, T0)
    assert st["outcome"] == "ok" and st["last_ok"] == st["time"] and st["failed"] == []
    assert st["sources"]["a"]["last_new"] == st["time"] and st["sources"]["b"]["last_new"] is None
    st = run(st, {"a": (0, None), "b": (0, "boom")}, T0 + timedelta(hours=12), extra=["aux_reports"])
    assert st["outcome"] == "partial" and st["failed"] == ["b", "aux_reports"]
    assert st["sources"]["a"]["last_new"].startswith("2026-12-01T06")  # unchanged: nothing new
    assert st["sources"]["b"]["fail_streak"] == 1
    st = run(st, {"a": (0, "x"), "b": (0, "boom")}, T0 + timedelta(days=1))
    assert st["outcome"] == "failed" and st["last_ok"].startswith("2026-12-01T18")  # last non-failed run kept
    assert st["sources"]["b"]["fail_streak"] == 2
    st = run(st, {"a": (1, None), "b": (0, None)}, T0 + timedelta(days=2))
    assert st["sources"]["b"]["fail_streak"] == 0


def test_history_is_capped():
    assert len(daily(60)["sources"]["c04"]["new_history"]) == health.HISTORY


def test_fresh_is_ok():
    st = daily(20)
    h = health.build(st, now=T0 + timedelta(days=19, hours=10))
    assert h["status"] == "ok" and h["problems"] == [] and h["counts"]["sources"] == 1


def test_old_fetch_warns():
    st = daily(10)
    h = health.build(st, now=T0 + timedelta(days=9, hours=60))
    assert [p["kind"] for p in h["problems"]] == ["fetch_old"] and h["status"] == "warn"


def test_failed_runs_do_not_refresh_last_ok():
    st = daily(10, fail_from=5)  # last good run on day 4, the later ones failed
    h = health.build(st, now=T0 + timedelta(days=9, hours=1))
    kinds = {p["kind"] for p in h["problems"]}
    assert kinds == {"fetch_old", "failing"}


def test_failing_source_needs_a_streak():
    st = run(None, {"a": (1, None), "b": (0, "x")}, T0)
    assert health.build(st, now=T0)["problems"] == []
    for i in range(1, health.FAIL_STREAK_WARN):
        st = run(st, {"a": (1, None), "b": (0, "x")}, T0 + timedelta(hours=12 * i))
    p = health.build(st, now=T0 + timedelta(days=2))["problems"]
    assert len(p) == 1 and p[0]["kind"] == "failing" and p[0]["source"] == "b"


def test_stale_source_uses_own_cadence():
    st = None
    for i in range(10):  # new data every day, then silence
        st = run(st, {"c04": (1, None), "x": (0, None)}, T0 + timedelta(days=i))
    after = health.build(st, now=T0 + timedelta(days=9))["sources"]["c04"]["stale_after_days"]
    assert after == health.MIN_STALE_DAYS
    # the fetch keeps running (nothing new): a source silent for 10 days is flagged, 5 days is not
    for i in range(10, 20):
        st = run(st, {"c04": (0, None), "x": (0, None)}, T0 + timedelta(days=i))
    h5 = health.build(st, now=T0 + timedelta(days=9 + 5, hours=1))
    h12 = health.build(st, now=T0 + timedelta(days=19, hours=1))
    assert not any(p["kind"] == "stale" for p in h5["problems"])
    assert [p["source"] for p in h12["problems"] if p["kind"] == "stale"] == ["c04"]


def test_rare_sources_are_not_flagged():
    st = None
    for i in range(8):  # an ITRF-like source: a release every 200 days, but the rule is name based
        st = run(st, {"itrf_u2025": (1, None)}, T0 + timedelta(days=200 * i))
    h = health.build(st, now=T0 + timedelta(days=200 * 7 + 400))
    assert h["sources"]["itrf_u2025"]["stale_after_days"] is None
    assert not [p for p in h["problems"] if p["kind"] == "stale"]


def test_irregular_source_gets_a_wide_threshold():
    st = None
    t = T0
    for gap in (1, 30, 2, 45, 3, 20):  # sporadic: largest gap 45 days
        t += timedelta(days=gap)
        st = run(st, {"s": (1, None)}, t)
    assert health.stale_after_days("s", st["sources"]["s"]) >= 90


def test_config_override():
    st = daily(10)
    s = st["sources"]["c04"]
    assert health.stale_after_days("c04", s, 0) is None
    assert health.stale_after_days("c04", s, 12) == 12.0


def test_few_events_no_cadence():
    assert health.stale_after_days("c04", daily(3)["sources"]["c04"]) is None


def test_old_format_and_missing_record():
    old = {"time": "2026-12-01T06:00:00+00:00", "failed": ["opar_latency"]}  # before health tracking
    h = health.build(old, now=T0 + timedelta(hours=5))
    assert h["fetch"]["failed"] == ["opar_latency"] and h["sources"] == {}
    h = health.build(None, now=T0)
    assert h["status"] == "warn" and h["problems"][0]["kind"] == "nofetch" and h["fetch"] is None


def test_write_roundtrip(tmp_path):
    h = health.build(daily(10), now=T0 + timedelta(days=9, hours=2))
    p = health.write(h, tmp_path / "data")
    assert json.loads(p.read_text())["status"] == "ok"


def test_summary(tmp_path):
    assert health.summary(tmp_path / "none.json")[0] == "missing"
    st = run(None, {"a": (1, None), "b": (0, "boom\nline")}, T0)
    p = health.write(health.build(st, now=T0), tmp_path)
    status, text = health.summary(p)
    assert status == "warn" and "b" in text and "\n" not in text
    p = health.write(health.build(run(None, {"a": (1, None)}, T0), now=T0), tmp_path)
    assert health.summary(p) == ("ok", "")
