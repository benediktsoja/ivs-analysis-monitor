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
import zlib
from datetime import date, datetime
from email.utils import parsedate_to_datetime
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
                # client errors are answers, not outages: no retries (429 = too fast: retry)
                if resp.status_code < 500 and resp.status_code != 429:
                    return resp
                resp.raise_for_status()
            except requests.RequestException:
                self._last = time.monotonic()
                if attempt == retries - 1:
                    raise
                time.sleep(2 ** (attempt + 1))
        raise AssertionError("unreachable")


def _safe_name(name: str) -> str | None:
    """Local file name, or None if it could leave the target directory."""
    if not name or "/" in name or "\\" in name or name.startswith(".") or "\0" in name:
        return None
    return name


def _links(client: _Client, page: str, pattern: str) -> list[tuple[str, str]]:
    resp = client.get(page)
    resp.raise_for_status()
    rx = re.compile(pattern)
    urls = {urljoin(page, h) for h in HREF.findall(resp.text) if not h.endswith("/") and rx.search(h)}
    out = [(u, _safe_name(unquote(u.rsplit("/", 1)[-1]))) for u in sorted(urls)]
    return [(u, n) for u, n in out if n]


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
        if not links:  # a changed page layout or an error page with status 200: not "no files"
            raise RuntimeError(f"no link of {src['index']} matches the pattern")
        if "latest_per" in src:
            # Versioned series (usn2025a, usn2025b, ...): only the newest file per key.
            rx, newest = re.compile(src["latest_per"]), {}
            for url, fname in links:
                m = rx.search(fname)
                key = m.group(1) if m else fname
                if key not in newest or version_key(fname) > version_key(newest[key][1]):
                    newest[key] = (url, fname)
            links = sorted(newest.values(), key=lambda t: t[1])
        out += links
    return out


RECHECK_DAYS = 30  # final files are still re-checked once in this many days (late revisions)


def version_key(name: str) -> tuple:
    """Sort key of versioned series names: the year in the name first (gsi2026a is newer than the
    old gsiint2d, which a plain name comparison would rank the other way round), then the name."""
    m = re.search(r"(?<!\d)(\d{4})(?!\d)", name)
    if m:
        return (int(m.group(1)), name)
    m = re.match(r"[a-z]+(\d{2})(?!\d)", name.lower())  # two-digit year after the AC prefix (asi25r1X)
    return (2000 + int(m.group(1)) if m else 0, name)


def _http_date(value: str) -> datetime | None:
    try:
        return parsedate_to_datetime(value) if value and "|" not in value else None
    except (TypeError, ValueError):
        return None


def _is_final(name: str, refresh_days: int | None, last_modified: str = "") -> bool:
    """Not re-checked today: the date in the name and the file's last change are both older than
    refresh_days. Each final file is still re-checked once every RECHECK_DAYS days (spread over
    the days by name), so revisions published long after the session are found."""
    if refresh_days is None:
        return False
    m = re.search(r"(20\d{6})", name)
    if not m:
        return False
    today = date.today()
    if (today - datetime.strptime(m.group(1), "%Y%m%d").date()).days <= refresh_days:
        return False
    lm = _http_date(last_modified)
    if lm and (today - lm.date()).days <= refresh_days:
        return False
    return zlib.crc32(name.encode()) % RECHECK_DAYS != today.toordinal() % RECHECK_DAYS


def _looks_wrong(fname: str, content: bytes) -> bool:
    """Empty body, or an HTML (error) page where a data file is expected."""
    if not content.strip():
        return True
    if fname.lower().endswith((".html", ".htm", ".php")):
        return False
    head = content[:512].lstrip().lower()
    return head.startswith((b"<!doctype html", b"<html"))


