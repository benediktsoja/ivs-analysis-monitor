"""Operational metrics per session × AC: contribution, weighting, variance factor, scale,
submission latency. Exported as site/data/ops.json.

Sources, all from ccivs:
- combination protocols (2023 onwards): status, final weighting factor, variance factor,
  number of observations, scale w.r.t. the a priori TRF
- timeliness table: date each AC's SINEX arrived at the data centre (R1/R4)
- individual rapid eoxy series: which AC took part in which R1/R4 session (since 2002),
  used where no protocol exists
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from pathlib import Path

from .config import Config
from .eop import EopRecord
from .parsers import ccivs

log = logging.getLogger(__name__)

MJD0 = date(1858, 11, 17)


def _mjd(d: date) -> int:
    return (d - MJD0).days


# Cell status codes in ops.json
STATUS = {
    0: "no contribution",
    1: "combined",
    2: "arrived after the combination",       # SINEX arrived after the protocol was created
    3: "arrived in time, not combined",
    4: "submitted, not in the combined series",  # no protocol to tell whether late
}


def build(cfg: Config, protocol_dir: Path, timeliness_html: Path | None,
          records: list[EopRecord]) -> dict:
    start = _mjd(cfg.start_date)
    protocols: dict[str, ccivs.Protocol] = {}
    for path in sorted(protocol_dir.glob("mail_*.txt")) if protocol_dir.exists() else []:
        try:
            p = ccivs.parse_protocol(path.read_text(encoding="latin-1"))
        except (ValueError, IndexError):
            log.warning("ops: cannot parse %s", path.name)
            continue
        if cfg.session_type(p.session):
            protocols[p.session] = p

    # Session start dates: protocol date, else the eoxy epoch (mid-session) minus half a day.
    start_mjd: dict[str, int] = {s: _mjd(p.date) for s, p in protocols.items()}
    took_part: set[tuple[str, str]] = set()
    for r in records:
        if not cfg.session_type(r.session):
            continue
        start_mjd.setdefault(r.session, int(r.mjd - 0.5))
        if r.ac != cfg.combined_ac:
            took_part.add((r.session, r.ac))
    codes = sorted((s for s in start_mjd if start_mjd[s] >= start), key=lambda s: (start_mjd[s], s))
    index = {s: i for i, s in enumerate(codes)}

    arrival: dict[tuple[str, str], date] = {}
    rows = []
    if timeliness_html and timeliness_html.exists():
        try:
            rows = ccivs.parse_timeliness(timeliness_html.read_text(encoding="latin-1"))
        except (ValueError, IndexError) as e:  # e.g. a maintenance page served as 200
            log.warning("ops: cannot parse %s: %s", timeliness_html.name, e)
    if rows:
        for col, session, day in rows:
            ac = cfg.ac_key(col)
            if ac and ac != cfg.combined_ac and session in index:
                key = (session, ac)
                arrival[key] = min(day, arrival.get(key, day))

    ac_keys = [a for a in cfg.analysis_centres if a != cfg.combined_ac]
    cols = {k: [] for k in ("i", "a", "st", "w", "vf", "nobs", "sc", "scs", "lat")}
    for s in codes:
        p = protocols.get(s)
        by_ac = {cfg.ac_key(code): c for code, c in p.acs.items()} if p else {}
        for a_idx, ac in enumerate(ac_keys):
            c = by_ac.get(ac)
            if c is not None:
                status = 1 if c.status == "passed" else 0
            elif p is None and (s, ac) in took_part:
                status = 1
            elif p is None and (s, ac) not in took_part and not any((s, x) in took_part for x in ac_keys):
                continue  # no information on this session at all
            else:
                status = 0
            arr = arrival.get((s, ac))
            if status == 0 and arr is not None:
                if p is None or p.created is None:
                    status = 4
                else:
                    status = 2 if arr > p.created.date() else 3
            cols["i"].append(index[s])
            cols["a"].append(a_idx)
            cols["st"].append(status)
            cols["w"].append(c.weight if c else None)
            cols["vf"].append(round(c.variance_factor, 3) if c and c.variance_factor is not None else None)
            cols["nobs"].append(c.n_obs if c else None)
            cols["sc"].append(c.scale_ppb if c else None)
            cols["scs"].append(c.scale_sigma_ppb if c else None)
            cols["lat"].append(_mjd(arr) - start_mjd[s] if arr else None)

    return {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "acs": [{"key": a, "name": cfg.analysis_centres[a], "role": cfg.ac_roles.get(a, "")} for a in ac_keys],
        "session_types": [t for t in cfg.session_types if any(cfg.session_type(c) == t for c in codes)],
        "sessions": {
            "code": codes,
            "type": [cfg.session_type(c) for c in codes],
            "mjd": [start_mjd[c] for c in codes],
            "protocol": [s in protocols for s in codes],
            "combined_after": [(_mjd(protocols[s].created.date()) - start_mjd[s])
                               if s in protocols and protocols[s].created else None for s in codes],
        },
        "status": STATUS,
        "cells": cols,
        "protocol_url": "https://ccivs.bkg.bund.de/data/newspaper/reports/mail/mail_{date}-{session}.txt",
    }
