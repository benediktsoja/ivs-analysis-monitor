"""The baseline-repeatability fit in site/trf.js (coarse-to-fine grid) must find the same
minimum as the full grid search it replaces."""
import json
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent

SCRIPT = r"""
const fs = require('fs');
const src = fs.readFileSync(process.argv[1], 'utf8');
const fitAB = new Function(src.slice(src.indexOf('  const fitCache'), src.indexOf('  function renderBaselines')) + '; return fitAB;')();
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
    out = subprocess.run([node, "-e", SCRIPT, str(ROOT / "site" / "trf.js")],
                         capture_output=True, text=True, check=True).stdout
    for fa, fb, ga, gb in json.loads(out):
        assert (fa, fb) == (ga, gb)