def mirror_ftp(name: str, src: dict, target: Path) -> list[Path]:
    """Files of an FTP directory (`ftp`) whose names match `pattern`; re-downloaded when the
    modification time (MDTM) or the size changed. A bad file is reported and skipped (as in the
    HTTP mirror), the manifest is saved whatever happens, and a pattern that matches nothing is logged."""
    import ftplib
    from urllib.parse import urlparse

    u = urlparse(src["ftp"])
    rx = re.compile(src["pattern"])
    delay = float(src.get("delay", 0.0))
    manifest_path = target / ".manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    changed, errors, wanted = [], [], []
    try:
        with ftplib.FTP(u.hostname, timeout=120) as ftp:
            ftp.login()
            ftp.cwd(u.path or "/")
            names = sorted({n.rsplit("/", 1)[-1] for n in ftp.nlst()})  # some servers list full paths
            wanted = [n for n in names if rx.search(n) and _safe_name(n)]
            if not wanted:
                log.warning("%s: no file of %s matches the pattern (%d names listed)", name, src["ftp"], len(names))
            for fname in wanted:
                local = target / fname
                tmp = local.with_name(local.name + ".part")
                try:
                    try:
                        stamp = f"{ftp.voidcmd('MDTM ' + fname)[4:].strip()} {ftp.size(fname)}"
                    except ftplib.error_perm:
                        stamp = ""  # no MDTM/SIZE on this server: such files are fetched again every run
                    if local.exists() and stamp and manifest.get(fname) == stamp:
                        continue
                    time.sleep(delay)
                    with open(tmp, "wb") as fh:
                        ftp.retrbinary("RETR " + fname, fh.write)
                    if _looks_wrong(fname, tmp.read_bytes()):
                        raise RuntimeError("empty or an HTML page")
                    tmp.replace(local)  # atomic: an interrupted run never leaves half a file
                    manifest[fname] = stamp
                    changed.append(local)
                except (*ftplib.all_errors, RuntimeError) as exc:
                    errors.append(f"{fname}: {exc}")
                    if isinstance(exc, (OSError, EOFError)) and not isinstance(exc, ftplib.Error):
                        break  # the connection is gone: the rest would fail the same way
                finally:
                    tmp.unlink(missing_ok=True)
    finally:
        manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True))
    if errors:
        log.warning("%s: %d files not fetched: %s", name, len(errors), "; ".join(errors[:5]))
        if len(errors) >= len(wanted):  # nothing worked at all
            raise RuntimeError(f"all {len(errors)} files failed")
    return changed


def mirror(name: str, src: dict, dest: Path) -> list[Path]:
    """Download new or changed files of source `src` into dest/name. Returns changed files."""
    target = dest / name
    target.mkdir(parents=True, exist_ok=True)
    if "ftp" in src:
        return mirror_ftp(name, src, target)
    manifest_path = target / ".manifest.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    client = _Client(float(src.get("delay", 0.0)))
    min_date = str(src.get("min_date", "")).replace("-", "")

    changed, missing, errors, down, n_targets = [], 0, [], 0, 0
    try:
        for url, fname in targets(src, client):
            n_targets += 1
            if not _safe_name(fname):
                continue
            m = re.search(r"(20\d{6})", fname)
            if min_date and m and m.group(1) < min_date:
                continue
            local = target / fname
            if local.exists() and _is_final(fname, src.get("refresh_days"), manifest.get(fname, "")):
                continue
            headers = {}
            if local.exists() and _http_date(manifest.get(fname, "")):
                headers["If-Modified-Since"] = manifest[fname]
            try:  # one bad file must not stop the source
                resp = client.get(url, headers=headers)
                down = 0
            except requests.RequestException as exc:
                errors.append(f"{fname}: {exc}")
                down += 1
                if down >= 3:  # the host is down: the remaining files would take ~10 min each to fail
                    errors.append("source aborted after 3 consecutive connection failures")
                    break
                continue
            if resp.status_code == 304:
                continue
            if resp.status_code == 404:
                missing += 1
                continue
            shrunk = (fname.lower().endswith((".html", ".htm")) and local.exists()
                      and len(resp.content) < 0.5 * local.stat().st_size)  # error / maintenance page
            if resp.status_code != 200 or _looks_wrong(fname, resp.content) or shrunk:
                errors.append(f"{fname}: HTTP {resp.status_code}" + (" (empty, an HTML page or much smaller than before)" if resp.status_code == 200 else ""))
                continue
            tmp = local.with_name(local.name + ".part")
            tmp.write_bytes(resp.content)
            tmp.replace(local)  # atomic: an interrupted run never leaves half a file
            manifest[fname] = resp.headers.get("Last-Modified", "")
            changed.append(local)
            log.debug("%s: fetched %s", name, fname)
    finally:
        manifest_path.write_text(json.dumps(manifest, indent=1, sort_keys=True))
    if missing:
        log.info("%s: %d listed files not found (404)", name, missing)
    if errors:
        log.warning("%s: %d files not fetched: %s", name, len(errors), "; ".join(errors[:5]))
        if not changed and (len(errors) >= 3 or len(errors) >= n_targets):  # one-file sources too
            raise RuntimeError(f"{len(errors)} files failed")
    return changed
