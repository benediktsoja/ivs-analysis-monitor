from ivsmon import config, latency

HTML = """<tr><td><a href="20261006-i26279_bkg2025b.sni.gz">20261006-i26279_bkg2025b.sni.gz</a></td><td align="right">2026-10-07 10:36  </td></tr>
<tr><td><a href="20261008-ii6281_bkg2025b.sni.gz">20261008-ii6281_bkg2025b.sni.gz</a></td><td align="right">2026-01-09 18:18  </td></tr>
<tr><td><a href="/vlbi/ivsproducts/">Parent Directory</a></td><td>&nbsp;</td></tr>
"""


def test_listing_paris_time_to_utc():
    rows = dict(latency.listing(HTML))
    # 2026-10-07 10:36 CEST = 08:36 UTC; MJD 61320 = 2026-10-07
    assert rows["20261006-i26279_bkg2025b.sni.gz"] == round(61320 + (8 * 60 + 36) / 1440, 4)
    # winter time: CET = UTC+1
    assert rows["20261008-ii6281_bkg2025b.sni.gz"] == round(61049 + (17 * 60 + 18) / 1440, 4)
    assert len(rows) == 2


def test_payload_filters(tmp_path):
    d = tmp_path / "opar_latency"
    d.mkdir()
    (d / "int_sinex_bkg2025b.html").write_text(HTML)
    bulk = "".join(f'<a href="20260101-i2600{k}.tgz">x</a> 2026-07-22 20:19\n' for k in range(9))
    (d / "vgosdb_2026.html").write_text(bulk + '<a href="20261006-i26279.tgz">x</a> 2026-10-07 01:05\n')
    ends = {"i26279": 61319.8, "ii6281": 61321.8, **{f"i2600{k}": 61040.8 for k in range(9)}}
    p = latency.payload(config.load(), tmp_path, ends)
    assert set(p["db"]) == {"i26279"}            # bulk re-upload dropped
    assert set(p["sinex"]["bkg"]) == {"i26279"}  # ii6281 time before the session: dropped
