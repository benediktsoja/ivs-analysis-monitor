# IVSAcoMonitor

Quality monitoring of IVS analysis-centre (AC) products for the IVS Analysis Coordinator:
EOP vs IERS 20 C04 and vs the IVS combined solution, baseline and station repeatability, and
formal errors, for R1, R4 and VGOS VO sessions. See [DESIGN.md](DESIGN.md).

The site is static (GitHub Pages). A daily GitHub Actions job mirrors new products, computes
the residual tables and redeploys.

## Local use

```sh
pip install -e .[dev]
python -m ivsmon fetch      # mirror sources listed in config/monitor.yaml into data/raw/
python -m ivsmon build      # parse + compute -> site/data/eop.json   (eoxy parser: pending)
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
- [ ] eoxy reader (needs network access to ccivs.bkg.bund.de); check against the ccivs xpol table
- [ ] SINEX: baseline and station repeatability
- [ ] Completeness / latency, alerts

Enable Pages once: *Settings → Pages → Source: GitHub Actions*.
