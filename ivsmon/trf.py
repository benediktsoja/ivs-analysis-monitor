"""Station position and baseline length repeatability from AC session SINEX files.

Pipeline
1. discover: list the per-AC solution directories on the OPAR data centre and pick, for each
   (AC, session), one file: the solution version the Combination Centre used (from its
   protocol) or else the most recently updated version directory.
2. extract: download each file once, solve it (parsers.sinex) and keep only a small JSON
   extract (station positions + covariance). Raw SINEX files are deleted again. Each run works
   within a time budget and continues where the previous run stopped.
3. analyse: align every solution to the selected ITRF solution (SSC positions/velocities + PSD, see
   parsers.itrf) by a 6-parameter transformation (translation + rotation) over the stations
   with a valid solution in the ITRF release - equivalent to a NNT/NNR minimum datum w.r.t.
   the ITRF solution - then
   - station residuals: E/N/U of (position - reference) about a linear trend per station and AC
   - baseline residuals: length about a linear trend per baseline and AC (datum-free).
"""

from __future__ import annotations

import gzip
import json
import logging
import math
import re
import time
from collections import defaultdict
from datetime import date, datetime, timezone
from pathlib import Path

import numpy as np
import requests

from .config import Config
from .parsers import sinex
from .parsers.itrf import ITRF, _enu_matrix

log = logging.getLogger(__name__)

OPAR = "https://ivsopar.obspm.fr/vlbi/ivsproducts/daily_sinex/"
# Older files (the IVS combination before 2023, some reprocessed series) are named after the
# Mark III database, e.g. 20APR06XA_ivs2023a.snx.gz: start date + the master schedule's db code.
_DBFILE = re.compile(r"^(\d{2})([A-Z]{3})(\d{2})([A-Z]{2})_([a-z]+)(\d{4}[a-z0-9])\.snx(\.gz)?$")
_MONTHS = {m: k for k, m in enumerate(["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"], 1)}
_FILE = re.compile(r"^(\d{8})-([a-z0-9]+)_([a-z]+)(\d{4}[a-z0-9])\.snx(\.gz)?$", re.I)
_DIR = re.compile(r'href="([a-z]+)(\d{4})([a-z])/".*?(\d{4}-\d\d-\d\d \d\d:\d\d)', re.S)
MJD0 = date(1858, 11, 17)
SINGULAR = 100.0      # stations with formal errors > SINGULAR x the solution median are dropped
MIN_SIGMA = 3e-5      # m: a solution whose median station formal error is below 0.03 mm has fixed or tightly
                      # constrained positions (UAV vo4234, vo4311: 0.01 mm; the next smallest, IVS, ~0.1 mm): its weight dominates every WRMS
MAX_DATUM_DEV = 0.20  # m: datum stations further than this from the ITRF solution after alignment
                      #    (or 5x the robust scatter of the others) are removed from the datum
MAX_DEV = 0.50        # m: positions further off than this are not used at all
MAX_FROM_ITRF = 1.0     # m: stations further from the ITRF solution after alignment are broken (no baselines)


# ---- 1. discovery ------------------------------------------------------------------------------

def parse_name(fname: str, dbmap: dict[tuple[str, str], str]) -> tuple[str, str, bool] | None:
    """(yyyymmdd, session, named after the session) of a daily SINEX file name, or None:
    '20230220-r11091_ivs2020a.snx.gz' directly, '20APR06XA_ivs2023a.snx.gz' through `dbmap`."""
    m = _FILE.match(fname)
    if m:
        return m.group(1), m.group(2).lower(), True
    m = _DBFILE.match(fname)
    if not m or m.group(2) not in _MONTHS:
        return None
    yy = int(m.group(1))
    day = f"{1900 + yy if yy >= 79 else 2000 + yy}{_MONTHS[m.group(2)]:02d}{m.group(3)}"
    session = dbmap.get((day, m.group(4)))
    return (day, session, False) if session else None


