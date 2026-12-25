# IVS Analysis Monitor — Design

Monitoring of the operations of the IVS Analysis Centers (ACs): delivery and timeliness, consistency of their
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
| ccivs `index.php?uri=results/rapid` → `data/RAPID/COMBI/ivs2025a.eoxy`, `data/RAPID/INDIVIDUAL/<ac>25r1X.eoxy` | combined and per-AC rapid EOP series (R1/R4 since 2002). The per-AC series are computed by the Combination Center from the AC normal equations, on common a priori values and epochs | AC − IVS and AC − C04 for R1/R4 | **done** |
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
section; the formal errors in the ccivs per-AC eoxy series are the Combination Center's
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

- The formal errors in the ccivs per-AC series come from the Combination Center's
  re-solution of each AC's normal equations, not from the AC's own files (e.g. UAV x-pole
  median ≈ 1.2 mas). The formal-error metric should also use the AC-submitted eoxy (OPAR).
- Station discontinuities file for the trend fits (ITRF2020 / VTRF discontinuity list).

## Milestones

1. Skeleton: package, config, CI, Pages deploy with placeholder data.
2. EOP pipeline (eops + C04 + master) and EOP page.
3. SINEX pipeline, then the baseline and station pages.
4. Formal errors, operational metrics, alerts.

## ACo (EOP combination of the AC series)

A second, independent EOP combination (`ivsmon/combine.py`), the pseudo-AC `chk` shown as "ACo" next to the IVS combination
on the EOP page and in the 24h dashboard (AC table row, against C04 like the IVS row; not counted among the ACs, not in the AC
spreads, operations tables, evolution or SINEX cards). R1, R4 and VO, all five EOP parameters. Level 1 of three possible
(EOP level; level 2 = combining solutions with covariances, level 3 = stacking normal equations: not implemented).

It works on the AC − C04 residuals, which exist for the S/X (eoxy) and the VGOS (ccivs residual CSVs) series alike:
the weighted mean of AC − C04 is ACo − C04; ACo − finals and ACo − IVS follow from finals − C04 and IVS − C04 of the session.

Stochastic model (the ACs' formal errors are far too small, so they are not used as given):

1. Per AC, parameter and session type: σ² = k²f² + s² (formal error f, error scale k, noise floor s). Estimated by variance
   components: the residual of each AC against the weighted mean of the *other* ACs of the session has variance
   σ²_i + 1/Σ_{j≠i} w_j; robust variances in four bins of f are fitted by non-negative least squares (k only below 12
   solutions) and iterated four times with the weights.
2. Outliers: solutions beyond 4σ (σ including the consensus variance) of the leave-one-out mean are left out; at least 4 ACs.
3. Common error: the ACs analyse the same observations, so σ_w = 1/sqrt(Σw) is too small. It is multiplied by γ ≥ 1 from the
   comparison with C04 (`stats.error_scale`, C04's own error allowed for). C04 can only judge the pole at this level (its
   UT1 error is ~15 µs, its dX/dY is largely the IVS combination); for UT1 and dX/dY γ is the mean of the pole's γ of the
   same session type, assuming the same share of common error.

Intensives (UT1 only, `combine_intensives`): the AC values relative to the session's best reference series (C04, else finals2000A,
else finals with predictions) are combined with the same error model (at least 3 ACs, session types of the Intensive programmes) and put
back on the reference at the median epoch; ACo is then an AC like the others in `intensives.residuals` (C04, finals, and for the newest sessions
AC-relative rows; it is left out of the medians the ACs are compared with). Shown on the Intensive dashboard (tile "ACo UT1 vs ...") and
the UT1 page. The operations pages have no ACo (no deliveries).

