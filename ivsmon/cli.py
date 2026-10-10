"""Command line: `python -m ivsmon {fetch,build,demo}`."""

from __future__ import annotations

import argparse
import logging
import sys
from datetime import date
from pathlib import Path

from . import config as config_mod
from . import eop
from .config import ROOT


def cmd_fetch(cfg, args) -> int:
    from .fetch import mirror

    failed = []
    for name, src in cfg.sources.items():
        try:
            changed = mirror(name, src, args.data)
            logging.info("%s: %d new/changed files", name, len(changed))
        except Exception as exc:  # keep going: one unreachable source must not stop the rest
            logging.error("%s: %s", name, exc)
            failed.append(name)
    try:  # analysis reports of the 24h sessions (needs the ivscc_24h master pages above)
        from . import reports
        reports.fetch(cfg, args.data, float(cfg.reports.get("budget_minutes", 20)), float(cfg.reports.get("delay", 0.5)))
    except Exception as exc:
        logging.error("aux reports: %s", exc)
        failed.append("aux_reports")
    try:  # Intensive latency: OPAR listings of the AC Intensive SINEX files and the databases
        from . import latency
        latency.fetch(cfg, args.data, float(cfg.reports.get("delay", 0.5)))
    except Exception as exc:
        logging.error("latency listings: %s", exc)
        failed.append("opar_latency")
    if not args.skip_trf:
        try:
            _fetch_trf(cfg, args)
        except Exception as exc:
            logging.error("trf: %s", exc)
            failed.append("sinex")
    # When the mirror was last refreshed (shown on the site, so a missed update is visible).
    import json
    from datetime import datetime, timezone
    args.data.mkdir(parents=True, exist_ok=True)
    (args.data / "fetched.json").write_text(json.dumps(
        {"time": datetime.now(timezone.utc).isoformat(timespec="seconds"), "failed": failed}))
    return 1 if len(failed) >= len(cfg.sources) else 0


def _protocol_files(cfg, folder: Path) -> dict[str, dict[str, str]]:
    """session -> {ac: SINEX file name the Combination Centre used}."""
    from .parsers import ccivs

    out = {}
    for path in folder.glob("mail_*.txt") if folder.exists() else []:
        try:
            p = ccivs.parse_protocol(path.read_text(encoding="latin-1"))
        except (ValueError, IndexError):
            continue
        out[p.session] = {cfg.ac_key(code): c.snx for code, c in p.acs.items() if cfg.ac_key(code)}
    return out


def _fetch_trf(cfg, args) -> None:
    from . import trf

    start = cfg.start_date if args.trf_since is None else date.fromisoformat(args.trf_since)
    from .parsers import ivscc
    dbmap = {}  # (yyyymmdd, db code) -> session, for SINEX files named after the database
    for page in sorted((args.data / "ivscc_24h").glob("*.html")):
        for r in ivscc.sessions(page):
            if r.get("db"):
                key = (r["start"].strftime("%Y%m%d"), r["db"])
                dbmap[key] = None if key in dbmap and dbmap[key] != r["code"] else r["code"]  # ambiguous: skip
    dbmap = {k: v for k, v in dbmap.items() if v}
    candidates = trf.discover(cfg, _protocol_files(cfg, args.data / "ccivs_protocols"),
                              lambda s: cfg.session_type(s) is not None, start, dbmap=dbmap)
    budget = 60 * float(cfg.trf.get("budget_minutes", 70)) if args.trf_budget is None else args.trf_budget
    n = trf.extract(candidates, args.data / "sinex_extracts", budget)
    logging.info("trf: %d SINEX files extracted", n)


def _targets(cfg, source: str) -> list[tuple[str, str]]:
    from .fetch import targets
    src = cfg.sources.get(source, {})
    return targets({k: v for k, v in src.items() if k != "index"})


def _c04_files(cfg, data: Path) -> list[Path]:
    """C04 files in order of preference: the configured source(s), then the former hpiers file."""
    from .fetch import targets
    names = [name for _, name in targets(cfg.sources.get("c04", {}))] + ["eopc04.1962-now"]
    return [p for p in dict.fromkeys(data / "c04" / n for n in names) if p.exists()]