def discover(cfg: Config, protocols: dict[str, dict[str, str]], session_ok, start: date,
             delay: float = 0.3, dbmap: dict[tuple[str, str], str] | None = None) -> list[dict]:
    """Candidate files, one per (AC, session).

    `protocols`: session -> {ac key: SINEX file name used in the combination}.
    `session_ok(code)`: whether the session type is monitored.
    `dbmap`: (yyyymmdd, db code) -> session code from the master schedule, for files named after
    the database (then only used when no file named after the session exists).
    """
    dbmap = dbmap or {}
    s = requests.Session()
    resp = s.get(OPAR, timeout=120)
    resp.raise_for_status()  # an error page must fail the fetch, not look like "no files"
    page = resp.text
    dirs = []
    for prefix, year, letter, mtime in _DIR.findall(page):
        ac = cfg.ac_key(prefix)
        # skip test/special series (suffix t or s) and versions older than the monitoring period
        if ac is None or letter in "ts" or int(year) < start.year - 6 or mtime[:4] < str(start.year):
            continue
        dirs.append((ac, f"{prefix}{year}{letter}", mtime))
    best: dict[tuple[str, str], tuple] = {}
    for ac, d, mtime in dirs:
        time.sleep(delay)
        try:
            lr = s.get(OPAR + d + "/", timeout=120)
            lr.raise_for_status()
            listing = lr.text
        except requests.RequestException as exc:
            log.warning("trf: cannot list %s (its files are missing or taken from an older version): %s", d, exc)
            continue
        for fname in set(re.findall(r'href="([^"/]+\.snx(?:\.gz)?)"', listing)):
            parsed = parse_name(fname, dbmap)
            if parsed is None:
                continue
            day, session, by_session = parsed
            if day < start.strftime("%Y%m%d") or not session_ok(session):
                continue
            used = protocols.get(session, {}).get(ac, "")
            rank = (used.startswith(fname.split(".snx")[0]), by_session, mtime)
            key = (ac, session)
            if key not in best or rank > best[key][0]:
                best[key] = (rank, {"ac": ac, "session": session, "date": day,
                                    "version": d, "file": fname, "url": OPAR + d + "/" + fname})
    if not dirs:
        raise RuntimeError("no AC solution directories found on OPAR (page layout changed or empty answer)")
    out = [v for _, v in best.values()]
    log.info("trf: %d candidate files in %d solution directories", len(out), len(dirs))
    return out


# ---- 2. extraction -------------------------------------------------------------------------------

def _extract_name(c: dict) -> str:
    return f"{c['date']}-{c['session']}_{c['ac']}.json.gz"


