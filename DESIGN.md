# IVSAcoMonitor — Design

Monitoring of IVS analysis-centre (AC) product quality, for the IVS Analysis Coordinator.

## Scope

- **Sessions:** R1, R4, VGOS VO from 2020-01-01. Session types are configuration
  (`config/session_types.yaml`), so Intensives (`eopi/`) and other 24h types can be added later
  without code changes.
- **ACs:** every AC that submits to `ivsproducts/eoxy/` and `ivsproducts/daily_sinex/`, plus the
  IVS combined solution, which is shown as a pseudo-AC called `IVS`.

## Data sources

Checked against the live servers on 2026-10-08.

| Source | Content | Used for | Status |
|---|---|---|---|
| ccivs `index.php?uri=results/rapid` → `data/RAPID/COMBI/ivs2025a.eoxy`, `data/RAPID/INDIVIDUAL/<ac>25r1X.eoxy` | combined and per-AC rapid EOP series (R1/R4 since 2002). The per-AC series are computed by the Combination Centre from the AC normal equations, on common a priori values and epochs | AC − IVS and AC − C04 for R1/R4 | **done** |
| IERS 20 C04 `hpiers.obspm.fr/iers/eop/eopc04/eopc04.1962-now` | reference EOP | AC − C04 | **done** |
| ccivs `data/VGOS/RESIDUALS/plotly_<AC>.<param>` | VGOS (VO) AC − combined residuals with sigma, CSV (only about the last 2 years; sign is COMBI − AC) | VO vs IVS | next |
| OPAR `vlbi/ivsproducts/eops/<ac>YYYYa.eoxy.gz` | eoxy files as submitted by each AC, all session types incl. VO, with the AC's own formal errors | VO vs C04; formal errors as reported by the ACs | next |
| ccivs `data/newspaper/reports/mail/mail_<date>-<session>.txt` | per-session combination protocol: AC passed / no contribution, weighting factor, variance factor, scale (ppb) | completeness, AC weights, scale monitoring | next |
| ccivs `index.php?uri=timeliness` | date each AC solution arrived at the data centre | latency | next |
| OPAR `vlbi/ivsproducts/daily_sinex/` | per-session SINEX per AC | baseline and station repeatability | SINEX milestone |
| ivscc `sessions/<year>/` | master schedule (session type, stations) | session metadata | as needed |

Not reachable: BKG data centre (`ivs.bkg.bund.de`, connection reset). ccivs rejects plain
directory listings, so files are found from the links on its results pages.

## Metrics (computed per session × AC unless noted)

Statistics follow the ccivs definitions exactly (reproduced to 0.01 µas, see
`tests/test_ccivs.py`): weights 1/(σ²_AC + σ²_ref), offset = weighted mean,
σ = WRMS/√(N−1), RMS = unweighted RMS about the offset, WRMS = weighted RMS about the offset.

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

- The formal errors in the ccivs per-AC series come from the Combination Centre's
  re-solution of each AC's normal equations, not from the AC's own files (e.g. UAV x-pole
  median ≈ 1.2 mas). The formal-error metric should also use the AC-submitted eoxy (OPAR).
- Station discontinuities file for the trend fits (ITRF2020 / VTRF discontinuity list).

## Milestones

1. Skeleton: package, config, CI, Pages deploy with placeholder data.
2. EOP pipeline (eops + C04 + master) and EOP page.
3. SINEX pipeline, then the baseline and station pages.
4. Formal errors, operational metrics, alerts.
