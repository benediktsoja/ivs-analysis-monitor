"""Radio source position series from the AC session SINEX files (Sources tab).

Extraction (called from ``trf.extract``): per (AC, session) one small file ``<folder>/src/<date>-<session>_<ac>.json.gz``
with the estimated source positions as corrections to the file's own a priori (+ the a priori itself, for the common
reference) and their formal errors. Raw SINEX is not kept, so a new extraction logic has to be applied to files that
were already extracted for stations: ``trf.extract`` records, per file, which version of this extraction it has
(``done[".src"][name]``, see ``flag``). Files whose flag is older are downloaded again and only the sources are read
(newest first, after the files that are new altogether), within the same time budget as everything else.

Analysis (``build``): offsets from one common reference position per source (the ICRF3 S/X position, data/icrf3/icrf3sx.txt;
the median of the a priori values of all files for sources not in ICRF3, so the ACs' different a priori catalogues do not look like AC differences), in mas on the sky:
dRA*cos(dec) and dDec; a consensus series ("ACo" of the sources) per session: weighted median over the ACs.
"""

from __future__ import annotations

import gzip
import json
import logging
import math
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from .config import Config
from .parsers import sources as parser

log = logging.getLogger(__name__)

SRC_VERSION = 1            # bump when the extract format changes: all files are re-extracted for sources
MAS = 180 / math.pi * 3600e3
CONSENSUS_MIN_ACS = 3      # ACs needed for a consensus value
CONSENSUS_FLOOR = 0.3      # mas, added in quadrature to the formal errors in the weights (ACs' errors differ by 30x)
CONSENSUS_CLIP = 4.0       # robust sigmas of the AC values about their median beyond which a value is left out
CONSENSUS_SCALE_MIN = 0.15  # mas, floor of the robust scatter used for the clipping
MAX_ABS = 5000.0           # mas: larger offsets or formal errors are broken solutions
UNIT = 0.01                # mas, the site file stores integers of this unit


def flag(version: str) -> str:
    """The value of a file's ``.src`` record when its sources are extracted: the file version + format version."""
    return f"{version}|{SRC_VERSION}"


def extract_name(c: dict) -> str:
    return f"{c['date']}-{c['session']}_{c['ac']}.json.gz"


def extract_file(snx: Path, c: dict, folder: Path) -> bool:
    """Read the sources of a downloaded SINEX and write the extract; False (nothing written) when it has none.
    Raises on a file that cannot be read."""
    s = parser.read(snx)
    path = folder / "src" / extract_name(c)
    if s is None or not math.isfinite(s.epoch_mjd):
        path.unlink(missing_ok=True)
        return False
    r6 = lambda v: None if v is None else round(v * MAS, 4)
    rows = [[n, round(v["ra"], 11), round(v["dec"], 11), r6(v["dra"]), r6(v["ddec"]), r6(v["sra"]), r6(v["sdec"])]
            for n, v in s.rows.items()]
    data = {"ac": c["ac"], "session": c["session"], "date": c["date"], "version": c["version"], "format": SRC_VERSION,
            "epoch": round(s.epoch_mjd, 4), "icrf": s.icrf, "rows": rows}
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with gzip.open(tmp, "wt") as fh:
        json.dump(data, fh, separators=(",", ":"))
    tmp.replace(path)
    return True


def load_extracts(folder: Path) -> list[dict]:
    out = []
    for p in sorted((folder / "src").glob("*.json.gz")):
        try:
            with gzip.open(p, "rt") as fh:
                out.append(json.load(fh))
        except (OSError, ValueError) as exc:
            log.warning("sources: %s: %s", p.name, exc)
    return out


# ---- analysis ------------------------------------------------------------------------------------------

def _wrap(x):
    return (np.asarray(x) + math.pi) % (2 * math.pi) - math.pi


