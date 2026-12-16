"""Intensive sessions: AC UT1-UTC vs C04, vs USNO finals2000A and vs the median of the other
ACs of the same session (there is no IVS combination of Intensives)."""

from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path

import numpy as np

from . import eop
from .config import Config
from .fetch import version_key
from .parsers import eopi
from .parsers.c04 import C04

log = logging.getLogger(__name__)
MIN_OTHERS = 2  # the median reference needs at least two other ACs


def newest_files(folder: Path) -> list[Path]:
    """Newest local version per AC prefix (old versions stay on disk after an update)."""
    newest: dict[str, Path] = {}
    for f in sorted(folder.glob("*.eopi*")):
        key = eopi.ac_from_filename(f.name)
        if key not in newest or version_key(f.name) > version_key(newest[key].name):
            newest[key] = f
    return sorted(newest.values())


def load_master(cfg: Config, folder: Path) -> list[dict]:
    """Master schedule rows; also sets session code -> programme (cfg.intensive_codes)."""
    from .parsers import ivscc
    rows = {}
    for f in sorted(folder.glob("*.html")):
        for r in ivscc.sessions(f):
            rows[r["code"]] = r
            cfg.intensive_codes[r["code"]] = cfg.intensive_names.get(r["type"], r["type"])
    log.info("intensives: %d sessions in the master schedule", len(rows))
    return sorted(rows.values(), key=lambda r: (r["start"], r["code"]))


def master_payload(cfg: Config, rows: list[dict], start_mjd: float) -> dict:
    """Columnar master schedule for the site (sessions from start_mjd on)."""
    out = {k: [] for k in ("code", "type", "mjd", "hours", "stations", "removed", "correlator", "analysis", "state", "status")}
    epoch = datetime(1858, 11, 17)
    for r in rows:
        mjd = (r["start"] - epoch).total_seconds() / 86400
        if mjd < start_mjd:
            continue
        st = r["state"]
        # furthest processing step reached: 0 scheduled/upcoming, 1 observed, 2 correlated, 3 analyzed
        step = 3 if "analyzed" in st else 2 if "correlated" in st else 1 if "observed" in st else 0
        for k, v in (("code", r["code"]), ("type", cfg.intensive_names.get(r["type"], r["type"])),
                     ("mjd", round(mjd, 4)), ("hours", r["hours"]), ("stations", " ".join(r["stations"])),
                     ("removed", " ".join(r["removed"])), ("correlator", r["correlator"]),
                     ("analysis", r["analysis"]), ("state", step), ("status", r["status"])):
            out[k].append(v)
    return out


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


def residuals(records: list[eop.EopRecord], cfg: Config, c04: C04 | None, refs: dict[str, C04],
              pred: C04 | None = None) -> list[eop.Residual]:
    """AC − C04 / finals (absolute), and the relative comparisons of the ACs within a session:
    "MED" (AC minus the median of the other ACs) and, for sessions that neither C04 nor the rapid
    finals series cover yet, "REL" (AC minus the median of all ACs, what the AC spread is
    computed from). `pred` (finals with predictions) serves those newest sessions as the
    reference that removes the epoch differences between the ACs: its error is common to all ACs
    of a session and cancels, so the relative comparisons exist for the newest sessions as well
    (the absolute ones do not)."""
    out = eop.residuals(records, cfg, c04, refs, type_of=cfg.intensive_type)
    out = [r for r in out if r.param == "ut1" and r.ref != "IVS"]
    # UT1-UTC changes by ~1 ms/day, so the ACs (whose epochs differ by minutes, and by days for a
    # mislabelled solution) are compared as AC − reference at their own epochs: C04, else finals2000A.
    # One reference per session (C04 if it covers every AC epoch of the session, else the one
    # covering the most): mixing C04 and finals2000A in one session would add their difference
    # (~20 µs) to the AC differences.
    series = [x for x in (c04, refs.get("FINALS"), pred) if x is not None]
    pred_k = len(series) - 1 if pred is not None else None
    ut1 = np.array([r.values["ut1"] for r in records])
    epochs = np.array([r.mjd for r in records])
    per_ref = [ut1 - ref.interpolate(epochs, "ut1") for ref in series] or [ut1.copy()]  # no reference: raw
    pos = {id(r): k for k, r in enumerate(records)}
    by_session: dict[str, list[eop.EopRecord]] = {}
    for r in records:
        by_session.setdefault(r.session, []).append(r)
    delta = {}
    for recs in by_session.values():
        idx = [pos[id(r)] for r in recs]
        cover = [int(np.isfinite(d[idx]).sum()) for d in per_ref]
        which = int(np.argmax(cover))  # first maximum: C04 when it covers as many
        best = per_ref[which]
        for r, k in zip(recs, idx):
            delta[id(r)] = float(best[k])
        if pred_k is not None and which == pred_k:  # only the prediction-including series covers it
            fin = [delta[id(r)] for r in recs if r.ac != cfg.check_ac and np.isfinite(delta[id(r)])]
            if len(fin) >= 2:
                c = float(np.median(fin))
                for r in recs:
                    if np.isfinite(delta[id(r)]):
                        f = r.sigmas["ut1"]
                        out.append(eop.Residual(r.ac, "REL", "ut1", r.session, r.mjd,
                                                (delta[id(r)] - c) * eop.TO_DISPLAY, f * eop.TO_DISPLAY, f * eop.TO_DISPLAY))
    for recs in by_session.values():
        for r in recs:
            if not np.isfinite(delta[id(r)]):
                continue
            others = [delta[id(o)] for o in recs if o.ac != r.ac and o.ac != cfg.check_ac and np.isfinite(delta[id(o)])]
            if len(others) < MIN_OTHERS:
                continue
            f = r.sigmas["ut1"]
            out.append(eop.Residual(r.ac, "MED", "ut1", r.session, r.mjd,
                                    (delta[id(r)] - float(np.median(others))) * eop.TO_DISPLAY,
                                    f * eop.TO_DISPLAY, f * eop.TO_DISPLAY))
    # AC − ACo (reference "ACo"): the ACo record of the session, in the same reference as the ACs
    for recs in by_session.values():
        aco = next((o for o in recs if o.ac == cfg.check_ac and np.isfinite(delta[id(o)])), None)
        if aco is None:
            continue
        for r in recs:
            if r is aco or not np.isfinite(delta[id(r)]):
                continue
            f = r.sigmas["ut1"]
            out.append(eop.Residual(r.ac, "ACo", "ut1", r.session, r.mjd, (delta[id(r)] - delta[id(aco)]) * eop.TO_DISPLAY,
                                    float(np.hypot(f, aco.sigmas["ut1"])) * eop.TO_DISPLAY, f * eop.TO_DISPLAY))
    return out


def payload(rows: list[eop.Residual], cfg: Config, master: dict | None = None) -> dict:
    order = cfg.intensive_order()
    order += sorted({cfg.intensive_type(r.session) for r in rows} - set(order) - {None})
    data = eop.payload(rows, cfg, type_of=cfg.intensive_type, types=order)
    data["params"] = {"ut1": cfg.eop_params["ut1"]}
    data["combined_ac"] = None
    data["master"] = master
    return data
