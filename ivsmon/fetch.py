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

HREF = re.compile(r"""href=["']?([^"' >?#]+)""", re.I)
USER_AGENT = "IVSAcoMonitor (+https://github.com/benediktsoja/IVSACoMonitor)"


def list_links(session: requests.Session, page: str, pattern: str) -> list[str]:
    """Absolute URLs of the files linked from `page` whose link matches `pattern`.

    `page` can be an HTML directory index or any page that links the files (ccivs blocks
    directory listings but links every product from its results pages).
    """
    resp = session.get(page, timeout=60)
    resp.raise_for_status()
    rx = re.compile(pattern)
    urls = {urljoin(page, h) for h in HREF.findall(resp.text) if not h.endswith("/") and rx.search(h)}
    return sorted(urls)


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


def mirror(name: str, src: dict, dest: Path) -> list[Path]:
    """Download new or changed files of source `src` into dest/name. Returns changed files.

    `src` has either `index` + `pattern` (files linked from a page) or `files` (URLs).
    A file counts as changed when its Last-Modified/Content-Length differ from the
    manifest; unchanged files cost one HEAD request.
    """
    target = dest / name
    target.mkdir(parents=True, exist_ok=True)
    manifest_path = target / ".manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}

    changed = []
    with requests.Session() as s:
        s.headers["User-Agent"] = USER_AGENT
        urls = list(src.get("files", []))
        if "index" in src:
            urls += list_links(s, src["index"], src["pattern"])
        for furl in urls:
            fname = unquote(furl.rsplit("/", 1)[-1])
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
