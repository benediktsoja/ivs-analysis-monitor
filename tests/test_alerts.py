from ivsmon import alerts


def cell(table, row, column, status, text="x"):
    return {"table": table, "row": row, "column": column, "status": status, "text": text}


def test_problems_only_bad_and_no_session_tables():
    cells = [cell("dash-acs", "AUS", "Status", "bad", "problem"), cell("dash-acs", "AUS", "Delivery", "bad", "0/26"),
             cell("dash-acs", "ASI", "Status", "warn"), cell("dash-ses", "R1", "Status", "bad")]
    assert alerts.problems(cells) == {"dash-acs|AUS": ["Delivery: 0/26"]}


def test_merge_replaces_same_date_and_sorts(tmp_path):
    h = alerts.load(tmp_path / "missing.json")
    assert h["snapshots"] == []
    alerts.merge(h, {"2026-02-01": [cell("dash-acs", "A", "Status", "bad")], "2026-01-01": []})
    alerts.merge(h, {"2026-02-01": []})
    assert [s["date"] for s in h["snapshots"]] == ["2026-01-01", "2026-02-01"]
    assert h["snapshots"][1]["bad"] == {}
    alerts.save(h, tmp_path / "h.json")
    assert alerts.load(tmp_path / "h.json") == h


def test_stopped_ac_stays_a_problem():
    cells = [
        {"table": "dash-acs", "row": "OPA", "column": "Delivery", "status": "none", "text": "none"},
        {"table": "dash-acs", "row": "OPA", "column": "x pole", "status": "none", "text": "stopped 2025-12"},
        {"table": "dash-acs", "row": "OPA", "column": "Stations Up", "status": "good", "text": "14.6 mm ×1.13"},
        {"table": "dash-sta", "row": "X", "column": "Up", "status": "none", "text": "none"},  # not an AC table
        {"table": "dash-acs", "row": "ACo", "column": "Delivery", "status": "none", "text": "–"},
    ]
    assert alerts.problems(cells) == {"dash-acs|OPA": ["Delivery: none", "x pole: stopped 2025-12"]}


def test_problem_detail_drops_status_and_repeated_stops():
    cells = [cell("dash-acs", "OPA", "Status", "none", "none"), cell("dash-acs", "OPA", "Delivery", "none", "none since 2025-12"),
             cell("dash-acs", "OPA", "UT1 vs C04", "none", "stopped 2025-12"), cell("dash-acs", "OPA", "x pole vs C04", "none", "none since 2025-12"),
             cell("dash-acs", "OPA", "Baselines", "bad", "x2.1")]
    assert alerts.problems(cells) == {"dash-acs|OPA": ["Delivery: none since 2025-12", "Baselines: x2.1"]}
