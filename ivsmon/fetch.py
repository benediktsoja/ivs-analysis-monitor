"""Incremental mirror of remote product directories (HTTP index pages)."""

from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path
from urllib.parse import urljoin, unquote

import requests

log = logging.getLogger(__name__)

HREF = re.compile(r'href="([^"?#]+)"', re.I)
USER_AGENT = "IVSAcoMonitor (+https://github.com/benediktsoja/IVSACoMonitor)"


def list_directory(session: requests.Session, url: str, pattern: str) -> list[str]:
    """File names in an HTML directory listing that match `pattern`."""
    resp = session.get(url, timeout=60)
    resp.raise_for_status()
    rx = re.compile(pattern)
    names = {unquote(h.rsplit("/", 1)[-1]) for h in HREF.findall(resp.text) if not h.endswith("/")}
    return sorted(n for n in names if rx.search(n))


def _get(session: requests.Session, url: str, retries: int = 3) -> requests.Response:
    for attempt in range(retries):
        try:
            resp = session.get(url, timeout=120)
            resp.raise_for_status()
            return resp
        except requests.RequestException:
            if attempt == retries - 1:
                raise
            time.sleep(2 ** (attempt + 1))
    raise AssertionError("unreachable")


def mirror(name: str, url: str, pattern: str, dest: Path) -> list[Path]:
    """Download new or changed files from `url` into dest/name. Returns the changed files.

    A file counts as changed when its Last-Modified/Content-Length differ from the
    manifest. Files are checked with HEAD first so unchanged files cost one small request.
    """
    target = dest / name
    target.mkdir(parents=True, exist_ok=True)
    manifest_path = target / ".manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}

    changed = []
    with requests.Session() as s:
        s.headers["User-Agent"] = USER_AGENT
        for fname in list_directory(s, url, pattern):
            furl = urljoin(url, fname)
            head = s.head(furl, timeout=60, allow_redirects=True)
            stamp = f"{head.headers.get('Last-Modified', '')}|{head.headers.get('Content-Length', '')}"
            local = target / fname
            if manifest.get(fname) == stamp and local.exists():
                continue
            local.write_bytes(_get(s, furl).content)
            manifest[fname] = stamp
            changed.append(local)
            log.info("%s: fetched %s", name, fname)

    manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True))
    return changed
