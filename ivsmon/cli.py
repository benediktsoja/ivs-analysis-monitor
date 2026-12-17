"""Command line: `python -m ivsmon {fetch,build,demo,health-summary}`."""

from __future__ import annotations

import argparse
import json
import logging
import re
import sys
from datetime import date
from pathlib import Path

from . import config as config_mod
from . import eop
from .config import ROOT


def cmd_fetch(cfg, args) -> int:
    from .fetch import mirror

    failed, results = [], {}
    for name, src in cfg.sources.items():
        try:
            changed = mirror(name, src, args.data)
            logging.info("%s: %d new/changed files", name, len(changed))
            results[name] = (len(changed), None)
        except Exception as exc:  # keep going: one unreachable source must not stop the rest
            logging.error("%s: %s", name, exc)
            failed.append(name)
            results[name] = (0, str(exc)[:200])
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
    args.data.mkdir(parents=True, exist_ok=True)
    from . import health
    path = args.data / "fetched.json"
    try:
        prev = json.loads(path.read_text())
    except (OSError, ValueError):
        prev = None
    extra = [f for f in failed if f not in cfg.sources]
    path.write_text(json.dumps(health.record(prev, results, extra), indent=1))
    sources_failed = [f for f in failed if f in cfg.sources]
    return 1 if cfg.sources and len(sources_failed) >= len(cfg.sources) else 0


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
    n = trf.extract(candidates, args.data / "sinex_extracts", budget, src_skip={cfg.combined_ac})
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
    from .fetch import version_key
    from .parsers import eoxy

    # newest series per AC: a renamed series (asi25r1X -> asi26r1X) leaves the old file in the
    # mirror, and both cover the whole period
    newest: dict[str, Path] = {}
    for f in sorted((args.data / "ccivs_rapid").glob("*.eoxy")):
        key = cfg.ac_key(eoxy.ac_from_filename(f.name)) or eoxy.ac_from_filename(f.name)
        if key not in newest or version_key(f.name) > version_key(newest[key].name):  # asi25r1X < asi2026a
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
    refs, finals_pred = {}, None
    for _, fname in _targets(cfg, "finals"):
        path = args.data / "finals" / fname
        if path.exists():
            try:
                refs["FINALS"] = finals_mod.read(path)
                try:  # with predictions: only for the AC-against-AC comparison of the newest Intensives
                    finals_pred = finals_mod.read(path, predictions=True)
                except (OSError, ValueError, IndexError):
                    finals_pred = None
                break
            except (OSError, ValueError, IndexError) as e:
                logging.warning("build: %s: %s", path, e)
    if not refs:
        logging.warning("build: no USNO finals2000A file, USNO finals2000A comparison skipped")

    vgos_rows = vgos.residuals(args.data / "ccivs_vgos", cfg, c04, refs)
    rows = eop.residuals(records, cfg, c04, refs) + vgos_rows
    # ACo check combination of the AC series (pseudo-AC next to the IVS combination); not in the
    # long-term evolution, the operations tables or the SINEX analysis
    from . import combine
    check = combine.combine(rows, cfg)
    rows += check
    logging.info("build: ACo combination: %d residuals", len(check))
    data = eop.payload(rows, cfg)
    fetched = args.data / "fetched.json"
    if fetched.exists():
        f = json.loads(fetched.read_text())
        data["fetched"] = {"time": f.get("time"), "failed": f.get("failed", [])}
    path = eop.write_json(data, args.out, "eop.json")
    logging.info("wrote %s (%d records from %d files, %d residuals)", path, len(records), len(files), len(rows))

    from . import intensives
    master = intensives.load_master(cfg, args.data / "ivscc_intensives")
    irecs = intensives.load(cfg, args.data / "eopi", start)
    irecs += combine.combine_intensives(irecs, cfg, c04, refs, finals_pred)  # ACo
    irows = intensives.residuals(irecs, cfg, c04, refs, pred=finals_pred)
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

    from . import evolution, trf

    extracts = trf.load_extracts(args.data / "sinex_extracts")
    solutions = _build_itrf(cfg, extracts, args.data, args.out)
    try:  # radio source positions (Sources tab); sources are not ITRF dependent
        from . import sources
        folder = args.data / "sinex_extracts"
        sources.build(cfg, folder, args.out, sources.station_acs(folder), args.data / "icrf3")
    except Exception as exc:
        logging.error("build: sources: %s", exc)

    # Long-term evolution (dashboard): EOP over the whole series, VO and SINEX where available.
    hist_rows = [r for r in eop.residuals(history, cfg, c04, refs) if r.ref in ("C04", "FINALS", "IVS")]
    hist_rows += [r for r in vgos_rows if r.ref in ("C04", "FINALS", "IVS")]
    for sol in solutions or [{"evolution": "evolution.json", "data": None}]:
        evo = evolution.build(cfg, hist_rows, sol["data"])
        path = eop.write_json(evo, args.out, sol["evolution"])
        logging.info("wrote %s (%d windows from %s)", path, len(evo.get("ends", [])), evo.get("ends", ["–"])[0])
    _write_itrf_manifest(solutions, args.out)

    from . import health  # health of the pipeline (freshness banner of the site)
    try:
        fetched_state = json.loads(fetched.read_text()) if fetched.exists() else None
    except (OSError, ValueError):
        fetched_state = None
    info = {"eop_records": len(records), "eop_residuals": len(rows), "eopi_solutions": len(irecs), "eoxy_files": len(files),
            "eop_latest_mjd": max((float(r.mjd) for r in records), default=None)}
    info["eopi_latest_mjd"] = max((float(r.mjd) for r in irecs if getattr(r, "mjd", None) is not None), default=None)
    path = health.write(health.build(fetched_state, cfg.sources, data_info=info), args.out)
    logging.info("wrote %s", path)
    return 0


