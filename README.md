# IVS Analysis Monitor

Site: [benediktsoja.github.io/ivs-analysis-monitor](https://benediktsoja.github.io/ivs-analysis-monitor/)

Monitoring of operations for the products of the IVS analysis centres (ACs): how the ACs deliver, how their
results compare with the IVS combined solution and with reference series, and how stable their station and
baseline results are. It is a private tool of Benedikt Soja, IVS Analysis Coordinator, and not an IVS tool
(see [Data and acknowledgements](#data-and-acknowledgements)).

## What the site shows

24h sessions (R1, R4, VO):

- **Dashboard**: traffic-light status per AC, per session and per station (recent period against the two years
  before), performance of the IVS combined solution, ACs and stations over time.
- **Operations**: contribution to the combination, weights, variance factors, latency, observation efficiency
  and station participation.
- **EOP**: AC and combined EOP against IERS 20u24 C04, USNO finals2000A or the IVS combination.
- **Baselines**, **Stations**, **Scale**: repeatability and station positions from the AC session SINEX files,
  aligned to the selected ITRF solution (ITRF2020-u2024 or -u2025).

Intensives: **Dashboard**, **Operations** (master schedule, AC solutions, latency) and **UT1** of the AC series.

Every page uses one filter ribbon: period, ITRF, EOP reference, parameter, session types and ACs. See
[DESIGN.md](DESIGN.md) for the data sources, metrics and the calibration of the dashboard thresholds.

The site is static (GitHub Pages). A daily GitHub Actions job mirrors new products, computes the tables and
redeploys.

## Development

```sh
pip install -e .[dev]
python -m ivsmon fetch      # mirror sources listed in config/monitor.yaml into data/raw/
                            # (first run ~45 min: ccivs needs slow, paced requests)
python -m ivsmon build      # parse + compute -> site/data/*.json
python -m ivsmon demo       # synthetic EOP data for previewing the layout
python -m http.server -d site 8000
pytest
```

Session types, ACs, parameters and sources (including the ITRF releases) are configured in
`config/monitor.yaml`. `tests/data/` holds small excerpts of the products below for the tests only.

## Licence

The code (Python package `ivsmon` and the site in `site/`) is licensed under the
[Apache License 2.0](LICENSE); see also [NOTICE](NOTICE). Copyright 2026 Benedikt Soja.

## Data and acknowledgements

The licence above does not cover data. The site shows results derived from products of the International VLBI
Service for Geodesy and Astrometry (IVS) and others; they remain subject to the terms of their providers:

- IVS products and data (analysis-centre solutions, master schedules and session analysis reports at the data
  centres OPAR and the IVS Coordinating Center).
- IVS Combination Centre (BKG / DGFI-TUM): combined EOP series, residuals, combination protocols, timeliness.
- IERS and USNO: EOP 20 C04 and finals2000A.
- IGN: ITRF2020 (u2024, u2025).

**Acknowledgements:** This site makes use of products provided by the International VLBI Service for Geodesy
and Astrometry (IVS). We thank everyone who contributes to these data sets: the IVS network stations,
correlators, operation centres, data centres (OPAR, BKG, CDDIS) and the IVS Coordinating Center, and in particular
each analysis centre and the IVS Combination Centre (BKG / DGFI-TUM). The analysis centres are CGS Matera (ASI),
Geoscience Australia (AUS), BKG, DGFI-TUM, GFZ Potsdam, NASA GSFC, Geospatial Information Authority of Japan (GSI),
Institute of Applied Astronomy (IAA), IGN Spain (IGE), Norwegian Mapping Authority (NMA), Observatoire de Paris
(OPA), Onsala Space Observatory (OSO), Universidad de Alicante (UAV), U.S. Naval Observatory (USNO) and TU Wien
(VIE). We also thank the IERS and the IERS Rapid Service/Prediction Centre (USNO) for the EOP series, and IGN for
the ITRF.

This is a private tool of Benedikt Soja, IVS Analysis Coordinator, and not an IVS tool. It is for monitoring
operations, not for scientific purposes, and not a service of any of these institutions. It can contain errors.