Stations, baselines, scale (`combine_sinex.py`, called by `trf.analyse` for every ITRF solution): a generalized-least-squares
combination with full covariances, so station-station correlations (and with them baseline and scale errors) are modelled.
Per session each AC solution is moved onto the ITRF (translation + rotation over its datum stations, `trf.prepare`; the scale stays
the AC's) and written as east / north / up offsets (mm) of the stations from their ITRF positions with the S-transformed covariance
rotated to ENU. Model of AC i: V_i = k_i² C_i + φ_i² F_i (C_i full formal covariance, F_i a white floor per component from the
independent per-component fit of the EOP model). k_i, φ_i: maximum likelihood per AC and session type of the leave-one-out residual
vectors d_i = x_i − x̂_(−i) ~ N(0, V_i + Q_i) with Q_i the covariance of the combination of the other ACs (coordinate search, 60 vectors per
group, two outer iterations with re-weighting). Combination x̂ = (Σ P_iᵀV_i⁻¹P_i)⁻¹ Σ P_iᵀV_i⁻¹x_i over stations seen by ≥ 4 ACs, covariance
the inverse normal matrix. Outliers: single components beyond 4σ of the independent fit, and a whole AC whose leave-one-out vector has a χ²
beyond 4σ of its degrees of freedom (coherent deviations such as a wrong scale), at most three per session. The result enters the normal
analysis as the extract of an AC (method "combined"), so ACo has station series, baselines and a Helmert scale per session.
Common error: the ACs analyse the same observations, so the combination has an error none of the AC-to-AC comparisons show.
`trf._calibrate_check` takes it from ACo's own baseline-length repeatability (robust ratio of the residuals about the ITRF length and a
linear trend to the formal errors, per session type, factor γ ≥ 1) and multiplies all ACo formal errors (positions, baselines, Helmert
parameters) by it. Simulation (real VIE covariance, six ACs with k = 1.2-2.4, a common error of one formal sigma): AC baseline
residual/σ 1.9, ACo 1.0 after γ; ACo baseline rms 16.7 mm against the ACs' 34 mm; scale error consistent with its scatter.
Scale: the AC solutions are aligned onto the ITRF by translation + rotation only; with a scale in the solution that leaks into the
translation and rotation, and the scale seen afterwards depends on the network (r11258, 9 stations: the ACs 3.5–8.2 ppb, the ACo of the
leaked alignment 1.2, IVS 2.3). For the combination the scale is estimated jointly with T and R (not applied: `align(..., joint_scale=True)`),
so the aligned ACs keep their own Helmert scale and ACo's scale is their weighted mean (4.7–5.0 for r11258).
ACo is combined once, on the default (newest) ITRF, and the same session solutions are analysed on every ITRF page, like the
ACs and the IVS combination (combining per ITRF changed ACo baselines by 2 mm rms per session between u2024 and u2025: datum
selection, the diagonal floor in the weights and the screening depend on the reference). Only the error factor γ is still taken per ITRF.
Station screening: the ACs share their observations, so bad data of one station in one session give *consistent* AC solutions that the
AC-to-AC outlier tests cannot see (e.g. Sejong without logs). After the combination every station's offsets from the ITRF are compared with its own
series (residuals about a robust linear trend per component, so that a displacement since the ITRF does not flag all later sessions; median ± 5 robust σ, at least 20 sessions; backtest on the IVS station series: 3σ flags 7 %, 4σ 3.7 %, 5σ 2.1 %, 6σ 1.5 % of station-sessions; an additional 3-formal-σ condition changed the rate by only 0.1 points and was dropped); a flagged station is left out of that session's
combination (`combine_sinex.STATION_CLIP`). The IVS combination and the ACs keep those values, so the difference is visible.
Limits: the scale is the Helmert scale of the combined positions over the datum stations (not exactly the weighted mean of the AC scales when
the station sets differ); γ is a single factor per type, not per baseline; not a combination of normal equations (option C: raw NEQs,
common a priori, variance-component estimation; not implemented). Cost: about a minute per ITRF solution in the build.