_ID_OK = re.compile(r"^[A-Za-z0-9_.-]+$")


def _build_itrf(cfg, extracts, data_dir: Path, out_dir: Path) -> list[dict]:
    """One analysis per ITRF solution (every config source named itrf*): trf-<id>.json. A solution whose files
    are missing, unreadable or match no station is reported and skipped - it must not stop the others or
    become the site's default. Returns the solutions built, in config order (the last one is the default)."""
    from . import trf
    from .parsers.itrf import ITRF

    out_dir.mkdir(parents=True, exist_ok=True)
    for pattern in ("trf*.json", "evolution*.json"):  # files of solutions that are no longer built
        for old in out_dir.glob(pattern):
            old.unlink()
    solutions, seen, refs = [], set(), []
    for name, src in cfg.sources.items():
        if not name.startswith("itrf"):
            continue
        sid, label = str(src.get("id", name)), str(src.get("label", name))
        if not _ID_OK.match(sid) or sid in seen:
            logging.error("build: %s: ITRF id %r is not usable (characters, or used twice)", name, sid)
            continue
        ssc, psd = _itrf_files(data_dir / name)
        if not (extracts and ssc and psd):
            logging.warning("build: %s: no SINEX extracts or ITRF files yet, skipped", label)
            continue
        try:
            ref = ITRF(ssc, psd)
            if not ref.segments:
                raise ValueError(f"no VLBI positions read from {ssc.name} (file format changed?)")
            if ref.psd_skipped:
                logging.warning("build: %s: %d lines of %s not understood (post-seismic terms may be missing)",
                                label, ref.psd_skipped, psd.name)
        except Exception as exc:
            logging.error("build: %s: %s", label, exc)
            continue
        seen.add(sid)
        refs.append((sid, label, ref))
    # ACo once, on the default (last) ITRF: the same combined solution on every ITRF page, as the IVS combination
    check = None
    if refs:
        from . import combine
        try:
            check = combine.combine_extracts(cfg, [d for d in extracts if d["ac"] != cfg.check_ac], refs[-1][2])
        except Exception as exc:
            logging.error("build: ACo station-level combination: %s", exc)
            check = []
    for sid, label, ref in refs:
        try:
            data = trf.analyse(cfg, extracts, ref, int(cfg.trf.get("min_sessions", 5)), label, check=check)
            if not data["pos"]:
                raise ValueError("no station of the sessions matches this ITRF release (wrong files?)")
        except Exception as exc:
            logging.error("build: %s: %s", label, exc)
            continue
        fname = f"trf-{sid}.json"
        path = eop.write_json(data, out_dir, fname)
        logging.info("wrote %s (%s: %d station and %d baseline series from %d solutions)", path, label,
                     len(data["pos"]), len(data["bl"]), len(extracts))
        solutions.append({"id": sid, "label": label, "trf": fname, "evolution": f"evolution-{sid}.json", "data": data})
    return solutions


def _write_itrf_manifest(solutions: list[dict], out_dir: Path) -> None:
    """data/itrf.json: the solutions the site's ITRF dropdown offers; the last one built is the default."""
    eop.write_json({"default": solutions[-1]["id"] if solutions else None,
                    "solutions": [{k: v for k, v in x.items() if k != "data"} for x in solutions]}, out_dir, "itrf.json")


def _itrf_files(folder: Path):
    """(SSC file, PSD SINEX) of an ITRF solution folder, found by name; with several releases in the folder
    the one that sorts last (the newest by name)."""
    files = sorted(folder.glob("*")) if folder.is_dir() else []
    ssc = [f for f in files if "vlbi" in f.name.lower() and "ssc" in f.name.lower() and f.suffix.lower() == ".txt"]
    psd = [f for f in files if "psd" in f.name.lower() and "vlbi" in f.name.lower() and f.suffix.lower() == ".snx"]
    return (ssc[-1] if ssc else None), (psd[-1] if psd else None)


def cmd_demo(cfg, args) -> int:
    from .demo import generate

    records, c04 = generate(cfg)
    from . import combine
    rows = eop.residuals(records, cfg, c04)
    rows += combine.combine(rows, cfg)
    path = eop.write_json(eop.payload(rows, cfg), args.out, "eop.json", demo=True)
    logging.info("wrote %s (%d records, synthetic)", path, len(records))
    return 0


def cmd_health_summary(cfg, args) -> int:
    """Print the health of the last run for the workflow (written to $GITHUB_OUTPUT when set)."""
    from . import health
    status, problems = health.summary(args.out / "health.json")
    print(f"status={status}\nproblems={problems}")
    import os
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as fh:
            fh.write(f"status={status}\nproblems={problems}\n")
    return 0


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(prog="ivsmon")
    parser.add_argument("--config", type=Path, default=config_mod.DEFAULT_CONFIG)
    parser.add_argument("--data", type=Path, default=ROOT / "data" / "raw")
    parser.add_argument("--out", type=Path, default=ROOT / "site" / "data")
    parser.add_argument("--skip-trf", action="store_true", help="fetch: skip the SINEX files")
    parser.add_argument("--trf-since", help="fetch: only SINEX files from this date (YYYY-MM-DD)")
    parser.add_argument("--trf-budget", type=float, help="fetch: SINEX time budget in seconds")
    parser.add_argument("command", choices=["fetch", "build", "demo", "health-summary"])
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    cfg = config_mod.load(args.config)
    return {"fetch": cmd_fetch, "build": cmd_build, "demo": cmd_demo, "health-summary": cmd_health_summary}[args.command](cfg, args)


if __name__ == "__main__":
    sys.exit(main())
