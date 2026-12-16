"""Health of the pipeline itself: did the daily fetch run, which sources deliver new data.

`record()` is called at the end of `fetch` and extends data/raw/fetched.json (kept in the
Actions cache with the raw mirror) with a per-source state: last success, last time new data
arrived, consecutive failures and the dates of recent new-data events. `build()` evaluates that
state against the clock and `write()` stores the result as site/data/health.json, which the page
reads to show the freshness line and, when something is wrong, a warning banner.

Cadence of a source is derived from its own history of new-data events (median and largest gap),
so a source that legitimately changes rarely is not flagged. Sources named in EXEMPT, or with
`stale_days: 0` in the config, are never flagged for missing new data (failures still are).
"""

from __future__ import annotations

import json
import statistics
from datetime import datetime, timezone
from pathlib import Path

FETCH_MAX_AGE_H = 48        # last successful fetch run older than this: banner
FAIL_STREAK_WARN = 3        # a source that failed this many runs in a row (runs are twice a day)
MIN_EVENTS = 5              # new-data events needed before a cadence is trusted
MIN_STALE_DAYS = 7          # never flag a source for less than a week without new data
HISTORY = 30                # events kept per source
EXEMPT_PREFIXES = ("itrf", "ivscc_stations")  # reference-frame releases and the station list: months apart


def _iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).isoformat(timespec="seconds")


def _parse(s: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(s) if s else None
    except ValueError:
        return None


def record(prev: dict | None, results: dict[str, tuple[int, str | None]], extra_failed: list[str],
           now: datetime | None = None) -> dict:
    """New content of fetched.json.

    prev: the old content (or None). results: source -> (number of new/changed files, error text or None).
    extra_failed: parts of the run outside `sources` that failed (reports, latency, sinex).
    """
    now = now or datetime.now(timezone.utc)
    t = _iso(now)
    old = (prev or {}).get("sources") or {}
    sources = {}
    for name, (changed, error) in results.items():
        o = old.get(name) or {}
        s = {"ok": error is None, "changed": int(changed), "error": error,
             "last_ok": t if error is None else o.get("last_ok"),
             "last_new": t if error is None and changed > 0 else o.get("last_new"),
             "fail_streak": 0 if error is None else int(o.get("fail_streak", 0)) + 1,
             "new_history": list(o.get("new_history") or [])}
        if error is None and changed > 0:
            s["new_history"] = (s["new_history"] + [t])[-HISTORY:]
        sources[name] = s
    failed = [n for n, s in sources.items() if not s["ok"]] + list(extra_failed)
    outcome = "ok" if not failed else "failed" if results and all(not s["ok"] for s in sources.values()) else "partial"
    last_ok = t if outcome != "failed" else (prev or {}).get("last_ok") or None
    return {"time": t, "failed": failed, "outcome": outcome, "last_ok": last_ok, "sources": sources}


def stale_after_days(name: str, src_state: dict, configured=None) -> float | None:
    """Days without new data after which a source is flagged; None = never (rare or unknown cadence)."""
    if configured is not None:
        return float(configured) or None  # 0 disables
    if name.startswith(EXEMPT_PREFIXES):
        return None
    times = sorted(t for t in map(_parse, src_state.get("new_history") or []) if t)
    if len(times) < MIN_EVENTS:
        return None
    gaps = [(b - a).total_seconds() / 86400 for a, b in zip(times, times[1:])]
    return round(max(MIN_STALE_DAYS, 6 * statistics.median(gaps), 2 * max(gaps)), 1)


def build(fetched: dict | None, source_cfg: dict | None = None, now: datetime | None = None,
          data_info: dict | None = None) -> dict:
    """The health.json payload. `source_cfg`: the `sources` section of the config (for `stale_days`)."""
    now = now or datetime.now(timezone.utc)
    source_cfg = source_cfg or {}
    out = {"generated": _iso(now), "fetch": None, "sources": {}, "problems": [], "data": data_info or {},
           "thresholds": {"fetch_max_age_h": FETCH_MAX_AGE_H, "fail_streak_warn": FAIL_STREAK_WARN}}
    problems = out["problems"]
    if not fetched or not fetched.get("time"):
        problems.append({"kind": "nofetch", "text": "no record of a data fetch"})
        out.update(status="warn", counts={})
        return out
    last_ok = fetched.get("last_ok", fetched.get("time"))  # old files: every run counted
    out["fetch"] = {"time": fetched["time"], "last_ok": last_ok, "outcome": fetched.get("outcome", "ok" if not fetched.get("failed") else "partial"),
                    "failed": fetched.get("failed", [])}
    age = (now - _parse(last_ok)).total_seconds() / 3600 if _parse(last_ok) else None
    if age is None or age > FETCH_MAX_AGE_H:
        problems.append({"kind": "fetch_old", "text": f"last successful fetch run {'unknown' if age is None else f'{age / 24:.1f} days ago'}"})
    n_fail = n_stale = 0
    for name, s in (fetched.get("sources") or {}).items():
        cfg = source_cfg.get(name) or {}
        after = stale_after_days(name, s, cfg.get("stale_days") if isinstance(cfg, dict) else None)
        last_new = _parse(s.get("last_new"))
        item = {"ok": s.get("ok", True), "last_ok": s.get("last_ok"), "last_new": s.get("last_new"),
                "fail_streak": s.get("fail_streak", 0), "error": s.get("error"), "stale_after_days": after}
        if item["fail_streak"] >= FAIL_STREAK_WARN:
            n_fail += 1
            problems.append({"kind": "failing", "source": name,
                             "text": f"{name}: failed in the last {item['fail_streak']} runs ({s.get('error') or 'error'})"})
        elif after and last_new and (now - last_new).total_seconds() / 86400 > after:
            n_stale += 1
            problems.append({"kind": "stale", "source": name,
                             "text": f"{name}: no new data for {(now - last_new).days} days (usually every {after / 6:.1f} days or less)"})
        out["sources"][name] = item
    out["counts"] = {"sources": len(out["sources"]), "failing": n_fail, "stale": n_stale}
    out["status"] = "warn" if problems else "ok"
    return out


def write(payload: dict, out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "health.json"
    path.write_text(json.dumps(payload, indent=1))
    return path


def summary(path: Path) -> tuple[str, str]:
    """(status, one-line problem text) of a written health.json for the workflow: "ok", "warn" (a problem
    or a source that failed in the last run) or "missing" (no readable file: the build did not finish)."""
    try:
        h = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return "missing", "health.json was not written (the build did not finish)"
    texts = [p["text"] for p in h.get("problems", [])]
    failed = (h.get("fetch") or {}).get("failed") or []
    if failed:
        texts.append("not fetched in the last run: " + ", ".join(failed))
    line = " ".join("; ".join(texts).split())  # one line: it travels through $GITHUB_OUTPUT
    return ("warn" if texts else "ok"), line[:500]