def cmd_build(cfg, args) -> int:
    from . import ops, vgos
    from .parsers import c04 as c04_mod
    from .parsers import eoxy

    # newest series per AC: a renamed series (asi25r1X -> asi26r1X) leaves the old file in the
    # mirror, and both cover the whole period
    newest: dict[str, Path] = {}
    for f in sorted((args.data / "ccivs_rapid").glob("*.eoxy")):
        key = cfg.ac_key(eoxy.ac_from_filename(f.name)) or eoxy.ac_from_filename(f.name)
        if key not in newest or f.name > newest[key].name:
            newest[key] = f
    files = sorted(newest.values())
    if not files:
        logging.error("build: no eoxy files in %s; run `fetch` first", args.data / "ccivs_rapid")
        return 2
    start = (cfg.start_date - date(1858, 11, 17)).days
    records, history = [], []  # history: all sessions of the series (since 2002) for the evolution card
    for f in files:
        ac = cfg.ac_key(eoxy.ac_from_filename(f.name))
        if ac is None:
            logging.warning("build: skipping %s (AC %r not in config)", f.name, ac)
            continue
        recs = eoxy.read(f, ac)
        history += recs
        records += [r for r in recs if r.mjd >= start]
    c04 = None
    for c04_path in _c04_files(cfg, args.data):
        try:
            c04 = c04_mod.read(c04_path)
            logging.info("build: C04 from %s", c04_path.name)
            break
        except (OSError, ValueError) as e:
            logging.warning("build: %s: %s", c04_path, e)
    if c04 is None:
        logging.warning("build: no C04 file, C04 comparison skipped")

    from .parsers import finals as finals_mod
    refs = {}
    for _, fname in _targets(cfg, "finals"):
        path = args.data / "finals" / fname
        if path.exists():
            try:
                refs["FINALS"] = finals_mod.read(path)
                break
            except (OSError, ValueError, IndexError) as e:
                logging.warning("build: %s: %s", path, e)
    if not refs:
        logging.warning("build: no USNO finals2000A file, USNO finals2000A comparison skipped")

    vgos_rows = vgos.residuals(args.data / "ccivs_vgos", cfg, c04, refs)
    rows = eop.residuals(records, cfg, c04, refs) + vgos_rows
    data = eop.payload(rows, cfg)
    fetched = args.data / "fetched.json"
    if fetched.exists():
        import json
        data["fetched"] = json.loads(fetched.read_text())
    path = eop.write_json(data, args.out, "eop.json")
    logging.info("wrote %s (%d records from %d files, %d residuals)", path, len(records), len(files), len(rows))

    from . import intensives
    master = intensives.load_master(cfg, args.data / "ivscc_intensives")
    irecs = intensives.load(cfg, args.data / "eopi", start)
    irows = intensives.residuals(irecs, cfg, c04, refs)
    ipay = intensives.payload(irows, cfg, intensives.master_payload(cfg, master, start))
    from . import latency
    im = ipay.get("master") or {"code": [], "mjd": [], "hours": []}
    ipay["latency"] = latency.payload(cfg, args.data, {c: m + (h or 0) / 24 for c, m, h in zip(im["code"], im["mjd"], im["hours"])})
    path = eop.write_json(ipay, args.out, "eopi.json")
    logging.info("wrote %s (%d intensive solutions, %d residuals)", path, len(irecs), len(irows))

    ops_data = ops.build(cfg, args.data / "ccivs_protocols",
                         args.data / "ccivs_timeliness" / "timeliness.html", records)
    from . import reports
    ops_data.update(reports.payload(cfg, args.data))
    path = eop.write_json(ops_data, args.out, "ops.json")
    logging.info("wrote %s (%d sessions)", path, len(ops_data["sessions"]["code"]))

    from . import trf
    from .parsers.itrf import ITRF

    extracts = trf.load_extracts(args.data / "sinex_extracts")
    ssc = args.data / "itrf" / "ITRF2020-u2024_VLBI.SSC.txt"
    trf_data = None
    if extracts and ssc.exists():
        ref = ITRF(ssc, args.data / "itrf" / "ITRF2020-u2024-psd-vlbi.snx")
        data = trf_data = trf.analyse(cfg, extracts, ref, int(cfg.trf.get("min_sessions", 5)))
        path = eop.write_json(data, args.out, "trf.json")
        logging.info("wrote %s (%d station and %d baseline series from %d solutions)", path,
                     len(data["pos"]), len(data["bl"]), len(extracts))
    else:
        logging.warning("build: no SINEX extracts or ITRF file yet, stations/baselines skipped")

    # Long-term evolution (dashboard): EOP over the whole series, VO and SINEX where available.
    from . import evolution
    hist_rows = [r for r in eop.residuals(history, cfg, c04) if r.ref in ("C04", "IVS")]
    hist_rows += [r for r in vgos_rows if r.ref in ("C04", "IVS")]
    evo = evolution.build(cfg, hist_rows, trf_data)
    path = eop.write_json(evo, args.out, "evolution.json")
    logging.info("wrote %s (%d windows from %s)", path, len(evo.get("ends", [])), evo.get("ends", ["–"])[0])
    return 0


def cmd_demo(cfg, args) -> int:
    from .demo import generate

    records, c04 = generate(cfg)
    path = eop.write_json(eop.payload(eop.residuals(records, cfg, c04), cfg), args.out, "eop.json", demo=True)
    logging.info("wrote %s (%d records, synthetic)", path, len(records))
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="ivsmon")
    parser.add_argument("--config", type=Path, default=config_mod.DEFAULT_CONFIG)
    parser.add_argument("--data", type=Path, default=ROOT / "data" / "raw")
    parser.add_argument("--out", type=Path, default=ROOT / "site" / "data")
    parser.add_argument("--skip-trf", action="store_true", help="fetch: skip the SINEX files")
    parser.add_argument("--trf-since", help="fetch: only SINEX files from this date (YYYY-MM-DD)")
    parser.add_argument("--trf-budget", type=float, help="fetch: SINEX time budget in seconds")
    parser.add_argument("command", choices=["fetch", "build", "demo"])
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    cfg = config_mod.load(args.config)
    return {"fetch": cmd_fetch, "build": cmd_build, "demo": cmd_demo}[args.command](cfg, args)


if __name__ == "__main__":
    sys.exit(main())
