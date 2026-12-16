# IVS Analysis Monitor — Design

Monitoring of the operations of the IVS analysis centres (ACs): delivery and timeliness, consistency of their
results with each other, with the combination and with reference solutions, and the stability of their station,
baseline and scale results. For 24h sessions and Intensives; for the IVS Analysis Coordinator.

## Scope

- **Sessions:** 24h session types (R1, R4, VGOS VO) and Intensive programmes, from 2020-01-01. Session types are
  configuration (`config/monitor.yaml`), so further types can be added without code changes.
- **ACs:** every AC that submits to `ivsproducts/eoxy/` and `ivsproducts/daily_sinex/`, plus the
  IVS combined solution, which is shown as a pseudo-AC called `IVS`.

## Data sources

Checked against the live servers on 2026-10-08.

| Source | Content | Used for | Status |
|---|---|---|---|
| ccivs `index.php?uri=results/rapid` → `data/RAPID/COMBI/ivs2025a.eoxy`, `data/RAPID/INDIVIDUAL/<ac>25r1X.eoxy` | combined and per-AC rapid EOP series (R1/R4 since 2002). The per-AC series are computed by the Combination Centre from the AC normal equations, on common a priori values and epochs | AC − IVS and AC − C04 for R1/R4 | **done** |
| IERS 20u24 C04 `datacenter.iers.org/data/latestVersion/EOP_20u24_C04_one_file_1962-now.txt` (= hpiers `eopc04/eopc04.1962-now` v4, the fallback) | reference EOP | AC − C04 | **done** |
| USNO finals2000A (IERS RS/PC) `datacenter.iers.org/data/latestVersion/finals.all.iau2000.txt` | reference EOP (rapid values only) | AC − USNO finals2000A (R1/R4, VO via C04, Intensives) | **done** |
| AC Intensive series `ivsopar.obspm.fr/vlbi/ivsproducts/eopi/` (newest version per AC) | Intensive UT1 | Intensives page | **done** |
| ccivs `data/VGOS/RESIDUALS/plotly_<AC>.[c04.]<param>` | VGOS (VO) residuals AC vs combined and AC vs C04, with sigma, CSV (only about the last 2 years; stored as reference − AC) | VO vs IVS and vs C04 | **done** |
| OPAR `vlbi/ivsproducts/eops/<ac>YYYYa.eoxy.gz` | eoxy files as submitted by each AC, all session types incl. VO, with the AC's own formal errors | VO vs C04; formal errors as reported by the ACs | next |
| ccivs `data/newspaper/reports/mail/mail_<date>-<session>.txt` (listed on `index.php?uri=more/archive`, 2023 onwards) | per-session combination protocol: AC passed / no contribution, weighting factor, variance factor, number of observations, scale (ppb) | Operations page | **done** |
| ccivs `index.php?uri=timeliness` | date each AC SINEX arrived at the data centre (R1/R4) | latency | **done** |
| OPAR `vlbi/ivsproducts/daily_sinex/<ac><version>/` | per-session SINEX per AC (normal equations, or for BKG constrained solutions) and the IVS combined normal equations | baseline and station repeatability | **done** |
| IGN `itrf2020-u2024/ITRF2020-u2024_VLBI.SSC.txt` + `-psd-vlbi.snx`; `ftp://igs-rf.ign.fr/pub/ITRF2020-u2025/` (VLBI SSC + PSD files found by name pattern) | ITRF2020-u2024 positions, velocities, post-seismic deformation | datum (NNT/NNR) for station positions; every `itrf*` source in `config/monitor.yaml` is one solution, built into `trf[-id].json` / `evolution[-id].json`, listed in `itrf.json`, chosen by the site's ITRF dropdown (Dashboard, Stations, Baselines). The IERS 20u24 C04 reference stays aligned to u2024 | **done** (u2024 and u2025 built from the real files) |
| ivscc `sessions/<year>/` and `sessions/intensive/<year>/` | master schedule (session type, stations scheduled / removed, processing state) | Operations pages, dashboards | **done** |
| OPAR listings `vlbi/ivsproducts/int_sinex/<ac><version>/` and `vlbi/ivsdata/vgosdb/<year>/` (modification times, Paris time) | when each AC Intensive SINEX and each database reached the data centre | Intensive latency | **done** (re-uploads: shared times and > 60 days dropped) |
| OPAR `vlbi/ivsdata/aux/<year>/<session>/<session>-<AC>-analysis-report-*.txt` | session analysis reports (official IVS and the ACs'): observations scheduled / correlated / recoverable / used, session fit, per-station data, problems | observation efficiency (Operations page, dashboard: obs used per session, station data yield) | **done** (reports younger than 120 days are re-checked) |

Not reachable: BKG data centre (`ivs.bkg.bund.de`, connection reset). ccivs rejects plain
directory listings, so files are found from the links on its results pages. ccivs also resets
connections under fast request rates: the fetcher waits 1 s between requests and uses
conditional GETs (ccivs answers 304), so a daily run costs a few minutes; the first full
mirror takes about 45 minutes.

Verified against ccivs' own numbers: AC − IVS statistics (x-pole table) and AC − C04
residuals and sigmas (`plotly_BKG.c04.xpol`) are reproduced to 0.02 µas.

Known quirks of the published data, shown as published: protocols sometimes give a weighting
factor to an AC marked "no contribution"; protocols before ~Nov 2025 have no weighting
section; the formal errors in the ccivs per-AC eoxy series are the Combination Centre's
(e.g. UAV x-pole ≈ 1.2 mas).

## Metrics (computed per session × AC unless noted)

Statistics follow the ccivs definitions exactly (reproduced to 0.01 µas, see
`tests/test_ccivs.py`): weights 1/(σ²_AC + σ²_ref), offset = weighted mean,
σ = WRMS/√(N−1), RMS = unweighted RMS about the offset, WRMS = weighted RMS about the offset.

1. **EOP vs C04:** Δxp, Δyp, ΔUT1, ΔdX, ΔdY (plus LOD and rates where given), with C04
   interpolated to the session epoch. Aggregates: mean, WRMS and outlier count over a filter
   window. The same comparison is also run against the IVS combined series.
Station and baseline processing (`ivsmon/trf.py`, `ivsmon/parsers/sinex.py`, `ivsmon/parsers/itrf.py`):
per (AC, session) one SINEX file is chosen (the version named in the ccivs protocol, else the
newest version directory). Normal equations are solved with a minimum datum (Lagrange
multipliers on the diagonally scaled system); the solution is then moved onto the selected ITRF solution
at the session epoch by translation + rotation over the stations with a valid position in that
ITRF release (matched by CDP code and DOMES), i.e. NNT/NNR w.r.t. that release. Robustness:
stations with formal errors > 100x the solution median are dropped (singular), datum stations
that are clear outliers are removed iteratively, positions > 0.5 m off are ignored, stations
> 1 m from the ITRF release after alignment give no baselines, and solutions without a consistent
datum are not used at all. Trends are fitted robustly (5 robust sigma, iterated); the site rejects
sessions beyond 5 robust sigma by default before computing WRMS (switchable). Verified:
solving GSFC's normal equations reproduces GSFC's own estimates; the ITRF reader reproduces
VIE's ITRF2020-u2024 a priori to < 1 mm. Only small extracts are kept; a fetch run processes
new files within a time budget (first full pass ~1 h for ~11,000 files).

2. **Baseline length repeatability:** baseline lengths and sigmas from each session's SINEX.
   Per baseline × AC, fit a linear trend and take the WRMS of the residuals (only baselines with
   at least 5 sessions). Plot WRMS vs length, fitted with `sqrt(a² + (b·L)²)` (robust,
least absolute deviations). The repeatability reported everywhere (Baselines page, dashboard ACs,
stations, sessions and IVS tile) is that curve at 6000 km (`IvsStats.fitRep` / `repAt`; the same
search in Python, `ivsmon.evolution.fit_rep`, for the evolution card; both pinned by tests).
3. **Station position repeatability:** per station × AC, E/N/U residuals after removing a
   linear trend (with optional breaks from a discontinuity file); WRMS per component.
4. **Formal errors:** median and time series of the sigmas for EOP, station positions and
   baselines; also the WRMS/median-sigma ratio, which indicates whether the formal errors are
   realistic.
5. **Operational** (Operations page): per session × AC status (combined / submitted but not
   combined / no contribution), final weighting factor, variance factor, scale w.r.t. the a
   priori TRF, and latency = arrival of the SINEX at the data centre − session start.

SINEX note: when an AC provides normal equations, the system solves them under minimal
no-net-translation/no-net-rotation (NNT/NNR) conditions. When it provides a solution with
constraints (BKG), the solution is used as given (constraints are not removed) and aligned to
the selected ITRF release with the same NNT/NNR conditions over the datum stations; baseline lengths do not
depend on the datum. Solutions whose covariance has negative variances are rejected.

ITRF solutions: every source named `itrf*` in `config/monitor.yaml` is one solution (u2024 over HTTPS, u2025 from
`ftp://igs-rf.ign.fr/pub/ITRF2020-u2025/`, files found by name pattern). `build` analyses each one in isolation
(`cli._build_itrf`): a solution whose files are missing, unreadable or match no station is reported and skipped, so it
can neither stop the others nor become the default (the last one built). Output: `trf-<id>.json`,
`evolution-<id>.json` and the manifest `itrf.json` that feeds the site's ITRF dropdown. The FTP mirror
(`fetch.mirror_ftp`) skips a bad file, always saves its manifest and logs a pattern that matches nothing.
SINEX download errors are retried in the next run; only a missing file (404/410) or a file that cannot be read
is marked done.

Periods on the site: one "Period" dropdown; the dashboards read it as their recent window (default 90 days, the
window their thresholds were calibrated for; "Since <year>", "Since 2020" and custom periods start at that
date and end at the latest result or the custom end), all other pages as the plot period (default: the current
year). Each kind of page remembers its own value.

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

## ACo check combination

A second, independent EOP combination of the AC series (`ivsmon/combine.py`), shown as the pseudo-AC "ACo check" next to
the IVS combination on the EOP page (R1/R4; VGOS has no per-AC series). Level 1 of three possible: EOP level only. Level 2
(combining the solutions with their covariances, as in the frame cards) and level 3 (stacking the normal equations) are not
implemented.

- Per session and parameter: weighted mean of the ACs, weights 1/(k·σ)², k = formal-error scale of the AC (AC − C04,
  `stats.error_scale`, limited to 0.5-10); at least 4 ACs; ACs beyond 4 robust σ of the session median are left out.
- Error: formal error of the mean times the Birge ratio sqrt(max(1, χ²/(n−1))); still optimistic (k of the check
  combination against C04 is about 2-3), the ACs analyse the same observations.
- Not in the dashboards, AC spreads, operations tables or the long-term evolution; only `eop.json` (ac `chk`, listed
  last-but-one) and the EOP view.
- C04 takes its nutation largely from the IVS combination, so dX/dY of the check combination against C04 are not comparable
  with those of the IVS row (WRMS 20-30 µas against 6-9 µas for the same period).
- Example, R1/R4 2026 against C04 (WRMS, µas / µs): x pole 102/128 (check, R1/R4) against 119/138 (IVS), UT1 10.2/10.3 against 11.7/9.9;
  y pole mixed (R1 136 against 111, R4 161 against 181). The offsets of the check combination are larger (R1 y pole +84 µas against +43).

## EOP interpolation

Reference series (IERS 20u24 C04, USNO finals2000A; daily values) are interpolated to the AC
epoch following the IERS EOP Centre (IERS Gazette 13; `interp.f`, `UT1R.f`):

- x, y, dX, dY: 4-point (cubic) Lagrange interpolation of the daily values.
- UT1−UTC: leap seconds and the zonal tides (5 d to 18.6 y; Yoder et al. 1981 as in `UT1R.f`)
  are removed, the smooth UT1R is interpolated with 4-point Lagrange, and both are restored at
  the epoch (`ivsmon/parsers/zonal.py`). Against the ccivs AC − C04 residuals: linear 16.5 µs
  rms, Lagrange on raw UT1 1.50 µs, with zonal tides removed 1.27 µs (test_ccivs).
- The diurnal/sub-daily terms of `interp.f` (ocean tides, libration) are *not* added: VLBI 24h
  and Intensive EOP are session averages without them, like C04 and finals2000A (adding them
  gives 24 µs rms against ccivs).
- Formal error of the reference: the value of the day the epoch falls on (as ccivs).

## Dashboard calibration

The thresholds were checked with a backtest (October 2026): the site was loaded headless on the
data as they would have looked at 20 dates between May 2024 and September 2026 (data cut at
each date with realistic lags: C04 25 d, combination 21 d, SINEX 14 d, analysis reports 20 d,
Intensives 3 d; clock set to the date), 90-day recent window, and the statuses of every cell
were counted. Target: about 3 % check / 1 % problem per rule on normal data; higher rates must
be traceable to real events.

| Rule | check | problem | remark |
|---|---|---|---|
| Sessions: EOP vs C04, AC agreement, obs used, stations | 2–4 % | 1–2 % | per-type percentiles (97.5 % / worst); baselines now the session's scatter at 6000 km, same percentile rule |
| Sessions: formal errors | 7 % | 6 % | real: IVS combined EOP formal errors grew ×3–8 from mid-2025 |
| Sessions: network (context only) | 10 % | – | by design: smaller than 90 % of the type |
| Session types: sessions, station outliers | 0–2 % | 0–2 % | binomial test: sessions against the backtest rates (10 % problem, 28 % check), outliers against the type's earlier share (was 43 % / 13 %) |
| Session types: medians vs earlier 75/90 % | 2–23 % | 0–17 % | flags only persistent changes (formal errors, baselines) |
| AC combined (in time, not combined) | 4 % | 8 % | binomial (was 21 % / 18 %); problems: ACs repeatedly left out |
| Station data yield | 3 % | 6 % | problems: stations down (median yield 0) |
| Intensive sessions: AC spread, median vs C04 | 1–4 % | 0.3–1 % | per all sessions |
| Intensive formal error, latest 5 sessions of a station / programme vs the programme's usual level | 3.2 % / 4.6 % | 1.2 % / 0.7 % | thresholds ×2 / ×3; reacts within days (the event of 26 Nov 2026, Wettzell 20 m: ×2.4 on the second bad session, ×3.4 on the third) |
| Intensive latency (SINEX at OPAR) | 22 % | 4 % | the checks are the GSFC/USNO slowdown (~20 h → ~50 h) in 2024-25 |
| Intensive stations: removed | 0 % | 7 % | stations off for weeks |
| Baseline repeatability at 6000 km, AC (recent / earlier) | 2.4 % | 0.1–1 % | fitted curve per AC; thresholds ×1.5 / ×1.8 |
| Baseline repeatability at 6000 km, station (IVS) | 2.4 % | 1.1 % | thresholds ×1.8 / ×2.6 |
| Bands (IVS combined − C04) | 3 % | 1 % | x/y pole at 3 σ / 5 σ (was 2.5 σ: 6–7 %); dX/dY heavier tails (C04 nutation follows the IVS combination) |

Counts of flagged items (not combined, sessions with an outlier, lost sessions, problem sessions
of a type) use `countStatus`: check when k of n would occur in fewer than 2.5 % of windows at the
earlier rate (binomial tail), problem below 0.5 %. The backtest scripts are not part of the
repository; rerun them after changing a rule (load the site with truncated data, count the
`st-*` classes per table column).