def _reference(extracts: list[dict], icrf3: dict | None = None) -> dict[str, tuple[float, float]]:
    """name -> (RA, dec) [rad]: the ICRF3 position where the catalogue has the source, else the median of the a priori values
    of all files (RA about the first value, for the wrap at 0)."""
    ra, de = defaultdict(list), defaultdict(list)
    for d in extracts:
        for n, a, b, *_ in d["rows"]:
            ra[n].append(a)
            de[n].append(b)
    out = {}
    for n in ra:
        a0 = ra[n][0]
        out[n] = (a0 + float(np.median(_wrap(np.array(ra[n]) - a0))), float(np.median(de[n])))
        if icrf3 and n in icrf3:
            out[n] = icrf3[n]
    return out


def _wmedian(v: np.ndarray, w: np.ndarray) -> float:
    o = np.argsort(v)
    cw = np.cumsum(w[o])
    return float(v[o][int(np.searchsorted(cw, 0.5 * cw[-1]))])


def consensus(vals: np.ndarray, sig: np.ndarray) -> tuple[float, float, int] | None:
    """Consensus of the AC values of one source, session and component: robust clipping (values further than
    CONSENSUS_CLIP robust sigmas from the median are left out), then the weighted median with weights
    1/(sigma^2 + floor^2); the floor keeps ACs with very small or very large formal errors in proportion.
    Returns (value, error: formal error of the weighted mean and the scatter of the kept AC values in quadrature, number of ACs) or None (< 3 ACs)."""
    if len(vals) < CONSENSUS_MIN_ACS:
        return None
    m = float(np.median(vals))
    s = max(1.4826 * float(np.median(np.abs(vals - m))), CONSENSUS_SCALE_MIN)
    keep = np.abs(vals - m) <= CONSENSUS_CLIP * s
    if keep.sum() < CONSENSUS_MIN_ACS:
        return None
    v, sg = vals[keep], sig[keep]
    w = 1 / (sg**2 + CONSENSUS_FLOOR**2)
    # error: formal error of the weighted mean and, in quadrature, the robust scatter of the AC values themselves (not divided by
    # sqrt(N): the ACs analyse the same observations, so their average is not better than one AC by the usual 1/sqrt(N)); the formal
    # error alone is 1.6 times too small against the scatter of the consensus series, with the scatter term it is about right
    s_kept = max(1.4826 * float(np.median(np.abs(v - np.median(v)))), CONSENSUS_SCALE_MIN)
    return _wmedian(v, w), float(math.hypot(1 / math.sqrt(w.sum()), s_kept)), int(keep.sum())


