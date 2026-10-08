"""Incremental, polite mirror of remote product files.

A source (config/monitor.yaml) lists its files in one of three ways:

- ``index`` + ``pattern``: files linked from a page (directory index or ccivs results page)
- ``files``: explicit URLs, or ``{url, name}`` to choose the local file name
- ``template`` + ``expand``: URL template expanded over the product of the given lists

``years_from`` adds ``{year}`` to a template, from that year to the current one.
With ``latest_per`` (a regex whose first group is the series key, e.g. the AC prefix of
``usn2025b.eopi.gz``) an index source keeps only the newest file name per key.

Each file is fetched with a conditional GET (If-Modified-Since), so unchanged files cost one
request and no transfer. ``refresh_days`` limits re-checks to files whose name carries a date
(yyyymmdd) within that many days; older files are taken as final once downloaded.
``delay`` (seconds between requests) keeps us under the servers' rate limits: ccivs resets
connections when requests come too fast.
"""

from __future__ import annotations

import itertools
import json
import logging
import re
import time
from datetime import date, datetime
from pathlib import Path
from urllib.parse import unquote, urljoin

import requests

log = logging.getLogger(__name__)

HREF = re.compile(r"""href=["']?([^"' >?#]+)""", re.I)
USER_AGENT = "IVS Analysis Monitor (+https://github.com/benediktsoja/ivs-analysis-monitor)"


class _Client:
    def __init__(self, delay: float):
        self.delay = delay
        self.session = requests.Session()
        self.session.headers["User-Agent"] = USER_AGENT
        self._last = 0.0

    def get(self, url: str, headers=None, retries: int = 5) -> requests.Response:
        for attempt in range(retries):
            wait = self._last + self.delay - time.monotonic()
            if wait > 0:
                time.sleep(wait)
            try:
                resp = self.session.get(url, headers=headers, timeout=120)
                self._last = time.monotonic()
                if resp.status_code in (200, 304, 404):
                    return resp
                resp.raise_for_status()
            except requests.RequestException:
                self._last = time.monotonic()
                if attempt == retries - 1:
                    raise
                time.sleep(2 ** (attempt + 1))
        raise AssertionError("unreachable")


def _links(client: _Client, page: str, pattern: str) -> list[tuple[str, str]]:
    resp = client.get(page)
    resp.raise_for_status()
    rx = re.compile(pattern)
    urls = {urljoin(page, h) for h in HREF.findall(resp.text) if not h.endswith("/") and rx.search(h)}
    return [(u, unquote(u.rsplit("/", 1)[-1])) for u in sorted(urls)]


def targets(src: dict, client: _Client | None = None) -> list[tuple[str, str]]:
    """(url, local name) pairs of a source."""
    out = []
    for f in src.get("files", []):
        out.append((f["url"], f["name"]) if isinstance(f, dict) else (f, unquote(f.rsplit("/", 1)[-1])))
    if "template" in src:
        expand = dict(src.get("expand") or {})
        if "years_from" in src:  # {year}: from years_from to the current year
            expand["year"] = list(range(int(src["years_from"]), date.today().year + 1))
        keys = list(expand)
        for combo in itertools.product(*(expand[k] for k in keys)):
            url = src["template"].format(**dict(zip(keys, combo)))
            name = unquote(url.rstrip("/").rsplit("/", 1)[-1])
            out.append((url, name + ".html" if url.endswith("/") else name))
    if "index" in src:
        links = _links(client, src["index"], src["pattern"])
        if "latest_per" in src:
            # Versioned series (usn2025a, usn2025b, ...): only the newest file per key.
            rx, newest = re.compile(src["latest_per"]), {}
            for url, fname in links:
                m = rx.search(fname)
                key = m.group(1) if m else fname
                if key not in newest or fname > newest[key][1]:
                    newest[key] = (url, fname)
            links = sorted(newest.values(), key=lambda t: t[1])
        out += links
    return out


def _is_final(name: str, refresh_days: int | None) -> bool:
    if refresh_days is None:
        return False
    m = re.search(r"(20\d{6})", name)
    if not m:
        return False
    return (date.today() - datetime.strptime(m.group(1), "%Y%m%d").date()).days > refresh_days


def mirror(name: str, src: dict, dest: Path) -> list[Path]:
    """Download new or changed files of source `src` into dest/name. Returns changed files."""
    target = dest / name
    target.mkdir(parents=True, exist_ok=True)
    manifest_path = target / ".manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    client = _Client(float(src.get("delay", 0.0)))
    min_date = str(src.get("min_date", "")).replace("-", "")

    changed, missing = [], 0
    try:
        for url, fname in targets(src, client):
            m = re.search(r"(20\d{6})", fname)
            if min_date and m and m.group(1) < min_date:
                continue
            local = target / fname
            if local.exists() and _is_final(fname, src.get("refresh_days")):
                continue
            headers = {}
            if local.exists() and manifest.get(fname):
                headers["If-Modified-Since"] = manifest[fname]
            resp = client.get(url, headers=headers)
            if resp.status_code == 304:
                continue
            if resp.status_code == 404:
                missing += 1
                continue
            local.write_bytes(resp.content)
            manifest[fname] = resp.headers.get("Last-Modified", "")
            changed.append(local)
            log.debug("%s: fetched %s", name, fname)
    finally:
        manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True))
    if missing:
        log.info("%s: %d listed files not found (404)", name, missing)
    return changed
