// Summary statistics, identical to ivsmon/stats.py (pinned by tests/test_core.py).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.IvsStats = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function summarize(values, sigmas) {
    let sw = 0, swv = 0;
    const v = [], w = [];
    for (let k = 0; k < values.length; k++) {
      const x = values[k], s = sigmas[k];
      if (!Number.isFinite(x) || !Number.isFinite(s) || s <= 0) continue;
      const wk = 1 / (s * s);
      v.push(x); w.push(wk);
      sw += wk; swv += wk * x;
    }
    const n = v.length;
    if (n === 0) return null;
    const offset = swv / sw;
    let swr = 0, sr = 0;
    for (let k = 0; k < n; k++) {
      const r2 = (v[k] - offset) ** 2;
      swr += w[k] * r2; sr += r2;
    }
    const wrms = Math.sqrt(swr / sw);
    return {
      offset,
      sigma: n > 1 ? wrms / Math.sqrt(n - 1) : NaN,
      rms: Math.sqrt(sr / n),
      wrms,
      n,
    };
  }

  function median(xs) {
    const a = xs.filter(Number.isFinite).sort((p, q) => p - q);
    if (!a.length) return NaN;
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  // Formal-error scale factor, identical to ivsmon/stats.py error_scale (see there).
  const MIN_SCALE = 5;
  const rstd = (x) => 1.4826 * median(x.map(Math.abs));
  function errorScale(values, formal, sigmas) {
    const c0 = [], f = [], r2 = [];
    for (let k = 0; k < values.length; k++) {
      const x = values[k], s = formal[k], t = sigmas ? sigmas[k] : NaN;
      if (!Number.isFinite(x) || !Number.isFinite(s) || s <= 0) continue;
      c0.push(x); f.push(s); r2.push(Number.isFinite(t) ? Math.max(t * t - s * s, 0) : 0);
    }
    if (c0.length < MIN_SCALE) return NaN;
    const m = median(c0), c = c0.map((x) => x - m);
    if (!r2.some((x) => x > 0)) return rstd(c.map((x, k) => x / f[k]));
    const g = (k) => rstd(c.map((x, j) => x / Math.sqrt(k * k * f[j] * f[j] + r2[j])));
    if (!(g(0) > 1)) return 0;
    let lo = 0, hi = 1;
    while (g(hi) > 1 && hi < 1e6) hi *= 2;
    for (let it = 0; it < 60; it++) {
      const mid = 0.5 * (lo + hi);
      if (g(mid) > 1) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  // Table sorting (not a statistic): strings by locale, numbers ascending/descending, missing
  // values (NaN, null) always last.
  function compare(x, y, asc) {
    if (typeof x === "string" || typeof y === "string") { const c = String(x).localeCompare(String(y)); return asc ? c : -c; }
    const fx = Number.isFinite(x), fy = Number.isFinite(y);
    if (!fx || !fy) return fx ? -1 : fy ? 1 : 0;
    return asc ? x - y : y - x;
  }
  // AC order everywhere: alphabetical, then the ACo check combination, the IVS combined solution last. acKey is a sort key for tables.
  const acKey = (name) => (name === "IVS" ? "zzzz IVS" : name === "ACo check" ? "zzzy ACo check" : String(name));
  const acCompare = (a, b) => acKey(a).localeCompare(acKey(b));
  // Linear-interpolation quantile of the finite values (as numpy's default).
  function quantile(xs, q) {
    const a = xs.filter(Number.isFinite).sort((p, r) => p - r);
    if (!a.length) return NaN;
    const pos = (a.length - 1) * q, lo = Math.floor(pos);
    return a[lo] + (a[Math.min(lo + 1, a.length - 1)] - a[lo]) * (pos - lo);
  }

  // Sortable table header: reachable by keyboard (Enter / Space click it, see app.js) and the
  // sort state announced to screen readers.
  function sortable(th, sorted, asc) {
    th.tabIndex = 0;
    th.setAttribute("aria-sort", sorted ? (asc ? "ascending" : "descending") : "none");
  }

  // WRMS = sqrt(a² + (b·L)²), fitted robustly (least absolute deviations) on a grid:
  // a 0–30 mm in 0.25 mm steps, b 0–15 ppb in 0.05 ppb steps. Single bad baselines would
  // otherwise dominate a least-squares fit. Searched coarse (1 mm, 0.25 ppb) then fine around
  // the best coarse points (±2 coarse steps); same minimum as the full grid (tests/test_site_fit.py).
  // Cached by the exact input (every baseline's length and WRMS): other data, period or filters
  // give another key, so a cached fit can never be stale; the cache lives only in the open page.
  const fitCache = new Map();
  const FIT_TOP = 8;
  function fitRep(points) {
    if (points.length < 5) return null;
    const key = points.map((p) => p.L + ":" + p.w).join(",");
    if (fitCache.has(key)) return fitCache.get(key);
    const cost = (ia, ib) => {
      const a2 = (ia * 0.25) ** 2, b = ib * 0.05e-3;  // a mm, b mm per km
      let c = 0;
      for (const p of points) c += Math.abs(p.w - Math.sqrt(a2 + (b * p.L) ** 2));
      return c;
    };
    // coarse grid; then the fine grid around each of the TOP best coarse points (the cost surface
    // is flat along a–b trade-offs, a single neighbourhood can miss the fine minimum)
    const coarse = [];
    for (let ia = 0; ia <= 120; ia += 4) for (let ib = 0; ib <= 300; ib += 5) coarse.push({ ia, ib, c: cost(ia, ib) });
    coarse.sort((p, q) => p.c - q.c);
    const seen = new Set();
    let fine = null;
    for (const cp of coarse.slice(0, FIT_TOP)) {
      for (let ia = Math.max(0, cp.ia - 8); ia <= Math.min(120, cp.ia + 8); ia++) for (let ib = Math.max(0, cp.ib - 10); ib <= Math.min(300, cp.ib + 10); ib++) {
        const k = ia * 1000 + ib;
        if (seen.has(k)) continue;
        seen.add(k);
        const c = cost(ia, ib);
        // ties: the smaller a, then b, as the full row-by-row grid search keeps the first minimum
        if (!fine || c < fine.c || (c === fine.c && (ia < fine.ia || (ia === fine.ia && ib < fine.ib)))) fine = { ia, ib, c };
      }
    }
    const out = { a: fine.ia * 0.25, b: fine.ib * 0.05e-3, cost: fine.c };  // a mm, b mm/km (×1000 = ppb)
    if (fitCache.size > 500) fitCache.clear();
    fitCache.set(key, out);
    return out;
  }

  // Baseline repeatability at REP_L km from a fit: the main repeatability number everywhere.
  const REP_L = 6000;
  const repAt = (fit, L = REP_L) => (fit ? Math.sqrt(fit.a * fit.a + (fit.b * L) ** 2) : NaN);

  // IVS role of the ACs (operational / associate, from the data files) and its mark before an AC
  // name: ● operational, ○ associate. Not a statistic.
  const roles = {};
  function setRoles(acs) { for (const a of acs || []) if (a.role) roles[a.key] = a.role; }
  // Operational IVS analysis centres are underlined (class ac-op), associate ones are not.
  function roleOf(key) { return roles[key] || ""; }
  function withRole(el, key) {
    if (roles[key] === "operational") { el.classList.add("ac-op"); el.title = el.title || "operational IVS analysis centre"; }
    else if (roles[key] === "associate") el.title = el.title || "associate IVS analysis centre";
    return el;
  }

  return { summarize, median, errorScale, compare, acKey, acCompare, quantile, sortable, fitRep, repAt, REP_L, setRoles, roleOf, withRole };
});