def extract(candidates: list[dict], folder: Path, budget_s: float, delay: float = 0.2, src_skip=()) -> int:
    """Download and reduce new candidates until the time budget is used. Returns count done.

    Besides the stations, the radio source positions of every file are extracted (``ivsmon.sources``). Files whose
    stations were extracted before that existed (or with an older source format) are downloaded again, after the new
    files, and only their sources are read: ``done[".src"][name]`` holds the file version + source format version.
    ``src_skip``: ACs without source parameters (the combination), not downloaded for sources."""
    from . import sources as srcmod

    folder.mkdir(parents=True, exist_ok=True)
    done_path = folder / ".done.json"
    done = json.loads(done_path.read_text()) if done_path.exists() else {}
    src_done = done.setdefault(".src", {})
    src_old = lambda c: c["ac"] not in src_skip and src_done.get(_extract_name(c)) != srcmod.flag(c["version"])
    todo = [c for c in candidates if done.get(_extract_name(c)) != c["version"]]
    todo.sort(key=lambda c: c["date"], reverse=True)  # newest first: most useful when budget-limited
    new = {_extract_name(c) for c in todo}
    # then the files only the sources of which are missing (backfill), newest first
    todo += sorted((c for c in candidates if _extract_name(c) not in new and src_old(c)), key=lambda c: c["date"], reverse=True)
    t0, n = time.monotonic(), 0
    s = requests.Session()
    tmp = folder / ".tmp.snx"
    try:
        for c in todo:
            if time.monotonic() - t0 > budget_s:
                log.info("trf: time budget used, %d files left for the next run", len(todo) - n)
                break
            time.sleep(delay)
            try:
                r = s.get(c["url"], timeout=180)
                r.raise_for_status()
                tmp.write_bytes(r.content)
            except (requests.RequestException, OSError) as exc:
                # Network trouble or a server error: try again next run. Only a missing file (404/410) is final.
                code = getattr(getattr(exc, "response", None), "status_code", None)
                log.warning("trf: %s: %s", c["file"], exc)
                if code in (404, 410):
                    done[_extract_name(c)] = c["version"]
                    src_done[_extract_name(c)] = srcmod.flag(c["version"])
                continue
            if done.get(_extract_name(c)) == c["version"]:  # stations done: only the sources are missing
                try:
                    srcmod.extract_file(tmp, c, folder)
                    src_done[_extract_name(c)] = srcmod.flag(c["version"])
                except Exception as exc:
                    log.warning("trf: sources of %s: %s", c["file"], exc)
                    bad = done.get(".bad", {})
                    key = "src|" + _extract_name(c) + "|" + c["version"]
                    bad[key] = bad.get(key, 0) + 1
                    done[".bad"] = bad
                    if bad[key] >= 3:
                        src_done[_extract_name(c)] = srcmod.flag(c["version"])
                n += 1
                continue
            try:
                st = sinex.read(tmp)
                if not math.isfinite(st.epoch_mjd):
                    raise ValueError("no session epoch (SOLUTION/EPOCHS missing)")
            except Exception as exc:  # truncated upload / error page: retried in 3 runs, then given up
                log.warning("trf: %s: %s", c["file"], exc)
                bad = done.get(".bad", {})
                key = _extract_name(c) + "|" + c["version"]
                bad[key] = bad.get(key, 0) + 1
                done[".bad"] = bad
                if bad[key] < 3:
                    continue
                done[_extract_name(c)] = c["version"]
                src_done[_extract_name(c)] = srcmod.flag(c["version"])
                n += 1
                continue
            data = {
                **{k: c[k] for k in ("ac", "session", "date", "version", "file")},
                "method": st.method, "epoch": st.epoch_mjd, "codes": st.codes,
                "names": st.names, "domes": st.domes,
                "xyz": np.round(st.xyz, 5).tolist(), "apriori": np.round(st.apriori, 5).tolist(),
                "cov": st.cov.tolist(), "stats": st.stats,
            }
            with gzip.open(folder / _extract_name(c), "wt") as fh:
                json.dump(data, fh)
            done[_extract_name(c)] = c["version"]
            if c["ac"] not in src_skip:  # never lets a source problem touch the station extract
                try:
                    srcmod.extract_file(tmp, c, folder)
                    src_done[_extract_name(c)] = srcmod.flag(c["version"])
                except Exception as exc:
                    log.warning("trf: sources of %s: %s (read again by a later run)", c["file"], exc)
            n += 1
    finally:
        tmp.unlink(missing_ok=True)
        done_path.write_text(json.dumps(done))
    return n


def load_extracts(folder: Path) -> list[dict]:
    out = []
    for p in sorted(folder.glob("*.json.gz")):
        with gzip.open(p, "rt") as fh:
            d = json.load(fh)
        d["xyz"] = np.array(d["xyz"])
        d["apriori"] = np.array(d["apriori"])
        d["cov"] = np.array(d["cov"])
        out.append(d)
    return out


MIN_HELMERT = 5  # datum stations for the 7-parameter frame report
FRAME_KEYS = ("tx", "ty", "tz", "rx", "ry", "rz", "sc")

# ---- 3. analysis ------------------------------------------------------------------------------------

def _design(x: np.ndarray) -> np.ndarray:
    """(3n, 6) Jacobian of positions w.r.t. translation and small rotation."""
    n = len(x)
    G = np.zeros((3 * n, 6))
    for i, (X, Y, Z) in enumerate(x):
        G[3 * i:3 * i + 3, :3] = np.eye(3)
        G[3 * i:3 * i + 3, 3:] = [[0, Z, -Y], [-Z, 0, X], [Y, -X, 0]]
    return G


def align(xyz: np.ndarray, cov: np.ndarray, ref: np.ndarray, datum: np.ndarray, joint_scale: bool = False):
    """Move a solution onto the reference with translation + rotation estimated over the datum
    stations (NNT/NNR w.r.t. the reference). Returns aligned positions and covariance.

    With ``joint_scale`` the scale is estimated together with translation and rotation (but not applied), so the
    aligned solution keeps exactly its own Helmert scale; without it a scale present in the solution leaks into
    translation and rotation, and the scale seen afterwards depends on the network (ACo needs the former)."""
    G = _design(ref)
    rows = (3 * np.asarray(datum)[:, None] + np.arange(3)).reshape(-1)  # X, Y, Z rows of the datum stations
    Gd = G[rows]
    if joint_scale:
        Gd = np.column_stack([Gd, ref.reshape(-1)[rows] / RE])
    d = (ref - xyz).reshape(-1)[rows]
    p = np.linalg.lstsq(Gd, d, rcond=None)[0]
    # S-transformation for the covariance: x' = x + G (Gd^T Gd)^-1 Gd^T (ref_d - x_d)
    A = np.linalg.pinv(Gd.T @ Gd) @ Gd.T
    S = np.eye(G.shape[0])
    S[:, rows] -= G @ A[:6]
    return xyz + (G @ p[:6]).reshape(-1, 3), S @ cov @ S.T


