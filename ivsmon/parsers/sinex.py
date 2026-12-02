"""Session SINEX reader and solver for station positions.

AC session files come in two flavours:

- normal equations (``SOLUTION/NORMAL_EQUATION_MATRIX`` + ``_VECTOR`` + ``APRIORI``): most ACs
  and the IVS combination. They are solved here with the same minimal datum for everyone:
  no-net-translation and no-net-rotation of the stations w.r.t. their a priori positions, and
  no-net-rotation of the radio sources when source positions are among the parameters.
- constrained solutions (``SOLUTION/ESTIMATE`` + ``MATRIX_ESTIMATE ... COVA``): used when no
  normal equations are given (e.g. BKG). Their datum is whatever the AC applied; baseline
  lengths do not depend on it, and station positions are aligned to the a priori later.

The result is the station positions at the session epoch with their covariance.
"""

from __future__ import annotations

import gzip
import re
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import numpy as np

_STA = ("STAX", "STAY", "STAZ")
_MJD0 = date(1858, 11, 17).toordinal()


@dataclass
class Param:
    index: int
    type: str
    code: str
    pt: str
    unit: str
    value: float


@dataclass
class SessionStations:
    """Station positions of one session from one AC."""

    codes: list[str]                 # 4-character site codes (CDP numbers)
    names: dict[str, str]            # code -> IVS 8-character name when given
    domes: dict[str, str]
    xyz: np.ndarray                  # (n, 3) metres, at the session epoch
    cov: np.ndarray                  # (3n, 3n) m²
    apriori: np.ndarray              # (n, 3) a priori positions
    epoch_mjd: float
    method: str                      # "neq" or "estimate"
    stats: dict = field(default_factory=dict)


def _lines(path: Path) -> list[str]:
    raw = path.read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return raw.decode("latin-1").splitlines()


def _blocks(lines: list[str]) -> dict[str, tuple[str, list[str]]]:
    """Block name -> (header line, data lines without comments)."""
    out, name, head, buf = {}, None, "", []
    for line in lines:
        if line.startswith("+"):
            name, head, buf = line[1:].split()[0], line, []
        elif line.startswith("-") and name and line[1:].split()[0] == name:
            out[name] = (head, buf)
            name = None
        elif name and not line.startswith("*") and line.strip():
            buf.append(line)
    return out


def _float(s: str) -> float:
    return float(s.replace("D", "E").replace("d", "e"))


def _params(lines: list[str], value_col: int) -> list[Param]:
    out = []
    for line in lines:
        t = line.split()
        if len(t) < value_col + 1:
            continue
        # Index Type Code Pt Soln RefEpoch Unit S Value [Std]
        out.append(Param(int(t[0]), t[1], t[2], t[3], t[6], _float(t[value_col])))
    return out


def _matrix(lines: list[str], n: int) -> np.ndarray:
    m = np.zeros((n, n))
    for line in lines:
        t = line.split()
        r, c = int(t[0]) - 1, int(t[1]) - 1
        for k, v in enumerate(t[2:5]):
            if c + k < n:
                m[r, c + k] = _float(v)
    # Only one triangle is stored ("L" or "U"); mirror it.
    tri = np.tril(m) if np.count_nonzero(np.triu(m, 1)) == 0 else np.triu(m)
    return tri + tri.T - np.diag(np.diag(tri))


def _epoch_mjd(s: str) -> float:
    """SINEX epoch YY:DDD:SSSSS -> MJD."""
    yy, ddd, sss = (int(x) for x in s.split(":"))
    year = 1900 + yy if yy > 50 else 2000 + yy
    return (date(year, 1, 1).toordinal() - _MJD0) + ddd - 1 + sss / 86400.0


def _station_index(params: list[Param]) -> tuple[list[str], dict[str, list[int]]]:
    """Station codes in file order and, per code, the indices of its X, Y, Z parameters."""
    pos: dict[str, list[int | None]] = {}
    for k, p in enumerate(params):
        if p.type in _STA:
            key = p.code + p.pt
            pos.setdefault(key, [None, None, None])[_STA.index(p.type)] = k
    codes = [c for c, ix in pos.items() if None not in ix]
    return codes, {c: pos[c] for c in codes}


def _datum_constraints(params: list[Param], sta: dict[str, list[int]]) -> np.ndarray:
    """Rows of NNT + NNR (stations) and NNR (sources, if estimated)."""
    n = len(params)
    rows = []
    apr = {c: np.array([params[i].value for i in ix]) for c, ix in sta.items()}
    for axis in range(3):  # no-net-translation
        r = np.zeros(n)
        for ix in sta.values():
            r[ix[axis]] = 1.0
        rows.append(r)
    for axis in range(3):  # no-net-rotation: sum(X_i × dx_i) = 0, normalised by |X|
        r = np.zeros(n)
        for c, ix in sta.items():
            x = apr[c] / np.linalg.norm(apr[c])
            e = np.zeros(3)
            e[axis] = 1.0
            r[ix] = np.cross(e, x)  # d/d(dx) of axis component of x × dx
        rows.append(r)
    ra = {p.code: k for k, p in enumerate(params) if p.type == "RS_RA"}
    de = {p.code: k for k, p in enumerate(params) if p.type == "RS_DE"}
    common = [s for s in ra if s in de]
    if len(common) >= 3:
        for axis in range(3):
            r = np.zeros(n)
            for s in common:
                a, d = params[ra[s]].value, params[de[s]].value
                # (dα cosδ, dδ) produced by a small rotation A about the x, y, z axes
                m = np.array([[np.sin(d) * np.cos(a), np.sin(d) * np.sin(a), -np.cos(d)],
                              [-np.sin(a), np.cos(a), 0.0]])
                r[ra[s]] += m[0, axis] * np.cos(d)
                r[de[s]] += m[1, axis]
            rows.append(r)
    return np.array(rows)


