"""IVS session analysis reports from the data centre aux directories (OPAR).

For each monitored 24h session in the IVS master schedule, the aux directory is listed and the
analysis reports (official IVS report and the ACs' contributed reports) are mirrored. Each fetch
run works newest-first within a time budget and continues on the next run; a session is final
once its IVS report exists and the session is older than FINAL_DAYS.
"""

from __future__ import annotations

import json
import logging
import re
import time
from datetime import date, datetime, timezone
from pathlib import Path

from .config import Config
from .fetch import HREF, _Client
from .parsers import ivscc, report

log = logging.getLogger(__name__)
AUX = "https://ivsopar.obspm.fr/vlbi/ivsdata/aux/{year}/{code}/"
_REPORT = re.compile(r"^([a-z0-9]+)-([A-Za-z0-9]+)-analysis-report-(\d{8})-(\d{4})\.txt$")
FINAL_DAYS = 120
GIVE_UP_DAYS = 400


def master_sessions(cfg: Config, folder: Path) -> list[dict]:
    """Monitored 24h sessions from the master schedule pages, from the start date on."""
    rows = {}
    for f in sorted(folder.glob("*.html")):
        for r in ivscc.sessions(f):
            if cfg.session_type(r["code"]) and r["start"].date() >= cfg.start_date:
                rows[r["code"]] = r
    return sorted(rows.values(), key=lambda r: r["start"])


def fetch(cfg: Config, data: Path, budget_minutes: float = 20, delay: float = 0.5) -> int:
    """Mirror the analysis reports into data/aux_reports/<code>/; returns the number of new files."""
    sessions = master_sessions(cfg, data / "ivscc_24h")
    dest = data / "aux_reports"
    dest.mkdir(parents=True, exist_ok=True)
    state_path = dest / "state.json"
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    client = _Client(delay)
    t_end = time.monotonic() + 60 * budget_minutes
    today = date.today()
    new = 0
    try:
        for r in reversed(sessions):  # newest first
            if time.monotonic() > t_end:
                log.info("aux reports: time budget used, continuing next run")
                break
            age = (today - r["start"].date()).days
            if age < 3 or "observed" not in r["state"] and "correlated" not in r["state"]:
                continue
            st = state.get(r["code"], {})
            if st.get("final"):
                continue
            if st.get("checked") == today.isoformat():
                continue
            url = AUX.format(year=r["start"].year, code=r["code"])
            try:
                resp = client.get(url)
            except Exception as exc:  # one unreachable directory must not stop the run
                log.warning("aux reports: %s: %s", url, exc)
                continue
            if resp.status_code not in (200, 404):  # 403, 429, 5xx: an answer about the server, not the session
                log.warning("aux reports: %s: HTTP %s", url, resp.status_code)
                continue
            names = [h for h in HREF.findall(resp.text) if _REPORT.match(h)] if resp.status_code == 200 else []
            folder = dest / r["code"]
            for name in names:
                if (folder / name).exists():
                    continue
                try:
                    f = client.get(url + name)
                except Exception as exc:  # nor one unreadable report
                    log.warning("aux reports: %s%s: %s", url, name, exc)
                    continue
                if f.status_code == 200 and f.content.strip():
                    folder.mkdir(exist_ok=True)
                    tmp = folder / (name + ".part")
                    tmp.write_bytes(f.content)
                    tmp.replace(folder / name)  # atomic: a killed run leaves no truncated report
                    new += 1
            has_ivs = any(_REPORT.match(n).group(2).upper() == "IVS" for n in names)
            # final once the IVS report is there and revisions are unlikely; sessions that never
            # got a report stop being checked after GIVE_UP_DAYS
            state[r["code"]] = {"checked": today.isoformat(),
                                "final": (has_ivs and age > FINAL_DAYS) or age > GIVE_UP_DAYS}
    finally:
        state_path.write_text(json.dumps(state, indent=0, sort_keys=True))
    log.info("aux reports: %d new report files", new)
    return new


def load(cfg: Config, data: Path) -> dict:
    """{session: {ac_key or 'ivs': parsed report}} using the newest report per AC."""
    out: dict[str, dict] = {}
    for folder in sorted((data / "aux_reports").glob("*/")):
        newest = {}
        for f in folder.glob("*-analysis-report-*.txt"):
            m = _REPORT.match(f.name)
            if not m:
                continue
            ac = m.group(2).lower()
            key = cfg.combined_ac if ac == "ivs" else (cfg.ac_key(ac) or ac)
            stamp = m.group(3) + m.group(4)
            if key not in newest or stamp > newest[key][0]:
                newest[key] = (stamp, f)
        if newest:
            out[folder.name] = {k: report.read(f) for k, (_, f) in newest.items()}
    return out


def payload(cfg: Config, data: Path) -> dict:
    """Master schedule of the monitored 24h sessions and the analysis-report numbers for ops.json."""
    epoch = datetime(1858, 11, 17)
    rows = master_sessions(cfg, data / "ivscc_24h")
    master = {k: [] for k in ("code", "type", "mjd", "stations", "removed", "state", "status", "correlator", "analysis")}
    for r in rows:
        st = r["state"]
        step = 3 if "analyzed" in st else 2 if "correlated" in st else 1 if "observed" in st else 0
        for k, v in (("code", r["code"]), ("type", cfg.session_type(r["code"])),
                     ("mjd", round((r["start"] - epoch).total_seconds() / 86400, 4)),
                     ("stations", " ".join(r["stations"])), ("removed", " ".join(r["removed"])),
                     ("state", step), ("status", r["status"]), ("correlator", r["correlator"]),
                     ("analysis", r["analysis"])):
            master[k].append(v)
    reps = {}
    for code, by_ac in load(cfg, data).items():
        out = {}
        for ac, rep in by_ac.items():
            e = {k: rep[k] for k in ("scheduled", "correlated", "recoverable", "used", "fit_ps")}
            if ac == cfg.combined_ac:  # station details and problems from the official report only
                e["problems"] = rep["problems"]
                e["stations"] = {n: [s["scheduled"], s["recoverable"], s["used"], s["flag"]] for n, s in rep["stations"].items()}
            out[ac] = e
        reps[code] = out
    names_file = data / "ivscc_stations" / "stations.html"
    names = ivscc.station_names(names_file) if names_file.exists() else {}
    return {"master": master, "reports": reps, "station_names": names}