Checks (offline from the deployed eop.json, 2026): the error scale of ACo against C04 is 1.0 for the pole (R1 x pole median
error 67 µas against the IVS combination's 34 µas × its own k of 1.7, which is the same). WRMS against C04 are close to the IVS
combination's (R1 x pole 120 against 142 µas, UT1 14.8 against 15.4 µs); the offsets of the pole are larger.
C04 takes its nutation largely from the IVS combination, so dX/dY of ACo against C04 are not comparable with the IVS row.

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
| Baseline repeatability at 6000 km, AC (recent / earlier) | 2.0 % | 0.9 % | fitted curve per AC; the cell shows the S/X+VGOS value, the ratio and status are the worse system's (a pooled ratio follows changes of the S/X/VGOS mix; ×1.15 / ×1.25 would give 3.3 % / 0.9 % but flagged IGE Dec 2026 for that reason); thresholds ×1.5 / ×1.8 |
| Baseline repeatability at 6000 km, station (IVS) | 2.5 % | 1.3 % | worse system, as for ACs; thresholds ×1.8 / ×2.6 |
| Bands (IVS combined − C04) | 3 % | 1 % | x/y pole at 3 σ / 5 σ (was 2.5 σ: 6–7 %); dX/dY heavier tails (C04 nutation follows the IVS combination) |

Counts of flagged items (not combined, sessions with an outlier, lost sessions, problem sessions
of a type) use `countStatus`: check when k of n would occur in fewer than 2.5 % of windows at the
earlier rate (binomial tail), problem below 0.5 %. The backtest scripts are not part of the
repository; rerun them after changing a rule (load the site with truncated data, count the
`st-*` classes per table column).

## Pipeline health

`ivsmon fetch` records per source (data/raw/fetched.json, kept in the Actions cache) the last success, the last time
new data arrived, the failure streak and the dates of recent new-data events; `build` turns this into
`site/data/health.json` (`ivsmon/health.py`). The page shows "data fetched … (n h ago); built …" on every view and a
warning banner when the last successful fetch run is older than 48 h, a source failed in 3 runs in a row, or a source
has had no new data for much longer than its own cadence (max of 7 days, 6x the median gap and 2x the largest gap of its
last 30 events; needs 5 events; `itrf*` and `ivscc_stations` are exempt; `stale_days: N` in a source overrides, 0 disables).
The `notify` job of the workflow keeps one issue "Pipeline failure" (needs `issues: write`, which the job requests) open
while a scheduled/manual run fails, partly fails or the health check warns, and closes it after the next clean run.

## Alerts tab and the headless backtest

`tools/backtest.js` loads the real site headless (Playwright) with the clock set and `data/*.json` cut at a date (with the
lags of the calibration above) and reads every dashboard status cell, so the browser code stays the only place where the
rules live (see `tools/README.md`). The daily workflow runs it on the current data and `ivsmon/alerts.py` appends the
rows with a problem cell (`st-bad`; Analysis Centers, stations, session types, Intensive programmes; not single sessions);
an AC that has stopped delivering (cells "none" / "stopped …", which the dashboard no longer grades once its earlier deliveries are
less than half of the two years before) stays an alert while it is silent
to `alerts-history.json`. The Alerts tab (`site/alerts.js`) lists a row as an alert once it has had a problem in every
snapshot for 7 days, younger ones as pending, plus recently resolved alerts and a 26-week timeline. The tab is the only
delivery channel. The history of the last half year is a weekly backtest (about 4 minutes), started once with the
workflow input `backfill_alerts`.

## Sources (radio source positions)

`ivsmon/parsers/sources.py`, `ivsmon/sources.py`, `site/sources.js`. The AC session SINEX files (all ACs except the IVS combination and
normal-equation-only files) carry per-session source parameters `RS_RA` / `RS_DE` in `SOLUTION/ESTIMATE` (`ESTIMATES` at AUS, UAV, VIE) and
`SOLUTION/APRIORI`. Checked on real files of 15 ACs: unit `rad`, RA an angle, absolute values (estimate and a priori both given), the code is a
per-file index into `SOURCE/ID` (second column = IERS name = the key between ACs). Estimated freely each session: formal errors 0.2 to a few mas,
offsets of the size of the formal errors (median |d|/σ 1 to 2.4); exceptions: IAA fixes about half of its sources (σ = 0, skipped), GSFC, IGE, NMA
have a loose prior of about 5 mas (σ ≈ 5.4 / 4.5 mas for every source) that dominates their formal errors. The ACs' a priori catalogues differ by up to
0.2 mas, so offsets are taken from a common reference per source, not from each file's own a priori: the ICRF3 S/X position (`icrf3` source in `config/monitor.yaml`, parsed by `ivsmon/parsers/icrf3.py`), and the median a priori of all files for sources that are not in ICRF3.
Extraction is part of `trf.extract` (same download, extract in `sinex_extracts/src/`); `done[".src"][name]` holds file version + `SRC_VERSION`,
so files extracted for stations only are downloaded again after the new files (newest first, sources only) within the same budget; a source
problem never blocks the station extract. Output `sources.json` (offsets in 0.01 mas as integers, sources not ITRF dependent). Consensus ("ACo" of
the sources, not the EOP/SINEX ACo): per source and session, values beyond 4 robust σ of the AC median are dropped, weighted median with weights
1/(σ² + 0.3²) mas² (at least 3 ACs). Its error is the formal error of the weighted mean and the robust scatter of the kept AC values in quadrature: the weighted-mean error alone was 1.6× too small against the scatter of the consensus series (median over 218 source series), with the scatter term the ratio is 0.9. The tab compares every AC with it (rms of AC − ACo, outliers beyond 5 robust σ).

## Session filter (correlator, first analysis)

The ribbon has two chip groups, **Correlator** and **First analysis** (the AC that does the first analysis, master
schedule column Analysis). Both values come from `master` in `ops.json` / `eopi.json`. `site/sfilter.js` maps each
session code to them; a session that fails the filter gets the type `~` in every session table (the real type stays in
`type0`), so all pages and statistics drop it without page-specific code. The filter is active when not every chip is
selected (then the switched-off values are in the link as `xcorr` / `xhand`; older links with `corr` / `hand` listing the selected values still work). Sessions without a
known value form an "unknown" chip, selected by default; they are excluded only when it is switched off. A chip without sessions of the selected types in the
period is hidden and counts as selected, so it never keeps the filter active.
Derived caches (`dash.js` coverage, `trf._cov`) are reset when the selection changes. Not filtered: Report, Alerts and
the long-term evolution (server-side aggregates).

The **Station** selector (one station, default All) restricts every page to the sessions the station took part in (master
schedule: scheduled and not removed). It is part of the same session filter (`f.sta`, link parameter `sta`).

Defaults: every filter starts with everything selected (all session types and Intensive programmes, all correlators, first-analysis ACs and
Analysis Centers, station All). The backtest and the alerts snapshots open the Intensive dashboard with the programmes INT1 and INT2
(`#idash?types=INT1,INT2`), the set the Intensive thresholds were calibrated on, so the alert history does not depend on the site default. The Intensive alert links open `#idash?types=INT1,INT2` for the same reason.
The thresholds have not been calibrated for the pool of all Intensive programmes.