MAS = 180 / np.pi * 3600e3  # rad -> mas
RE = 6.371e6  # m


def helmert(xyz: np.ndarray, cov: np.ndarray, ref: np.ndarray, datum) -> tuple[np.ndarray, np.ndarray]:
    """7-parameter similarity transformation of a solution w.r.t. the reference over the datum
    stations, for reporting (IERS convention, from the reference to the solution). Returns the parameters
    (Tx, Ty, Tz [mm], Rx, Ry, Rz [mas], scale [ppb]) and their formal errors, weighted with the
    coordinate variances and propagated from the full covariance of the datum stations."""
    datum = np.asarray(datum)
    rows = (3 * datum[:, None] + np.arange(3)).reshape(-1)
    x0 = ref[datum]
    G = np.zeros((3 * len(datum), 7))
    for k, (X, Y, Z) in enumerate(x0):
        G[3 * k:3 * k + 3, :3] = np.eye(3)
        # IERS convention x2 = x1 + T + D·x1 + R·x1 (x1 = reference, x2 = solution), where
        # R·x1 = (R1, R2, R3) × x1
        G[3 * k:3 * k + 3, 3:6] = [[0, Z, -Y], [-Z, 0, X], [Y, -X, 0]]
        G[3 * k:3 * k + 3, 6] = (X, Y, Z)
    d = (xyz - ref).reshape(-1)[rows]
    Cd = cov[np.ix_(rows, rows)]
    w = 1 / np.maximum(np.abs(np.diag(Cd)), (1e-4) ** 2)  # floor 0.1 mm
    G[:, 3:] /= RE  # columns of similar size: rotations and scale per Earth radius
    N = G.T @ (G * w[:, None])
    A = np.linalg.solve(N, G.T * w)
    p = A @ d
    Q = A @ Cd @ A.T
    k = np.array([1e3, 1e3, 1e3, MAS / RE, MAS / RE, MAS / RE, 1e9 / RE])
    return p * k, np.sqrt(np.abs(np.diag(Q))) * k


def _minus_itrf(t: np.ndarray, L: np.ndarray, l_ref: np.ndarray) -> np.ndarray:
    """Baseline length minus its ITRF length [m]; missing ITRF lengths are filled by a
    linear fit in time to the available ones (nearest value if they all share one epoch)."""
    ok = np.isfinite(l_ref)
    if ok.all():
        return L - l_ref
    if ok.sum() < 2:
        return L - L.mean()
    fill = l_ref.copy()
    if np.ptp(t[ok]) > 0:
        coef = np.polyfit(t[ok] - t[ok].mean(), l_ref[ok], 1)
        fill[~ok] = np.polyval(coef, t[~ok] - t[ok].mean())
    else:
        fill[~ok] = l_ref[ok].mean()
    return L - fill


def _detrend(t: np.ndarray, v: np.ndarray, s: np.ndarray) -> np.ndarray:
    """Residuals about a weighted linear trend, fitted robustly: points further than 5 robust
    standard deviations from the trend are excluded from the fit (twice), so that single broken
    solutions cannot bend the trend for all others. Residuals are returned for every point."""
    w = 1 / s**2
    A = np.vstack([np.ones_like(t), (t - t.mean()) / 365.25]).T
    use = np.ones(len(v), bool)
    for _ in range(3):
        coef = np.linalg.lstsq(A[use] * np.sqrt(w[use])[:, None], v[use] * np.sqrt(w[use]), rcond=None)[0]
        res = v - A @ coef
        med = np.median(res[use])
        rsd = 1.4826 * np.median(np.abs(res[use] - med))
        if rsd == 0:
            break
        new = np.abs(res - med) <= 5 * rsd
        if new.sum() < 3 or (new == use).all():
            break
        use = new
    else:  # the last selection was not fitted yet
        coef = np.linalg.lstsq(A[use] * np.sqrt(w[use])[:, None], v[use] * np.sqrt(w[use]), rcond=None)[0]
        res = v - A @ coef
    return res


