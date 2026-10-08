"""Command line: `python -m ivsmon {fetch,build,demo}`."""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

from . import config as config_mod
from . import eop
from .config import ROOT


def cmd_fetch(cfg, args) -> int:
    from .fetch import mirror

    failed = 0
    for name, src in cfg.sources.items():
        try:
            changed = mirror(name, src["url"], src["pattern"], args.data)
            logging.info("%s: %d new/changed files", name, len(changed))
        except Exception as exc:  # keep going: one unreachable source must not stop the rest
            logging.error("%s: %s", name, exc)
            failed += 1
    return 1 if failed == len(cfg.sources) else 0


def cmd_build(cfg, args) -> int:
    # The eoxy reader is written against real files once they are reachable (see DESIGN.md).
    logging.error("build: the eoxy parser is not implemented yet; use `demo` for now")
    return 2


def cmd_demo(cfg, args) -> int:
    from .demo import generate

    records, c04 = generate(cfg)
    path = eop.write(eop.residuals(records, cfg, c04), args.out, demo=True)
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
