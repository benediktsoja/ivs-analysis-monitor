// Summary statistics, identical to ivsmon/stats.py (pinned by tests/test_core.py).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.IvsStats = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function summarize(values, sigmas) {
    let sw = 0, swv = 0, n = 0, ss = 0;
    const v = [], w = [];
    for (let k = 0; k < values.length; k++) {
      const x = values[k], s = sigmas[k];
      if (!Number.isFinite(x) || !Number.isFinite(s) || s <= 0) continue;
      const wk = 1 / (s * s);
      v.push(x); w.push(wk);
      sw += wk; swv += wk * x; ss += x * x; n++;
    }
    if (n === 0) return null;
    const offset = swv / sw;
    let swr = 0;
    for (let k = 0; k < n; k++) swr += w[k] * (v[k] - offset) ** 2;
    return {
      offset,
      sigma: Math.sqrt(1 / sw),
      rms: Math.sqrt(ss / n),
      wrms: Math.sqrt(swr / sw),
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
