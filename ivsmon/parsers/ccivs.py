"""Readers for products of the IVS Combination Centre (ccivs.bkg.bund.de).

- residual CSVs  data/<RAPID|VGOS>/RESIDUALS/plotly_<AC>.[c04.]<param>
- session combination protocols  data/newspaper/reports/mail/mail_<yyyymmdd>-<session>.txt
- the protocol archive page (session, protocol URL, creation date)
- the timeliness page (arrival date of each AC's SINEX at the data centre)
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field
from datetime import date, datetime
from pathlib import Path

# ccivs parameter names <-> ours
CCIVS_PARAMS = {"xpol": "xpol", "ypol": "ypol", "dut1": "ut1", "dX": "dx", "dY": "dy"}


@dataclass
class Residual:
    session: str
    mjd: float
    value: float  # AC minus reference, display unit (µas / µs)
    sigma: float  # residual sigma (AC and reference in quadrature)


def read_residual_csv(path: Path | str) -> list[Residual]:
    """plotly_<AC>.[c04.]<param>: ``MJD;date;year;residuals;sigma;session;...``.

    ccivs stores reference minus AC; the sign is flipped here to AC minus reference.
    """
    out = []
    for line in Path(path).read_text(encoding="utf-8", errors="replace").splitlines()[1:]:
        f = line.split(";")
        if len(f) < 6 or not f[5].strip():
            continue
        try:
            out.append(Residual(f[5].strip().lower(), float(f[0]), -float(f[3]), float(f[4])))
        except ValueError:
            continue
    return out


@dataclass
class AcContribution:
    status: str                    # "passed" | "no contribution"
    snx: str = ""
    weight: float | None = None    # final weighting factor in the combination
    n_obs: int | None = None
    variance_factor: float | None = None
    scale_ppb: float | None = None
    scale_sigma_ppb: float | None = None


@dataclass
class Protocol:
    session: str
    date: date
    created: datetime | None
    acs: dict[str, AcContribution] = field(default_factory=dict)
    combi_n_obs: int | None = None


_NUM = r"([-+]?\d*\.?\d+(?:[EeDd][-+]?\d+)?)"


def _float(s: str) -> float:
    return float(s.replace("D", "E").replace("d", "e"))


def parse_protocol(text: str) -> Protocol:
    lines = text.splitlines()
    m = re.match(r"\s*(\d{8})-(\S+)\s+Combination report(?:\s+\(created\s+([\dT:-]+)\))?", lines[0])
    if not m:
        raise ValueError("not a ccivs combination protocol")
    proto = Protocol(
        session=m.group(2).lower(),
        date=datetime.strptime(m.group(1), "%Y%m%d").date(),
        created=datetime.fromisoformat(m.group(3)) if m.group(3) else None,
    )
    for line in lines:
        c = re.match(r"([A-Z]{3})\s+(\S+\.snx)\s+(passed|no contribution)\s*$", line)
        if c:
            proto.acs[c.group(1)] = AcContribution(status=c.group(3), snx=c.group(2))
            continue
        w = re.match(r"final weighting factor for\s+([A-Z]{3})\s*=\s*" + _NUM, line)
        if w:
            proto.acs.setdefault(w.group(1), AcContribution(status="unlisted")).weight = _float(w.group(2))

    # Per-AC blocks: a line with the AC code alone, then statistics and scale lines.
    current = None
    for line in lines:
        s = line.strip()
        if re.fullmatch(r"[A-Z]{3}|COMBI", s):
            current = s
            continue
        if current is None:
            continue
        target = proto.acs.get(current)
        if (m := re.match(r"NUMBER OF OBSERVATIONS\s+" + _NUM, s)):
            n = int(round(_float(m.group(1))))
            if current == "COMBI":
                proto.combi_n_obs = n
            elif target:
                target.n_obs = n
        elif target and (m := re.match(r"VARIANCE FACTOR\s+" + _NUM, s)):
            target.variance_factor = _float(m.group(1))
        elif target and (m := re.match(r"Scale:\s+" + _NUM + r"\s+\[ppb\]", s)):
            target.scale_ppb = _float(m.group(1))
        elif target and (m := re.match(r"Scale_s:\s+" + _NUM + r"\s+\[ppb\]", s)):
            target.scale_sigma_ppb = _float(m.group(1))
    return proto


_ARCHIVE_ROW = re.compile(
    r"href=(\S+?/mail/mail_(\d{8})-([a-z0-9]+)\.txt)>.*?<td>\s*([A-Z][a-z]+ \d{1,2} \d{4})\s*</td>",
    re.S,
)


def parse_archive(page: str) -> list[tuple[str, str, date]]:
    """(protocol URL, session code, creation date) for every protocol on the archive page."""
    out = []
    for url, _, session, created in _ARCHIVE_ROW.findall(page):
        out.append((url, session, datetime.strptime(created, "%B %d %Y").date()))
    return out


def parse_timeliness(page: str) -> list[tuple[str, str, date]]:
    """(AC column name, session code, arrival date) from the timeliness table.

    The first arrival per AC and session is the one that counts; later rows are
    resubmissions. Column names are as printed (e.g. "ASI/CGS", "DGFI-TUM", "COMBI").
    """
    table = page[page.find('id="timeliness"'):]
    head = re.search(r"<thead>(.*?)</thead>", table, re.S)
    if not head:
        raise ValueError("timeliness table not found")
    cols = [re.sub(r"<br>|\s+", "", html.unescape(c)) for c in re.findall(r"<th>(.*?)</th>", head.group(1), re.S)][1:]
    out = []
    for row in re.findall(r"<tr><th>(\d{4} [A-Z][a-z]{2} \d{1,2})</th>(.*?)</tr>", table, re.S):
        day = datetime.strptime(row[0], "%Y %b %d").date()
        for col, cell in zip(cols, re.findall(r"<td>(.*?)</td>", row[1], re.S)):
            for session in re.findall(r">\s*([a-z0-9]{4,8})\s*<", cell, re.I):
                out.append((col, session.lower(), day))
    return out
