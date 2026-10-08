"""Intensive sessions: AC UT1-UTC vs C04, vs USNO finals2000A and vs the median of the other
ACs of the same session (there is no IVS combination of Intensives)."""

from __future__ import annotations

import logging
from pathlib import Path

import numpy as np

from . import eop
from .config import Config
from .parsers import eopi
from .parsers.c04 import C04

log = logging.getLogger(__name__)
MIN_OTHERS = 2  # the median reference needs at least two other ACs


def newest_files(folder: Path) -> list[Path]:
    """Newest local version per AC prefix (old versions stay on disk after an update)."""
    newest: dict[str, Path] = {}
    for f in sorted(folder.glob("*.eopi*")):
        key = eopi.ac_from_filename(f.name)
        if key not in newest or f.name > newest[key].name:
            newest[key] = f
    return sorted(newest.values())


def load_master(cfg: Config, folder: Path) -> None:
    """Session code -> programme from the IVS master schedule pages (cfg.intensive_codes)."""
    from .parsers import ivscc
    for f in sorted(folder.glob("*.html")):
        for code, master in ivscc.session_types(f).items():
            cfg.intensive_codes[code] = cfg.intensive_names.get(master, master)
    log.info("intensives: %d sessions in the master schedule", len(cfg.intensive_codes))


def load(cfg: Config, folder: Path, min_mjd: float) -> list[eop.EopRecord]:
    records = []
    for f in newest_files(folder):
        ac = cfg.ac_key(eopi.ac_from_filename(f.name))
        if ac is None:
            log.info("intensives: skipping %s (AC not in config)", f.name)
            continue
        recs = [r for r in eopi.read(f, ac, min_mjd) if cfg.intensive_type(r.session)]
        log.info("intensives: %s %d sessions", f.name, len(recs))
        records += recs
    return records


def residuals(records: list[eop.EopRecord], cfg: Config, c04: C04 | None, refs: dict[str, C04]) -> list[eop.Residual]:
    out = eop.residuals(records, cfg, c04, refs, type_of=cfg.intensive_type)
    out = [r for r in out if r.param == "ut1" and r.ref != "IVS"]
    by_session: dict[str, list[eop.EopRecord]] = {}
    for r in records:
        by_session.setdefault(r.session, []).append(r)
    for recs in by_session.values():
        for r in recs:
            others = [o.values["ut1"] for o in recs if o.ac != r.ac]
            if len(others) < MIN_OTHERS:
                continue
            f = r.sigmas["ut1"]
            out.append(eop.Residual(r.ac, "MED", "ut1", r.session, r.mjd,
                                    (r.values["ut1"] - float(np.median(others))) * eop.TO_DISPLAY,
                                    f * eop.TO_DISPLAY, f * eop.TO_DISPLAY))
    return out


def payload(rows: list[eop.Residual], cfg: Config) -> dict:
    order = cfg.intensive_order()
    order += sorted({cfg.intensive_type(r.session) for r in rows} - set(order) - {None})
    data = eop.payload(rows, cfg, type_of=cfg.intensive_type, types=order)
    data["params"] = {"ut1": cfg.eop_params["ut1"]}
    data["combined_ac"] = None
    return data
