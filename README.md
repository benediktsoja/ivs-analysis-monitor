# IVS Analysis Monitor

Site: https://benediktsoja.github.io/ivs-analysis-monitor/ (after Pages is enabled)

Quality monitoring of IVS analysis-centre (AC) products for the IVS Analysis Coordinator:
EOP vs IERS 20u24 C04 and vs the IVS combined solution, baseline and station repeatability, and
formal errors, for R1, R4 and VGOS VO sessions. See [DESIGN.md](DESIGN.md).

The site is static (GitHub Pages). A daily GitHub Actions job mirrors new products, computes
the residual tables and redeploys.

## Local use

```sh
pip install -e .[dev]
python -m ivsmon fetch      # mirror sources listed in config/monitor.yaml into data/raw/
                            # (first run ~45 min: ccivs needs slow, paced requests)
python -m ivsmon build      # parse + compute -> site/data/eop.json
python -m ivsmon demo       # synthetic data -> site/data/eop.json
python -m http.server -d site 8000
pytest
```

Session types, ACs, parameters and sources are configured in `config/monitor.yaml`.

## Status

- [x] Config, incremental fetcher, C04 reader (cubic interpolation, leap seconds), statistics
- [x] EOP page: filters (period, session type, AC, parameter, reference), statistics table,
      offset/WRMS charts, per-AC time series, link to the matching ccivs page; demo data
- [x] Daily GitHub Actions job and Pages deployment
- [x] eoxy reader; R1/R4 from the ccivs rapid series; statistics reproduce the ccivs
      x-pole table to 0.01 µas (`tests/test_ccivs.py`)
- [x] VO sessions from the ccivs VGOS residuals (vs IVS and vs C04, last ~2 years)
- [x] Operations page: contribution matrix, weighting factors, variance factors, scale,
      latency (ccivs combination protocols and timeliness table)
- [ ] AC-submitted eoxy from OPAR (ACs' own formal errors, VO before Sep 2024)
- [x] Stations and Baselines pages from the AC session SINEX files (OPAR), NNT/NNR datum
      w.r.t. the selected ITRF solution (ITRF2020-u2024 / -u2025, dropdown "ITRF")
- [x] Dashboard: traffic-light status per AC (delivery, combination, latency, variance factor,
      EOP, station and baseline repeatability), per session (R1/R4/VO vs earlier sessions of the
      same type) and per station, recent window vs the two years before
- [x] USNO finals2000A (IERS Rapid Service / Prediction Centre, rapid values) as a further EOP reference (R1/R4; VO rebuilt from the ccivs C04 residuals)
- [x] Intensives page: AC UT1 from ivsproducts/eopi (newest version per AC) vs C04, USNO finals2000A and the
      median of the other ACs
- [x] Intensives dashboard and operations page (IVS master schedule: programme, processing state,
      stations, removed stations; AC solutions per session)
- [x] 24h master schedule and observation efficiency: observations scheduled → correlated →
      recoverable → used per session type, station and AC (IVS session analysis reports);
      dashboard cells for the obs-used share per session and the data yield per station
- [x] Formal-error calibration: error scale factor per AC (robust scatter of residual / formal error)
      on the EOP and Stations pages, with scaled formal errors comparable between ACs
- [x] Scale per AC: the scale of the 7-parameter Helmert of every session solution w.r.t. the selected ITRF
      solution (Scale page; T and R are only the AC's own for constrained solutions and are not shown)
- [x] Intensive latency: database and AC Intensive SINEX submission times from the OPAR directory
      listings (Intensives operations page, dashboard latency cell)
- [x] Network geometry per session (stations, east–west extent) in the dashboard Sessions and
      Session types cards, as context for flagged EOP values
- [x] Performance evolution card (24h dashboard): one-year sliding windows since 2002 for the IVS
      combined EOP and baselines per session type, each AC and each station, as inline curves
- [ ] Alerts (e-mail / issue when the dashboard turns red)

Enable Pages once: *Settings → Pages → Source: GitHub Actions*.

## Licence

The code (Python package `ivsmon` and the site in `site/`) is licensed under the
[Apache License 2.0](LICENSE); see also [NOTICE](NOTICE). Copyright 2026 Benedikt Soja.

## Data and acknowledgements

The licence above does not cover data. The site shows results derived from products of the International VLBI
Service for Geodesy and Astrometry (IVS) and others; they remain subject to the terms of their providers:

- IVS products and data (analysis-centre solutions at OPAR, master schedules and session analysis reports at the
  IVS Coordinating Center / CDDIS): "This research has made use of products provided by the International VLBI
  Service for Geodesy and Astrometry." The IVS provides its products for use in research; for questions about
  other uses contact the IVS Analysis Coordinator ([citation instructions](https://ivscc.gsfc.nasa.gov/products-data/cite.html)).
- IVS Combination Centre (BKG / DGFI-TUM): combined EOP series, residuals, combination protocols, timeliness.
- IERS and USNO: EOP 20 C04 and finals2000A.
- IGN: ITRF2020 (u2024, u2025).

Acknowledgements: this site has made use of products provided by the International VLBI Service for Geodesy
and Astrometry (IVS). We thank everyone who contributes to these data sets: the IVS network stations,
correlators, operation centres and data centres (OPAR, BKG, CDDIS), the IVS Coordinating Center, the IVS
Combination Centre (BKG / DGFI-TUM), and in particular each analysis centre: CGS Matera (ASI), Geoscience
Australia (AUS), BKG, DGFI-TUM, GFZ Potsdam, NASA GSFC, Geospatial Information Authority of Japan (GSI),
Institute of Applied Astronomy (IAA), IGN Spain (IGE), Norwegian Mapping Authority (NMA), Observatoire de
Paris (OPA), Onsala Space Observatory (OSO), Universidad de Alicante (UAV), U.S. Naval Observatory (USNO) and
TU Wien (VIE). We also thank the IERS, the IERS Rapid Service/Prediction Centre (USNO) and IGN for the EOP
series and ITRF.

This is a private tool of Benedikt Soja, IVS Analysis Coordinator, and not an IVS tool. It is a monitoring of
operations, not for scientific purposes, and not a service of any of these institutions. `tests/data/` holds small excerpts of such products for the tests only.
