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

  return { summarize, median, errorScale, compare, quantile, sortable };
});
