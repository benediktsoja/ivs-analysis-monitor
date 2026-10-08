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

  return { summarize, median };
});
