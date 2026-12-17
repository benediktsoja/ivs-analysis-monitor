# tools/

## Headless dashboard backtest and snapshots (`backtest.js`)

All dashboard statuses (cells with class `st-good` / `st-warn` / `st-bad`) are computed in the browser by
`site/dash.js` (with `stats.js` and the helpers of `app.js`). `backtest.js` does not repeat any rule: it serves
`site/` from a local static server, loads it in headless chromium (Playwright), sets the browser clock to the chosen
date, hands the page `data/*.json` **truncated at that date**, and reads every status cell of the dashboard tables
(24h: `dash-acs`, `dash-sta`, `dash-types`, `dash-ses`; Intensives: `idash-acs`, `idash-sta`, `idash-prog`, `idash-ses`)
for the 90-day window.

Setup: `cd tools && npm install && npx playwright install chromium` (or any environment where `require('playwright')`
works, e.g. `NODE_PATH=$(npm root -g)`). The site data must exist (`python -m ivsmon build` writes `site/data/`).

```
node tools/backtest.js --today --out snap.json                         # the data as they are
node tools/backtest.js --dates 2025-06-01,2025-09-01 --out bt.json      # chosen past dates
node tools/backtest.js --from 2026-06-17 --to 2026-12-16 --step 7 --out bt.json   # weekly series
```

Options: `--site site`, `--data site/data`, `--range 90` (recent window in days), the publication lags
`--lag-c04 25 --lag-comb 21 --lag-sinex 14 --lag-reports 20 --lag-int 3 --lag-int-ref 3` (days; defaults are those of the
October 2026 calibration in DESIGN.md: C04 and finals references 25 d, combination protocols and EOP of the combination
21 d, SINEX / station data 14 d, analysis reports 20 d, Intensives 3 d), `--no-int` (24h dashboard only).
A past date cuts `eop.json`, `ops.json`, `eopi.json` and `trf*.json` at `date - lag` per source (the master schedule and
Intensive latency records at the date itself); `--today` uses the files unchanged. Speed: about 4 s per date after the
JSON files are read (once), i.e. a weekly two-year backfill (105 dates) takes about 7 minutes.

Output: `{"meta": {...}, "snapshots": {"YYYY-MM-DD": [{"table", "row", "column", "status", "text"}, ...]}}`; `status` is
`good|warn|bad|none|na`. `column` is the header (group header / column header); the `Status` column is the row's overall status.

### Flag rates per rule

```
python3 - <<'PY'
import json, collections
d = json.load(open("bt.json"))["snapshots"]
n = collections.Counter(); bad = collections.Counter(); warn = collections.Counter()
for cells in d.values():
    for c in cells:
        k = (c["table"], c["column"]); n[k] += 1
        bad[k] += c["status"] == "bad"; warn[k] += c["status"] == "warn"
for k in sorted(n):
    print(f"{k[0]:11s} {k[1]:40s} check {100*warn[k]/n[k]:5.1f} %  problem {100*bad[k]/n[k]:5.1f} %  (n={n[k]})")
PY
```

Compare with the table in DESIGN.md "Dashboard calibration" (target about 3 % check / 1 % problem per rule on normal data).
Cells of the session tables (`dash-ses`, `idash-ses`) are listed but depend on which sessions are shown.

## Alert history (Alerts tab)

`python -m ivsmon.alerts add --history data/alerts/alerts-history.json --snapshot snap.json` merges the problem cells
(`status: bad`, session tables excluded) of the snapshots into the history file, which the Alerts tab reads
(`site/data/alerts-history.json`). The daily workflow does this after the build with `--today` and persists the file in the
Actions cache (`data/alerts`), falling back to the copy on the deployed site. One-off backfill of half a year at weekly
steps: start the workflow manually with "backfill_alerts", or locally

```
node tools/backtest.js --from 2026-06-17 --to 2026-12-16 --step 7 --out data/alerts/backfill.json
python -m ivsmon.alerts add --history data/alerts/alerts-history.json --snapshot data/alerts/backfill.json --copy-to site/data/alerts-history.json
```
