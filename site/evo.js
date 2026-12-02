// IVS Analysis Monitor: performance evolution card (24h dashboard). data/evolution.json holds
// one-year sliding windows (monthly) of WRMS and baseline repeatability; drawn here as small
// inline curves on one shared time axis.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const W = 64, H = 22, PAD = 2;
  const NS = "http://www.w3.org/2000/svg";
  const COLS = ["Pole [µas]", "UT1 [µs]", "Nutation [µas]", "Baselines [mm]"];

  // y range: from the minimum to just above the 95th percentile (single bad windows would flatten
  // the rest); values above are drawn at the top edge.
  function yRange(vals) {
    const v = vals.filter(Number.isFinite).sort((a, b) => a - b);
    if (!v.length) return null;
    const lo = v[0], hi = Math.min(v[v.length - 1], v[Math.floor(0.95 * (v.length - 1))] * 1.05);
    return [lo, Math.max(hi, lo + 1e-9)];
  }

  function spark(td, vals, ends, unit, label, h, x0, x1) {
    td.className = "sp";
    const r = yRange(vals);
    if (!r) { td.textContent = "–"; return; }
    const X = (m) => PAD + ((m - x0) / (x1 - x0)) * (W - 2 * PAD);
    const Y = (v) => H - PAD - ((Math.min(v, r[1]) - r[0]) / (r[1] - r[0] || 1)) * (H - 2 * PAD);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", W); svg.setAttribute("height", H); svg.setAttribute("role", "img");
    // the line, broken where a window has no value
    let d = "", pen = false;
    vals.forEach((v, k) => {
      if (v === null || !Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? "L" : "M"}${X(ends[k]).toFixed(1)},${Y(v).toFixed(1)}`;
      pen = true;
    });
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d); path.setAttribute("fill", "none");
    path.setAttribute("stroke", h.css("--series")); path.setAttribute("stroke-width", "1.5"); path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    const lastK = vals.map((v, k) => (v !== null && Number.isFinite(v) ? k : -1)).filter((k) => k >= 0).pop();
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("cx", X(ends[lastK])); dot.setAttribute("cy", Y(vals[lastK])); dot.setAttribute("r", 2.5);
    dot.setAttribute("fill", h.css("--ink"));
    svg.append(dot);
    const cur = document.createElementNS(NS, "circle");
    cur.setAttribute("r", 3); cur.setAttribute("fill", h.css("--series")); cur.setAttribute("stroke", h.css("--surface"));
    cur.setAttribute("stroke-width", "1.5"); cur.style.display = "none";
    svg.append(cur);
    // hover: nearest window with a value
    const tip = $("evo-tip");
    const date = (m) => h.mjdToDate(m).toISOString().slice(0, 7);
    svg.addEventListener("mousemove", (e) => {
      const box = svg.getBoundingClientRect();
      const m = x0 + ((e.clientX - box.left - PAD) / (W - 2 * PAD)) * (x1 - x0);
      let best = -1;
      vals.forEach((v, k) => { if (v !== null && Number.isFinite(v) && (best < 0 || Math.abs(ends[k] - m) < Math.abs(ends[best] - m))) best = k; });
      if (best < 0) return;
      cur.setAttribute("cx", X(ends[best])); cur.setAttribute("cy", Y(vals[best])); cur.style.display = "";
      tip.textContent = `${label}: ${vals[best].toFixed(1)} ${unit} · year to ${date(ends[best])}`;
      tip.hidden = false;
      tip.style.left = `${Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8)}px`;
      tip.style.top = `${e.clientY + 14}px`;
    });
    svg.addEventListener("mouseleave", () => { cur.style.display = "none"; tip.hidden = true; });
    // latest value and the change against a year earlier (lower is better; the % in the hover)
    const v = document.createElement("span");
    v.className = "v";
    v.textContent = vals[lastK] >= 100 ? vals[lastK].toFixed(0) : vals[lastK].toFixed(1);
    v.title = `${label}: latest one-year window ${vals[lastK].toFixed(1)} ${unit}`;
    const prevK = ends.findIndex((m) => m >= ends[lastK] - 365);
    const prev = prevK >= 0 && prevK < lastK ? vals[prevK] : null;
    if (prev !== null && Number.isFinite(prev) && prev > 0) {
      const c = 100 * (vals[lastK] / prev - 1);
      const s = document.createElement("span");
      s.className = "d";
      s.textContent = Math.abs(c) < 5 ? " ·" : c > 0 ? " ▲" : " ▼";
      v.title += ` · ${c >= 0 ? "+" : "−"}${Math.abs(c).toFixed(0)} % against a year earlier (${c >= 0 ? "worse" : "better"})`;
      v.append(s);
    }
    svg.setAttribute("aria-label", `${label}: latest ${vals[lastK].toFixed(1)} ${unit}`);
    td.append(svg, v);
  }

  function table(id, head, rows) {
    const t = $(id);
    t.replaceChildren();
    const thead = document.createElement("thead"), tr = document.createElement("tr");
    for (const x of head) { const th = document.createElement("th"); th.textContent = x; tr.append(th); }
    thead.append(tr);
    const tbody = document.createElement("tbody");
    tbody.append(...rows);
    t.append(thead, tbody);
  }

  function render(evo, data, f, h) {
    if (!evo || !evo.ends) { $("evo-span").textContent = "no data/evolution.json yet (run a build)"; return; }
    // Only the windows that end in the selected period (the ribbon's Period; "Since 2020" from 2020-01-01), at
    // least three so that a curve exists. Every series is cut the same way.
    const all = evo.ends;
    const pFrom = Number.isFinite(f.from) ? f.from : f.range === "all" ? 58849 : -Infinity;
    const pTo = Number.isFinite(f.to) ? f.to : Infinity;
    let i1 = all.length - 1;
    while (i1 > 0 && all[i1] > pTo) i1--;
    let i0 = all.findIndex((e) => e >= pFrom);
    if (i0 < 0 || i0 > i1) i0 = i1;
    const widened = i1 - i0 < 2;
    if (widened) i0 = Math.max(0, i1 - 2);
    const sl = (a) => (a ? a.slice(i0, i1 + 1) : a);
    const ends = sl(all), x1 = ends[ends.length - 1];
    // two time axes, each shared by all its curves: EOP (from the first window, 2002) and the
    // SINEX-based metrics (baselines, station Up; from their first window, 2020)
    const firstOf = (series) => {
      let k = Infinity;
      for (const a0 of series) { const a = sl(a0), j = a ? a.findIndex((v) => v !== null) : -1; if (j >= 0) k = Math.min(k, j); }
      return Number.isFinite(k) ? ends[k] : ends[0];  // curves are drawn at the window ends
    };
    const sinexSeries = [...Object.values(evo.ivs).map((x) => x.blr), ...Object.values(evo.acs).map((x) => x.blr),
      ...Object.values(evo.stations).flatMap((x) => [x.up, x.blr])];
    const AX = { eop: firstOf([...Object.values(evo.ivs).flatMap((x) => evo.params.map((p) => x[p]))]), sinex: firstOf(sinexSeries) };
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 7);
    $("evo-span").textContent = `EOP ${d(AX.eop)} – ${d(x1)}, baselines and stations ${d(AX.sinex)} – ${d(x1)} · one-year windows, monthly; windows ending in the selected period${widened ? " (at least three shown)" : ""}`;
    const row = (label, cells, acKey) => {
      const tr = document.createElement("tr");
      const th = document.createElement("td"); th.textContent = label; tr.append(th);
      if (acKey) window.IvsStats.withRole(th, acKey);
      for (const [vals, unit, name, ax] of cells) {
        const td = document.createElement("td");
        if (vals) spark(td, sl(vals), ends, unit, name, h, AX[ax || "eop"], x1); else { td.textContent = "–"; td.className = "sp"; }
        tr.append(td);
      }
      return tr;
    };
    // IVS combined: one row per session type, the same columns as the ACs (pole and nutation as
    // the quadratic mean of their two components)
    const qm = (a, b) => (a && b ? a.map((x, k) => (x !== null && b[k] !== null ? Math.sqrt((x * x + b[k] * b[k]) / 2) : null)) : null);
    const types = evo.types.filter((t) => f.types.includes(t));
    // against the ribbon's EOP reference (C04 or finals; IVS / median count as C04); the baselines are the same
    const fin = f.ref === "FINALS" && evo.ivs_finals;
    $("evo-ivs-title").textContent = `IVS combined (vs ${fin ? "finals" : "C04"})`;
    table("evo-ivs", ["Type", ...COLS], types.map((t) => {
      const s = fin ? { ...(evo.ivs[t] || {}), ...(evo.ivs_finals[t] || {}) } : evo.ivs[t] || {};
      return row(t, [[qm(s.xpol, s.ypol), "µas", `IVS ${t} pole`], [s.ut1, "µs", `IVS ${t} UT1`], [qm(s.dx, s.dy), "µas", `IVS ${t} nutation`],
        [s.blr, "mm", `IVS ${t} baselines at 6000 km`, "sinex"]]);
    }));
    // ACs
    const name = (k) => ((data.acs.find((a) => a.key === k) || {}).name || k.toUpperCase());
    const acs = Object.keys(evo.acs).filter((k) => f.acs.includes(k)).sort((a, b) => window.IvsStats.acCompare(name(a), name(b)));
    table("evo-acs", ["AC", ...COLS], acs.map((k) => {
      const s = evo.acs[k];
      return row(name(k), [[s.pole, "µas", `${name(k)} pole`], [s.ut1, "µs", `${name(k)} UT1`], [s.nut, "µas", `${name(k)} nutation`], [s.blr, "mm", `${name(k)} baselines at 6000 km`, "sinex"]], k);
    }));
    // stations: active ones first (latest window), then by name
    const last = (a) => { for (let k = a.length - 1; k >= 0; k--) if (a[k] !== null) return k; return -1; };
    const sts = Object.entries(evo.stations).sort(([, p], [, q]) => (last(sl(q.up)) >= ends.length - 3) - (last(sl(p.up)) >= ends.length - 3) || p.name.localeCompare(q.name));
    table("evo-sta", ["Station", "Up [mm]", "Baselines [mm]"], sts.map(([, s]) => row(s.name, [[s.up, "mm", `${s.name} Up`, "sinex"], [s.blr, "mm", `${s.name} baselines at 6000 km`, "sinex"]])));
  }

  window.IvsEvo = { render };
})();