def prepare(d: dict, ref: ITRF, joint_scale: bool = False):
    """One solution on the ITRF: "invalid" (covariance with negative variances, or formal errors so small that the
    positions were fixed or constrained), or
    (ok, r, datum, refx, aligned) with ok the usable stations, r their ITRF positions (None: not in the
    ITRF), datum the datum stations kept, refx the reference positions and aligned = (positions, covariance)
    after translation + rotation onto the ITRF, None when no consistent datum exists."""
    x, C, codes = d["xyz"], d["cov"], d["codes"]
    # A covariance with negative variances (an ill-conditioned solve) is not a solution.
    try:
        ev = np.linalg.eigvalsh(0.5 * (C + C.T)) if np.isfinite(C).all() else None
    except np.linalg.LinAlgError:
        ev = None
    if ev is None or ev.min() < -1e-6 * max(ev.max(), 0):
        return "invalid"
    sig = np.sqrt(np.abs(np.diag(C))).reshape(-1, 3).max(axis=1)
    if not np.median(sig) >= MIN_SIGMA:
        return "invalid"
    ok = sig < SINGULAR * np.median(sig)  # stations without enough observations come out singular
    r = [ref.at(c, d["epoch"], d["domes"].get(c)) if ok[i] else None for i, c in enumerate(codes)]
    datum = [i for i, v in enumerate(r) if v is not None]
    refx = np.array([v if v is not None else x[i] for i, v in enumerate(r)])
    aligned = None
    while len(datum) >= 3:
        xa, Ca = align(x, C, refx, np.array(datum), joint_scale)
        dev = np.linalg.norm(xa[datum] - refx[datum], axis=1)
        med = np.median(dev)
        limit = min(MAX_DATUM_DEV, max(0.02, med + 5 * 1.4826 * np.median(np.abs(dev - med))))
        if dev.max() <= limit:
            aligned = (xa, Ca)
            break
        datum.pop(int(np.argmax(dev)))  # drop the worst datum station and align again
    return ok, r, datum, refx, aligned


def _calibrate_check(cfg: Config, scode: list[str], pos, bl, frame, min_sessions: int) -> None:
    """The common part of ACo's error. The ACs analyse the same observations, so the combination of their
    solutions has an error that no amount of AC-to-AC comparison shows. It is estimated from ACo's own
    repeatability: the robust ratio of the baseline-length residuals (about the ITRF length and a linear
    trend, as on the Baselines page) to their formal errors, per session type, taken as a factor γ ≥ 1 on all
    ACo formal errors (positions, baselines, frame parameters)."""
    from .combine import K_MAX
    ratios: dict[str, list[float]] = defaultdict(list)
    for (ac, a, b), rows in bl.items():
        if ac != cfg.check_ac or len(rows) < max(min_sessions, 8):
            continue
        tt = np.array([r[1] for r in rows])
        s = np.array([r[3] for r in rows])
        y = _minus_itrf(tt, np.array([r[2] for r in rows]), np.array([r[4] for r in rows]))
        z = _detrend(tt, y * 1e3, np.maximum(s, 0.1)) / np.maximum(s, 0.1)
        for r, zz in zip(rows, z):
            ratios[cfg.session_type(scode[r[0]])].append(float(zz))
    gamma = {}
    for typ, z in ratios.items():
        if len(z) >= 50:
            z = np.array(z)
            rs = 1.4826 * np.median(np.abs(z - np.median(z)))
            gamma[typ] = float(np.clip(rs, 1.0, K_MAX))
    if not gamma:
        return
    log.info("trf: ACo common-error factor %s", {k: round(v, 2) for k, v in gamma.items()})
    g = lambda i: gamma.get(cfg.session_type(scode[i]), 1.0)
    for (ac, st), rows in pos.items():
        if ac == cfg.check_ac:
            pos[(ac, st)] = [(i, m, d, s * g(i)) for i, m, d, s in rows]
    for key, rows in bl.items():
        if key[0] == cfg.check_ac:
            bl[key] = [(i, m, L, s * g(i), lr) for i, m, L, s, lr in rows]
    if cfg.check_ac in frame:
        frame[cfg.check_ac] = [(i, hp, hs * g(i), n) for i, hp, hs, n in frame[cfg.check_ac]]


