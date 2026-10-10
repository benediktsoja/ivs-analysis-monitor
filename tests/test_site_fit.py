"""The baseline-repeatability fit in site/stats.js fitRep (coarse-to-fine grid) must find the same
minimum as the full grid search it replaces."""
import json
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

SCRIPT = r"""
const fs = require('fs');
const fitAB = require(process.argv[1]).fitRep;
function full(points) {
  let best = null;
  for (let ia = 0; ia <= 120; ia++) { const a2 = (ia * 0.25) ** 2;
    for (let ib = 0; ib <= 300; ib++) { const b = ib * 0.05e-3; let c = 0;
      for (const p of points) c += Math.abs(p.w - Math.sqrt(a2 + (b * p.L) ** 2));
      if (!best || c < best.cost) best = { a: ia * 0.25, b, cost: c }; } }
  return best;
}
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const out = [];
for (let k = 0; k < 60; k++) {
  const a = 1 + 10 * rnd(), b = (0.2 + 3 * rnd()) * 1e-3, n = 5 + Math.floor(60 * rnd());
  const pts = Array.from({ length: n }, () => { const L = 100 + 12000 * rnd(); return { L, w: Math.sqrt(a * a + (b * L) ** 2) * (0.6 + 0.8 * rnd()) + (rnd() < 0.1 ? 20 * rnd() : 0) }; });
  const F = full(pts), G = fitAB(pts);
  out.push([F.a, F.b, G.a, G.b]);
}
console.log(JSON.stringify(out));
"""


def test_coarse_to_fine_fit_matches_full_grid():
    node = subprocess.run(["which", "node"], capture_output=True, text=True).stdout.strip()
    if not node:
        pytest.skip("node not installed")
    out = subprocess.run([node, "-e", SCRIPT, str(ROOT / "site" / "stats.js")],
                         capture_output=True, text=True, check=True).stdout
    for fa, fb, ga, gb in json.loads(out):
        assert (fa, fb) == (ga, gb)


def test_python_fit_matches_js():
    """ivsmon.evolution.fit_rep (build-time evolution card) and site/stats.js fitRep agree."""
    import numpy as np

    from ivsmon import evolution

    node = subprocess.run(["which", "node"], capture_output=True, text=True).stdout.strip()
    if not node:
        pytest.skip("node not installed")
    rng = np.random.default_rng(5)
    cases = []
    for _ in range(40):
        n = int(rng.integers(5, 120))
        L = rng.uniform(100, 12000, n)
        a, b = rng.uniform(1, 12), rng.uniform(0.2, 3) * 1e-3
        w = np.sqrt(a * a + (b * L) ** 2) * rng.uniform(0.6, 1.4, n) + (rng.random(n) < 0.1) * rng.uniform(0, 20, n)
        cases.append({"L": L.round(1).tolist(), "w": w.round(2).tolist()})
    script = ("const S=require(process.argv[1]); const cs=JSON.parse(process.argv[2]);"
              "console.log(JSON.stringify(cs.map(c=>{const f=S.fitRep(c.L.map((L,k)=>({L,w:c.w[k]})));return [f.a,f.b];})))")
    out = subprocess.run([node, "-e", script, str(ROOT / "site" / "stats.js"), json.dumps(cases)],
                         capture_output=True, text=True, check=True).stdout
    for c, (ja, jb) in zip(cases, json.loads(out)):
        pa, pb = evolution.fit_rep(c["L"], c["w"])
        assert pa == pytest.approx(ja) and pb == pytest.approx(jb)