def _solve_constrained(N: np.ndarray, b: np.ndarray, C: np.ndarray):
    """Minimum-constraint solution of N x = b subject to C x = 0 (Lagrange multipliers).

    The system is scaled by the diagonal first: parameters come in very different units
    (metres, radians, milliseconds), and the bordered matrix stays well conditioned only after
    that. Returns the correction vector and its covariance (unit variance factor).
    """
    d = np.diag(N).copy()
    scale = np.where(d > 0, 1.0 / np.sqrt(np.where(d > 0, d, 1.0)), 1.0)
    Ns = N * np.outer(scale, scale)
    Cs = C * scale
    Cs /= np.linalg.norm(Cs, axis=1, keepdims=True)
    n, m = len(b), len(C)
    K = np.zeros((n + m, n + m))
    K[:n, :n] = Ns
    K[:n, n:] = Cs.T
    K[n:, :n] = Cs
    try:
        Kinv = np.linalg.inv(K)
    except np.linalg.LinAlgError:
        Kinv = np.linalg.pinv(K)
    xs = Kinv[:n, :n] @ (b * scale)
    Qs = Kinv[:n, :n]
    return xs * scale, Qs * np.outer(scale, scale)


def read(path: Path | str) -> SessionStations:
    path = Path(path)
    blocks = _blocks(_lines(path))
    names, domes = {}, {}
    for line in blocks.get("SITE/ID", ("", []))[1]:
        t = line.split()
        if len(t) >= 5:
            code = t[0] + t[1]
            domes[code] = t[2]
            m = re.match(r"\s*\S+\s+\S+\s+\S+\s+\S\s(.{8})", line)
            if m and re.fullmatch(r"[A-Z0-9_-]{2,8}\s*", m.group(1)):
                names[code] = m.group(1).strip()
    stats = {}
    for line in blocks.get("SOLUTION/STATISTICS", ("", []))[1]:
        m = re.match(r"\s*([A-Z ()/-]+?)\s{2,}(\S+)", line)
        if m:
            try:
                stats[m.group(1).strip()] = _float(m.group(2))
            except ValueError:
                pass

    if "SOLUTION/NORMAL_EQUATION_MATRIX" in blocks and "SOLUTION/APRIORI" in blocks:
        params = _params(blocks["SOLUTION/APRIORI"][1], 8)
        n = len(params)
        mat = blocks["SOLUTION/NORMAL_EQUATION_MATRIX"][1]
        N = _matrix(mat, n)
        if "SOLUTION/NORMAL_EQUATION_VECTOR" not in blocks:
            raise ValueError("normal equation matrix without SOLUTION/NORMAL_EQUATION_VECTOR")
        b = np.zeros(n)
        for line in blocks["SOLUTION/NORMAL_EQUATION_VECTOR"][1]:
            t = line.split()
            b[int(t[0]) - 1] = _float(t[-1])
        codes, sta = _station_index(params)
        C = _datum_constraints(params, sta)
        dx, Q = _solve_constrained(N, b, C)
        idx = [i for c in codes for i in sta[c]]
        apriori = np.array([[params[i].value for i in sta[c]] for c in codes])
        xyz = apriori + dx[idx].reshape(-1, 3)
        cov = Q[np.ix_(idx, idx)]
        method = "neq"
    elif "SOLUTION/ESTIMATE" in blocks:
        params = _params(blocks["SOLUTION/ESTIMATE"][1], 8)
        n = len(params)
        codes, sta = _station_index(params)
        idx = [i for c in codes for i in sta[c]]
        xyz = np.array([[params[i].value for i in sta[c]] for c in codes])
        apr_params = {(p.type, p.code + p.pt): p.value for p in _params(blocks.get("SOLUTION/APRIORI", ("", []))[1], 8)}
        apriori = np.array([[apr_params.get((t, c), np.nan) for t in _STA] for c in codes])
        cov_key = next((k for k in blocks if k.startswith("SOLUTION/MATRIX_ESTIMATE")), None)
        if cov_key is None:
            raise ValueError(f"{path.name}: estimate without covariance")
        head = blocks[cov_key][0]
        M = _matrix(blocks[cov_key][1], n)
        if "CORR" in head:  # correlation matrix with standard deviations on the diagonal
            sd = np.diag(M).copy()
            M = M * np.outer(sd, sd)
            np.fill_diagonal(M, sd**2)
        cov = M[np.ix_(idx, idx)]
        method = "estimate"
    else:
        raise ValueError(f"{path.name}: neither normal equations nor estimates")

    epochs = [l.split()[6] for l in blocks.get("SOLUTION/EPOCHS", ("", []))[1] if len(l.split()) >= 7]
    epoch = float(np.median([_epoch_mjd(e) for e in epochs])) if epochs else float("nan")
    return SessionStations(codes, names, domes, xyz, cov, apriori, epoch, method, stats)
