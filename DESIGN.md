# IVSAcoMonitor — Design

Monitoring of IVS analysis-centre (AC) product quality, for the IVS Analysis Coordinator.

## Scope

- **Sessions:** R1, R4, VGOS VO from 2020-01-01. Session types are configuration
  (`config/session_types.yaml`), so Intensives (`eopi/`) and other 24h types can be added later
  without code changes.
- **ACs:** every AC that submits to `ivsproducts/eoxy/` and `ivsproducts/daily_sinex/`, plus the
  IVS combined solution, which is shown as a pseudo-AC called `IVS`.

## Data sources

| Source | Content | Used for |
|---|---|---|
| BKG data centre (primary), OPAR (fallback) — `ivsproducts/eoxy/` | per-AC EOP series, nutation as dX/dY (same convention as C04) | EOP vs C04 and vs IVS combined, EOP formal errors |
| same — `ivsproducts/eops/` | same series, nutation as dψ/dε | fallback only, for ACs without eoxy |
| same — `ivsproducts/daily_sinex/` | per-session, per-AC SINEX | baseline and station repeatability, position formal errors |
| IVS master files | session code, type, date, stations | session classification and filtering |
| IERS 20 C04 | reference EOP | EOP comparison |
| BKG/DGFI Combination Centre (ccivs.bkg.bund.de) | HTML statistics and plots only (e.g. `?uri=rapid/residuals/xpol`); no files | deep links from our pages; check that our AC − IVS numbers match theirs |

Access is anonymous over HTTPS/FTP. Downloads are incremental: each file's size and mtime are
kept in a manifest, and only new or changed files are fetched.

## Metrics (computed per session × AC unless noted)

1. **EOP vs C04:** Δxp, Δyp, ΔUT1, ΔdX, ΔdY (plus LOD and rates where given), with C04
   interpolated to the session epoch. Aggregates: mean, WRMS and outlier count over a filter
   window. The same comparison is also run against the IVS combined series.
2. **Baseline length repeatability:** baseline lengths and sigmas from each session's SINEX.
   Per baseline × AC, fit a linear trend and take the WRMS of the residuals (only baselines with
   at least N sessions). Plot WRMS vs length, fitted with `sqrt(a² + (b·L)²)`.
3. **Station position repeatability:** per station × AC, E/N/U residuals after removing a
   linear trend (with optional breaks from a discontinuity file); WRMS per component.
4. **Formal errors:** median and time series of the sigmas for EOP, station positions and
   baselines; also the WRMS/median-sigma ratio, which indicates whether the formal errors are
   realistic.
5. **Operational:** submission completeness (session × AC matrix) and latency (time from the
   database release to the AC file's appearance).

SINEX note: when an AC provides normal equations, the system solves them under minimal
no-net-translation/no-net-rotation (NNT/NNR) conditions. When it provides a solution with
constraints, the constraints are removed first. This makes positions comparable across ACs.

## Architecture

```
GitHub Actions (cron, daily)
  fetch    -> data/raw/        (cached between runs via actions/cache, not committed)
  parse    -> data/db.parquet  (tidy rows: session, type, date, ac, kind, key, value, sigma)
  metrics  -> site/data/*.json (compact, pre-aggregated per AC/type + per-session rows)
  deploy   -> GitHub Pages
```

- Backend: Python package `ivsmon/` with `fetch`, `parsers/{eops,sinex,master,c04}`,
  `metrics/{eop,baselines,stations,formal,ops}` and `export`.
- Frontend: static site (no build step needed), Plotly.js plus a small vanilla JS layer.
  Filtering (time range, session type, AC, station/baseline, parameter) runs in the browser on
  the JSON data. The selected filters are kept in the URL, so views can be shared by link.
- Repeatability depends on the selected time window. The site therefore gets the per-session
  residual inputs and recomputes WRMS in the browser. Linear trends are fitted once over the
  full span in the backend.

## Pages

1. **Overview:** latest sessions with a status per AC, the completeness matrix and the latest
   alerts (outliers above k·σ).
2. **EOP:** time series of differences (vs C04 or IVS), a statistics table and box plots per AC.
3. **Baselines:** WRMS vs length per AC, and a drill-down into one baseline's time series.
4. **Stations:** E/N/U WRMS per station × AC, and a drill-down time series.
5. **Formal errors:** trends, distributions and WRMS/σ ratios.

## Open points

- ccivs.bkg.bund.de has no machine-readable files. We compute AC − IVS-combined residuals
  ourselves from eoxy files (which also lets us filter by session type and time), and link to
  the matching ccivs `rapid/residuals/<param>` page. Their statistics are the target that the
  AC − IVS residuals must reproduce. Scraping their HTML: not planned (fragile).
- Station discontinuities file for the trend fits (ITRF2020 / VTRF discontinuity list).

## Milestones

1. Skeleton: package, config, CI, Pages deploy with placeholder data.
2. EOP pipeline (eops + C04 + master) and EOP page.
3. SINEX pipeline, then the baseline and station pages.
4. Formal errors, operational metrics, alerts.
