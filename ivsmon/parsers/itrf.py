"""ITRF2020 (u2024, u2025, ...) station positions for VLBI sites at any epoch.

Inputs (one release; ITRF2020-u2024: https://itrf.ign.fr/ftp/pub/itrf/itrf2020-u2024/,
ITRF2020-u2025: ftp://igs-rf.ign.fr/pub/ITRF2020-u2025/):
- <release>_VLBI.SSC.txt: position at 2020.0 and velocity per solution segment, with the
  segment's validity interval
- <release>-psd-vlbi.snx: post-seismic deformation, sums of exponential and logarithmic
  terms in the local E/N/U frame (ITRF2020 PSD model):
      exp: A * (1 - exp(-dt / T))        log: A * log(1 + dt / T)       dt, T in years
"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from pathlib import Path

import numpy as np

_MJD0 = date(1858, 11, 17).toordinal()
MJD_2020 = date(2020, 1, 1).toordinal() - _MJD0  # 58849
_NUM = r"[-+]?\d*\.\d+(?:[EeDd][-+]?\d+)?"


def _sinex_epoch(s: str) -> float | None:
    """YY:DDD:SSSSS -> MJD; 00:000:00000 (open interval end) -> None."""
    yy, ddd, sss = (int(x) for x in s.split(":"))
    if yy == 0 and ddd == 0 and sss == 0:
        return None
    year = 1900 + yy if yy > 50 else 2000 + yy
    return date(year, 1, 1).toordinal() - _MJD0 + ddd - 1 + sss / 86400.0


def _enu_matrix(x: np.ndarray) -> np.ndarray:
    """Rows: unit vectors east, north, up at position x (GRS80 geodetic latitude)."""
    a, f = 6378137.0, 1 / 298.257222101
    e2 = f * (2 - f)
    X, Y, Z = x
    lon = np.arctan2(Y, X)
    p = np.hypot(X, Y)
    lat = np.arctan2(Z, p * (1 - e2))
    for _ in range(5):
        n = a / np.sqrt(1 - e2 * np.sin(lat) ** 2)
        h = p / np.cos(lat) - n
        lat = np.arctan2(Z, p * (1 - e2 * n / (n + h)))
    sl, cl, so, co = np.sin(lat), np.cos(lat), np.sin(lon), np.cos(lon)
    return np.array([[-so, co, 0.0], [-sl * co, -sl * so, cl], [cl * co, cl * so, sl]])


@dataclass
class _Segment:
    x0: np.ndarray
    v: np.ndarray
    start: float | None
    end: float | None


class ITRF:
    def __init__(self, ssc: Path | str, psd: Path | str | None = None):
        self.segments: dict[str, list[_Segment]] = defaultdict(list)
        self.names: dict[str, str] = {}
        self.domes: dict[str, str] = {}
        lines = Path(ssc).read_text(encoding="latin-1").splitlines()
        pos = re.compile(rf"^(\w{{9}})\s+(.*?)\s+VLBI\s+(\d{{4}})\s+({_NUM})\s+({_NUM})\s+({_NUM})"
                         rf"(?:\s+\S+\s+\S+\s+\S+)?(?:\s+(\d+)\s+(\d\d:\d{{3}}:\d{{5}})\s+(\d\d:\d{{3}}:\d{{5}}))?")
        vel = re.compile(rf"^(\w{{9}})\s+({_NUM})\s+({_NUM})\s+({_NUM})")
        k = 0
        while k < len(lines):
            m = pos.match(lines[k])
            if m and k + 1 < len(lines) and (mv := vel.match(lines[k + 1])) and mv.group(1) == m.group(1):
                code = m.group(3) + "A"
                start = _sinex_epoch(m.group(8)) if m.group(8) else None
                end = _sinex_epoch(m.group(9)) if m.group(9) else None
                self.segments[code].append(_Segment(
                    np.array([float(m.group(i)) for i in (4, 5, 6)]),
                    np.array([float(mv.group(i)) for i in (2, 3, 4)]), start, end))
                self.names.setdefault(code, m.group(2).strip())
                self.domes.setdefault(code, m.group(1))
                k += 2
            else:
                k += 1
        self.psd: dict[str, list[tuple[str, int, float, float, float]]] = defaultdict(list)
        self.psd_skipped = 0
        if psd:
            self._read_psd(Path(psd))

    def _read_psd(self, path: Path) -> None:
        """Amplitude rows (A...) are followed by their relaxation time rows (T...); a station can
        have several terms of the same kind for the same earthquake, so pair them in file order."""
        pending: dict[tuple, list[float]] = defaultdict(list)
        inside = False
        for line in path.read_text(encoding="latin-1").splitlines():
            if line.startswith("+SOLUTION/ESTIMATE"):
                inside = True
                continue
            if line.startswith("-SOLUTION/ESTIMATE"):
                break
            if not inside or line.startswith("*"):
                continue
            t = line.split()
            try:
                ptype, code, epoch, value = t[1], t[2] + t[3], t[5], float(t[8])
                kind, comp = ptype[1:4], "ENU".index(ptype[-1])  # AEXP_E, TLOG_N, ALOG_U, ...
            except (IndexError, ValueError):
                self.psd_skipped += 1  # a layout we do not know: counted, reported by the caller
                continue
            key = (code, kind, comp, epoch)
            if ptype[0] == "A":
                pending[key].append(value)
            elif pending[key]:
                self.psd[code].append((kind, comp, _sinex_epoch(epoch), pending[key].pop(0), value))

    def __contains__(self, code: str) -> bool:
        return code in self.segments

    def at(self, code: str, mjd: float, domes: str | None = None) -> np.ndarray | None:
        """Position (m) at `mjd`, or None if the station has no solution valid then.

        With `domes`, the station must also carry that DOMES number: CDP codes alone are not
        unique over time."""
        if domes and self.domes.get(code) not in (None, domes):
            return None
        seg = None
        for s in self.segments.get(code, []):
            if (s.start is None or mjd >= s.start) and (s.end is None or mjd < s.end):
                seg = s
        if seg is None:
            return None
        x = seg.x0 + seg.v * (mjd - MJD_2020) / 365.25
        terms = self.psd.get(code)
        if terms:
            enu = np.zeros(3)
            for kind, comp, t0, a, tau in terms:
                dt = (mjd - t0) / 365.25
                if dt <= 0:
                    continue
                enu[comp] += a * (1 - np.exp(-dt / tau)) if kind == "EXP" else a * np.log(1 + dt / tau)
            x = x + _enu_matrix(x).T @ enu
        return x
