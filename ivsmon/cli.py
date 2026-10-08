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

    failed = 0
    for name, src in cfg.sources.items():
        try:
            changed = mirror(name, src, args.data)
            logging.info("%s: %d new/changed files", name, len(changed))
        except Exception as exc:  # keep going: one unreachable source must not stop the rest
            logging.error("%s: %s", name, exc)
            failed += 1
    return 1 if failed == len(cfg.sources) else 0


def cmd_build(cfg, args) -> int:
    from . import ops, vgos
    from .parsers import c04 as c04_mod
    from .parsers import eoxy

    files = sorted((args.data / "ccivs_rapid").glob("*.eoxy"))
    if not files:
        logging.error("build: no eoxy files in %s; run `fetch` first", args.data / "ccivs_rapid")
        return 2
    start = (cfg.start_date - date(1858, 11, 17)).days
    records = []
    for f in files:
        ac = eoxy.ac_from_filename(f.name)
        if ac not in cfg.analysis_centres:
            logging.warning("build: skipping %s (AC %r not in config)", f.name, ac)
            continue
        records += [r for r in eoxy.read(f, ac) if r.mjd >= start]
    c04_path = args.data / "c04" / "eopc04.1962-now"
    c04 = c04_mod.read(c04_path) if c04_path.exists() else None
    if c04 is None:
        logging.warning("build: no C04 file, C04 comparison skipped")

    rows = eop.residuals(records, cfg, c04) + vgos.residuals(args.data / "ccivs_vgos", cfg, c04)
    path = eop.write_json(eop.payload(rows, cfg), args.out, "eop.json")
    logging.info("wrote %s (%d records from %d files, %d residuals)", path, len(records), len(files), len(rows))

    ops_data = ops.build(cfg, args.data / "ccivs_protocols",
                         args.data / "ccivs_timeliness" / "timeliness.html", records)
    path = eop.write_json(ops_data, args.out, "ops.json")
    logging.info("wrote %s (%d sessions)", path, len(ops_data["sessions"]["code"]))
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
    parser.add_argument("command", choices=["fetch", "build", "demo"])
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    cfg = config_mod.load(args.config)
    return {"fetch": cmd_fetch, "build": cmd_build, "demo": cmd_demo}[args.command](cfg, args)


if __name__ == "__main__":
    sys.exit(main())
