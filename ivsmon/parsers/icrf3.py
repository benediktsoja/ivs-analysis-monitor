"""ICRF3 S/X catalogue (Charlot et al. 2020; iers.obspm.fr/icrs-pc/icrf/icrf3sx.txt): IERS name -> (RA, dec) [rad], epoch 2015.0."""
from __future__ import annotations

import math
import re
from pathlib import Path

_ROW = re.compile(r"^ICRF\s+(J\S+)\s+(\S+)\s+(?:\S\s+)?(\d+)\s+(\d+)\s+([\d.]+)\s+([+-]?)(\d+)\s+(\d+)\s+([\d.]+)")


def read(path: Path) -> dict[str, tuple[float, float]]:
    out: dict[str, tuple[float, float]] = {}
    for line in Path(path).read_text(errors="replace").splitlines():
        m = _ROW.match(line)
        if not m:
            continue
        ra = (int(m[3]) + int(m[4]) / 60 + float(m[5]) / 3600) * 15
        dec = (int(m[7]) + int(m[8]) / 60 + float(m[9]) / 3600) * (-1 if m[6] == "-" else 1)
        pos = (math.radians(ra), math.radians(dec))
        out[m[2]] = pos  # IERS designation, the key between the AC files
        out[m[1]] = pos  # ICRF designation
    return out
