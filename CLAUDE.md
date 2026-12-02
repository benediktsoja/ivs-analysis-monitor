# IVS Analysis Monitor

Monitoring website for IVS analysis-centre products (see README.md and DESIGN.md).

## Workflow

- The owner wants every finished change merged into `main` without asking: commit on the
  working branch, run `pytest`, then push the branch and fast-forward/merge it into `main`.
  Pushing `main` deploys the site (GitHub Pages via `.github/workflows/update.yml`); a push
  rebuilds from cached data (~1 min), new products are fetched by the daily/manual runs.
- Site: https://benediktsoja.github.io/ivs-analysis-monitor/

## Checks before pushing

- `pytest` (includes regression tests that reproduce published ccivs statistics).
- For site changes: `python -m ivsmon build` (or `demo`), serve `site/` and look at the views
  (24h: `#dash`, `#eop`, `#bl`, `#sta`, `#ops`; Intensives: `#idash`, `#int`, `#iops`) in light and dark mode.

## Notes

- ccivs.bkg.bund.de resets connections under fast requests; keep the `delay` settings in
  `config/monitor.yaml`. A full first fetch takes ~45 min.
- Dashboard thresholds (`site/dash.js`) were set from a backtest (each rule ~3 % check / ~1 % problem
  on normal data; see DESIGN.md "Dashboard calibration"); re-check that rate when changing them.
- External EOP references (C04, USNO finals2000A) and the AC Intensive series are re-checked on
  every fetch (conditional GET), i.e. daily by the scheduled run; a push build uses the cached copies.
- Statistic definitions must stay identical in `ivsmon/stats.py` and `site/stats.js`.
- A new ITRF release is one more `itrf*` source in `config/monitor.yaml` (HTTP `files` or an `ftp` directory with a
  name `pattern`); the site's ITRF dropdown follows `data/itrf.json`. Run `pytest` (includes the FTP mirror and build tests).