def analyse(cfg: Config, extracts: list[dict], min_sessions: int = 10, ac_order: list[str] | None = None,
            icrf3: dict | None = None) -> dict:
    """The site's sources.json from the source extracts (see module docstring)."""
    extracts = [d for d in extracts if cfg.session_type(d["session"]) and d.get("epoch") is not None]
    ref = _reference(extracts, icrf3)
    sessions = sorted({(d["session"], d["epoch"]) for d in extracts}, key=lambda s: s[1])
    sindex, scode, smjd = {}, [], []
    for code, mjd in sessions:
        if code not in sindex:
            sindex[code] = len(scode)
            scode.append(code)
            smjd.append(round(mjd, 3))
    # (ac, source) -> {session idx: (dRA cos dec, dDec, sRA, sDec)} in mas; None: component not estimated
    ser: dict[tuple[str, str], dict[int, tuple]] = defaultdict(dict)
    icrf = {}
    for d in extracts:
        i = sindex[d["session"]]
        icrf.update(d.get("icrf", {}))
        for n, ra, de, dra, dde, sra, sde in d["rows"]:
            ra0, de0 = ref[n]
            c = math.cos(de0)
            a = None if dra is None else (float(_wrap(ra - ra0)) * MAS + dra) * c
            b = None if dde is None else (de - de0) * MAS + dde
            sa = None if sra is None else sra * c
            if any(x is not None and abs(x) > MAX_ABS for x in (a, b, sa, sde)):
                continue
            ser[(d["ac"], n)][i] = (a, b, sa, sde)

    keep = {k: v for k, v in ser.items() if len(v) >= min_sessions}
    # consensus ("ACo" of the sources) per source and session
    bysrc: dict[str, dict[int, list]] = defaultdict(lambda: defaultdict(list))
    for (ac, n), rows in keep.items():
        for i, r in rows.items():
            bysrc[n][i].append(r)
    cons: dict[str, dict[int, tuple]] = {}
    for n, per in bysrc.items():
        out = {}
        for i, rs in per.items():
            comp = []
            for k in (0, 1):
                ok = [r for r in rs if r[k] is not None and r[k + 2] is not None]
                c = consensus(np.array([r[k] for r in ok]), np.array([r[k + 2] for r in ok])) if ok else None
                comp.append(c)
            if comp[0] and comp[1]:
                out[i] = (comp[0][0], comp[1][0], comp[0][1], comp[1][1], min(comp[0][2], comp[1][2]))
        if len(out) >= min_sessions:
            cons[n] = out

    q = lambda x: None if x is None else int(round(x / UNIT))
    series = []
    for (ac, n), rows in sorted(keep.items()):
        if n not in cons:
            continue
        idx = sorted(rows)
        series.append({"ac": ac, "src": n, "i": idx, "a": [q(rows[i][0]) for i in idx], "d": [q(rows[i][1]) for i in idx],
                       "sa": [q(rows[i][2]) for i in idx], "sd": [q(rows[i][3]) for i in idx]})
    for n, rows in sorted(cons.items()):
        idx = sorted(rows)
        series.append({"ac": cfg.check_ac, "src": n, "i": idx, "a": [q(rows[i][0]) for i in idx], "d": [q(rows[i][1]) for i in idx],
                       "sa": [q(rows[i][2]) for i in idx], "sd": [q(rows[i][3]) for i in idx], "n": [rows[i][4] for i in idx]})
    present = {s["ac"] for s in series}
    acs_all = set(ac_order or []) | present
    order = sorted(acs_all, key=lambda a: (a == cfg.combined_ac, a == cfg.check_ac, a))  # as trf.json: colours stay the same
    return {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "acs": [{"key": a, "name": "ACo" if a == cfg.check_ac else cfg.analysis_centres.get(a, a.upper()),
                 "role": "check" if a == cfg.check_ac else cfg.ac_roles.get(a, ""), "has": a in present} for a in order],
        "combined_ac": cfg.combined_ac, "check_ac": cfg.check_ac, "unit": UNIT,
        "reference": "ICRF3 S/X position (median a priori of the AC files for sources not in ICRF3)" if icrf3 else "median a priori position of the AC files",
        "session_types": [t for t in cfg.session_types if any(cfg.session_type(c) == t for c in scode)],
        "sessions": {"code": scode, "type": [cfg.session_type(c) for c in scode], "mjd": smjd},
        "sources": {n: [round(math.degrees(ref[n][0]) % 360, 3), round(math.degrees(ref[n][1]), 3), icrf.get(n, "")]
                    for n in sorted(cons)},
        "series": series,
    }


def build(cfg: Config, folder: Path, out_dir: Path, ac_order: list[str] | None = None, data_dir: Path | None = None) -> Path | None:
    """data/sources.json from <folder>/src; None (and no file) without extracts."""
    from . import eop

    ex = load_extracts(folder)
    if not ex:
        log.info("sources: no source extracts yet, sources.json not written")
        return None
    icrf3 = None
    path = (data_dir or folder.parent / "icrf3") / "icrf3sx.txt"
    if path.exists():
        try:
            from .parsers import icrf3 as icrf3_mod
            icrf3 = icrf3_mod.read(path) or None
        except Exception as exc:
            log.warning("sources: ICRF3 catalogue %s: %s", path, exc)
    if icrf3 is None:
        log.warning("sources: no ICRF3 catalogue, the reference is the median a priori position")
    data = analyse(cfg, ex, int(cfg.trf.get("source_min_sessions", 10)), ac_order, icrf3)
    path = eop.write_json(data, out_dir, "sources.json")
    log.info("wrote %s (%d sources, %d series from %d files)", path, len(data["sources"]), len(data["series"]), len(ex))
    return path


def station_acs(folder: Path) -> list[str]:
    """ACs that have station extracts (file names ``<date>-<session>_<ac>.json.gz``), for the colour order."""
    return sorted({p.name[:-8].rsplit("_", 1)[1] for p in folder.glob("*.json.gz") if "_" in p.name})