def analyse(cfg: Config, extracts: list[dict], ref: ITRF, min_sessions: int = 5, label: str = "ITRF",
            check: list[dict] | None = None) -> dict:
    """Station, baseline and frame series of all solutions on the ITRF ``ref``. ``check``: the ACo extracts, computed
    once for all ITRF solutions (``combine.combine_extracts``), so that ACo is the same solution on every ITRF page,
    like the ACs and the IVS combination; None: combined here on ``ref``."""
    from . import combine
    extracts = [d for d in extracts if d["ac"] != cfg.check_ac]
    extracts = extracts + (combine.combine_extracts(cfg, extracts, ref) if check is None else check)  # ACo
    extracts = [d for d in extracts if cfg.session_type(d["session"]) and math.isfinite(d.get("epoch", float("nan")))]
    names: dict[str, str] = dict(ref.names)
    for d in extracts:
        for c, n in d["names"].items():
            names[c] = n  # prefer the IVS 8-character names from the SINEX files

    sessions = sorted({(d["session"], d["epoch"]) for d in extracts}, key=lambda s: s[1])
    sindex, scode, smjd = {}, [], []
    for code, mjd in sessions:
        if code not in sindex:
            sindex[code] = len(scode)
            scode.append(code)
            smjd.append(round(mjd, 3))

    pos = defaultdict(list)   # (ac, station) -> [(session idx, mjd, dENU mm, sENU mm)]
    frame = defaultdict(list)  # ac -> [(session idx, Helmert parameters, sigmas, datum stations)]
    bl = defaultdict(list)    # (ac, a, b) -> [(session idx, mjd, length m, sigma mm, ITRF length m or nan)]
    skipped = invalid = 0
    for d in extracts:
        x, C, codes = d["xyz"], d["cov"], d["codes"]
        prep = prepare(d, ref)
        if isinstance(prep, str):
            if prep == "invalid":
                invalid += 1
            continue
        ok, r, datum, refx, aligned = prep
        if aligned:
            xa, Ca = aligned
            if len(datum) >= MIN_HELMERT:
                hp, hs = helmert(x, C, refx, datum)
                if d.get("method") != "estimate":
                    # normal equations are solved here with NNT/NNR to the a priori: translation and
                    # rotation are our datum, not the AC's; only the scale is the AC's
                    hp[:6] = np.nan
                    hs[:6] = np.nan
                frame[d["ac"]].append((sindex[d["session"]], hp, hs, len(datum)))
            # stations still far from the ITRF solution after alignment are broken: no baselines either
            for i, v in enumerate(r):
                if v is not None and np.linalg.norm(xa[i] - refx[i]) > MAX_FROM_ITRF:
                    ok[i] = False
            for i, v in enumerate(r):
                if v is None or np.linalg.norm(xa[i] - refx[i]) > MAX_DEV:
                    continue
                R = _enu_matrix(refx[i])
                denu = R @ (xa[i] - refx[i]) * 1e3
                senu = np.sqrt(np.abs(np.diag(R @ Ca[3 * i:3 * i + 3, 3 * i:3 * i + 3] @ R.T))) * 1e3
                pos[(d["ac"], codes[i])].append((sindex[d["session"]], d["epoch"], denu, senu))
        else:
            skipped += 1
            continue  # no consistent datum: the solution is not trusted for baselines either
        for i in range(len(codes)):
            for j in range(i + 1, len(codes)):
                if not (ok[i] and ok[j]):
                    continue
                a, b = sorted((codes[i], codes[j]))
                v = x[i] - x[j]
                L = float(np.linalg.norm(v))
                u = v / L
                J = np.concatenate([u, -u])
                idx = [3 * i, 3 * i + 1, 3 * i + 2, 3 * j, 3 * j + 1, 3 * j + 2]
                sig = float(np.sqrt(abs(J @ C[np.ix_(idx, idx)] @ J))) * 1e3
                # ITRF length at the epoch: carries the segment breaks (equipment
                # changes, earthquakes) and the non-linear post-seismic motion of both stations
                l_ref = float(np.linalg.norm(r[i] - r[j])) if r[i] is not None and r[j] is not None else np.nan
                if sig > 0:
                    bl[(d["ac"], a, b)].append((sindex[d["session"]], d["epoch"], L, sig, l_ref))
    if skipped:
        log.info("trf: %d solutions without 3 consistent %s stations (positions skipped)", skipped, label)
    if invalid:
        log.info("trf: %d solutions with negative variances or constrained positions (formal errors < %.2f mm) skipped",
                 invalid, MIN_SIGMA * 1e3)

    _calibrate_check(cfg, scode, pos, bl, frame, min_sessions)

    r1 = lambda a: [round(float(v), 1) for v in a]
    r2 = lambda a: [round(float(v), 2) for v in a]  # sigmas: 0.1 mm would round precise points to 0
    rf = lambda k, a: [round(float(v), 4 if k[0] == "r" else 2) if np.isfinite(v) else None for v in a]  # rotations in mas
    pos_series = []
    for (ac, st), rows in pos.items():
        if len(rows) < min_sessions:
            continue
        t = np.array([r[1] for r in rows])
        d = np.array([r[2] for r in rows])
        s = np.array([r[3] for r in rows])
        res = np.column_stack([_detrend(t, d[:, k], np.maximum(s[:, k], 0.1)) for k in range(3)])
        pos_series.append({"ac": ac, "st": st, "i": [r[0] for r in rows],
                           "e": r1(res[:, 0]), "n": r1(res[:, 1]), "u": r1(res[:, 2]),
                           "se": r2(s[:, 0]), "sn": r2(s[:, 1]), "su": r2(s[:, 2])})
    bl_series, lengths = [], {}
    for (ac, a, b), rows in bl.items():
        if len(rows) < min_sessions:
            continue
        t = np.array([r[1] for r in rows])
        L = np.array([r[2] for r in rows])
        s = np.array([r[3] for r in rows])
        l_ref = np.array([r[4] for r in rows])
        # Length minus the ITRF length when both stations are in the ITRF solution (a linear trend
        # alone would leave ITRF steps and post-seismic curvature in the residuals); sessions
        # without an ITRF length (a station outside its ITRF segments) take the ITRF length
        # extrapolated linearly from the others, so one such session no longer drops the ITRF
        # handling for the whole series. Without two ITRF lengths: the length itself. Then a
        # robust linear trend per baseline and AC.
        y = _minus_itrf(t, L, l_ref)
        res = _detrend(t, y * 1e3, np.maximum(s, 0.1))
        lengths.setdefault(f"{a}-{b}", round(float(L.mean()) / 1e3, 1))
        bl_series.append({"ac": ac, "bl": f"{a}-{b}", "i": [r[0] for r in rows],
                          "v": r1(res), "s": r2(s)})

    # geocentric latitude / longitude and IVS name of every station (network geometry on the dashboard)
    llh = {}
    for d in extracts:
        for c, x in zip(d["codes"], d["xyz"]):
            if c not in llh and np.isfinite(x).all() and np.linalg.norm(x) > 6e6:
                X, Y, Z = x
                llh[c] = [round(float(np.degrees(np.arctan2(Z, np.hypot(X, Y)))), 2), round(float(np.degrees(np.arctan2(Y, X))), 2),
                          names.get(c, c)]
    acs = sorted({d["ac"] for d in extracts}, key=lambda a: (a == cfg.combined_ac, a == cfg.check_ac, a))
    return {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "acs": [{"key": a, "name": "ACo" if a == cfg.check_ac else cfg.analysis_centres.get(a, a.upper()),
                 "role": "check" if a == cfg.check_ac else cfg.ac_roles.get(a, "")} for a in acs],
        "combined_ac": cfg.combined_ac,
        "check_ac": cfg.check_ac,
        "reference": f"{label} (NNT/NNR)",
        "itrf": label,
        "session_types": [t for t in cfg.session_types if any(cfg.session_type(c) == t for c in scode)],
        "sessions": {"code": scode, "type": [cfg.session_type(c) for c in scode], "mjd": smjd},
        "stations": {c: names.get(c, c) for c in sorted({s["st"] for s in pos_series} |
                                                       {x for b in lengths for x in b.split("-")})},
        "baselines": lengths,
        "llh": {c: llh[c] for c in sorted(llh)},
        "pos": pos_series,
        "frame": [{"ac": ac, "i": [r[0] for r in rows], "n": [r[3] for r in rows],
                   **{k: rf(k, [r[1][j] for r in rows]) for j, k in enumerate(FRAME_KEYS)},
                   **{"s" + k: rf(k, [r[2][j] for r in rows]) for j, k in enumerate(FRAME_KEYS)}}
                  for ac, rows in sorted(frame.items())],
        "bl": bl_series,
    }
