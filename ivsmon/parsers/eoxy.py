"""Reader for IVS EOP format 3.0 series (.eoxy: nutation as dX/dY).

Handles both full files (``%=IVS-EOP 3.0`` header, ``+DATA`` block) and the bare data
tables that ccivs publishes as individual AC series (no header). Columns are taken from the
``# epoch xPol ...`` header line when present, else the standard 3.0 column order.
Missing values are ``NA`` or ``NaN``; rows with epoch 0 are placeholders for sessions the AC
did not contribute to.
"""

from __future__ import annotations

import gzip
import re
from pathlib import Path

import numpy as np

from ..eop import EopRecord

STANDARD_COLUMNS = (
    "epoch xPol yPol dUT1 _dX_ _dY_ sig_xP sig_yP sig_UT sig__dX_ sig__dY_ wRMS "
    "cor_xPyP cor_xPUT cor_yPUT cor_dXdY nObs sess_ID Span xPolR yPolR LOD _dX_R _dY_R "
    "sig_xPR sig_yPR sig_LOD sig_dXR sig_dYR network"
).split()

# eoxy column -> (record parameter, factor to arcsec or seconds)
_PARAMS = {
    "xPol": ("xpol", "sig_xP", 1.0),
    "yPol": ("ypol", "sig_yP", 1.0),
    "dUT1": ("ut1", "sig_UT", 1.0),
    "_dX_": ("dx", "sig__dX_", 1e-3),
    "_dY_": ("dy", "sig__dY_", 1e-3),
}

_DATA_LINE = re.compile(r"^\s*\d+\.\d+\s")


def _open(path: Path) -> list[str]:
    raw = path.read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return raw.decode("latin-1").splitlines()


def _num(tok: str) -> float:
    try:
        return float(tok)
    except ValueError:  # NA, NaN, ----
        return float("nan")


def read(path: Path | str, ac: str) -> list[EopRecord]:
    path = Path(path)
    columns = list(STANDARD_COLUMNS)
    records = []
    for line in _open(path):
        stripped = line.strip()
        if stripped.startswith("#"):
            names = stripped.lstrip("#").split()
            if names and names[0] == "epoch" and "sess_ID" in names:
                columns = names
            continue
        if not _DATA_LINE.match(line):
            continue
        tok = line.split()
        if len(tok) < columns.index("sess_ID") + 1:
            continue
        row = dict(zip(columns, tok))
        mjd = _num(row["epoch"])
        if not mjd > 0:
            continue
        values, sigmas = {}, {}
        for col, (param, sig_col, factor) in _PARAMS.items():
            v = _num(row.get(col, "nan"))
            if np.isfinite(v):
                values[param] = v * factor
                sigmas[param] = _num(row.get(sig_col, "nan")) * factor
        if values:
            records.append(EopRecord(ac, row["sess_ID"].lower(), mjd, values, sigmas))
    return records


def ac_from_filename(name: str) -> str:
    """'dgfi25r1X.eoxy' -> 'dgfi', 'ivs2025a.eoxy' -> 'ivs', 'asi2025a.eoxy.gz' -> 'asi'."""
    m = re.match(r"([a-z]+)", Path(name).name.lower())
    return m.group(1) if m else Path(name).stem.lower()
