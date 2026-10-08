// IVS Analysis Monitor: Stations and Baselines views from data/trf.json.
(function () {
  "use strict";
  const { summarize, median } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  const MIN_N = 5;
  const COMP = { e: "East", n: "North", u: "Up" };
  let pickSta = null, pickBl = null;  // {ac, key} of the selected series

  // Rows of one series inside the filter window, optionally without >5·WRMS outliers.
  function window_(trf, s, f, vKey, sKey) {
    const S = trf.sessions, types = new Set(f.types);
    let pts = [];
    for (let k = 0; k < s.i.length; k++) {
      const i = s.i[k];
      if (S.mjd[i] < f.from || S.mjd[i] >= f.to || !types.has(S.type[i])) continue;
      pts.push({ i, v: s[vKey][k], s: s[sKey][k] });
    }
    let dropped = 0;
    if (f.robust && pts.length >= 5) {
      // 5 robust standard deviations about the median: unlike a cut at k·WRMS, the threshold
      // itself is not inflated by the outliers it is meant to remove.
      const med = median(pts.map((p) => p.v));
      const rsd = 1.4826 * median(pts.map((p) => Math.abs(p.v - med)));
      if (rsd > 0) {
        const kept = pts.filter((p) => Math.abs(p.v - med) <= 5 * rsd);
        dropped = pts.length - kept.length;
        pts = kept;
      }
    }
    const st = summarize(pts.map((p) => p.v), pts.map((p) => p.s));
    return { pts, st, dropped };
  }

  const acList = (trf, f) => trf.acs.filter((a) => f.acs.includes(a.key));
  const staName = (trf, code) => trf.stations[code] || code;
  const blName = (trf, key) => key.split("-").map((c) => staName(trf, c)).join("–");

  function fillTable(id, rows) {
    const tb = document.querySelector(`#${id} tbody`);
    tb.replaceChildren();
    for (const r of rows) {
      const tr = document.createElement("tr");
      if (r.combined) tr.className = "combined";
      for (const c of r.cells) {
        const td = document.createElement("td");
        td.textContent = c;
        tr.append(td);
      }
      tb.append(tr);
    }
  }

  // ---- time series detail (shared by both views) --------------------------------------
  function renderDetail(div, trf, series, ivsSeries, comps, f, h, title, titleEl) {
    $(titleEl).textContent = title;
    if (!series) {
      Plotly.purge(div);
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = "Select a cell or point above.";
      $(div).replaceChildren(p);
      return;
    }
    const S = trf.sessions, grey = h.css("--muted");
    const traces = [], annotations = [], n = comps.length, legend = new Set();
    const ranges = [];
    comps.forEach(([vKey, sKey, label], k) => {
      const ax = k === 0 ? "" : String(k + 1);
      // Robust range from the selected series: median ± 5 robust standard deviations (at least
      // 3 median formal errors). Points outside are drawn as triangles on the edge.
      const main = window_(trf, series, f, vKey, sKey).pts;
      const vals = main.map((p) => p.v), med = median(vals);
      const half = Math.max(5 * 1.4826 * median(vals.map((v) => Math.abs(v - med))),
        3 * median(main.map((p) => p.s)), 1);
      const lo = med - half, hi = med + half;
      ranges.push([lo - 0.04 * half, hi + 0.04 * half]);
      let off = 0;
      const add = (s, isRef) => {
        if (!s) return;
        const w = window_(trf, s, f, vKey, sKey);
        if (!isRef) off = w.pts.filter((p) => p.v < lo || p.v > hi).length;
        const trace = (pts, sys) => ({
          type: "scatter", mode: "markers", xaxis: "x", yaxis: "y" + ax,
          x: pts.map((p) => h.mjdToDate(S.mjd[p.i])), y: pts.map((p) => Math.min(hi, Math.max(lo, p.v))),
          error_y: isRef ? undefined : { type: "data", array: pts.map((p) => (p.v < lo || p.v > hi ? 0 : p.s)), color: sys.soft, thickness: 1, width: 0 },
          marker: { color: isRef ? grey : sys.color, size: isRef ? 5 : 6, opacity: isRef ? 0.6 : 1,
            symbol: pts.map((p) => (p.v > hi ? "triangle-up" : p.v < lo ? "triangle-down" : "circle")) },
          customdata: pts.map((p) => [S.code[p.i].toUpperCase(), p.s, S.type[p.i], p.v]),
          hovertemplate: `<b>%{customdata[3]:+.1f} mm</b> ± %{customdata[1]:.1f}<br>%{customdata[0]} (%{customdata[2]})<br>%{x|%Y-%m-%d}<extra>${isRef ? "IVS" : ""}</extra>`,
        });
        if (isRef) {
          if (w.pts.length) traces.push({ ...trace(w.pts, {}), name: "IVS combined", legendgroup: "ivs", showlegend: !legend.has("ivs") });
          legend.add("ivs");
        } else {
          traces.push(...h.bySystem(w.pts, (p) => S.type[p.i], trace, legend));
        }
        if (!isRef) {
          annotations.push({
            text: `<b>${label}</b>  WRMS ${h.fmt(w.st && w.st.wrms, 1)} mm · N ${w.st ? w.st.n : 0}` +
              (off ? ` · ${off} off-scale ▲▼` : "") + (w.dropped ? ` · ${w.dropped} rejected` : ""),
            xref: "paper", yref: "y" + ax + " domain", x: 0, y: 1, xanchor: "left", yanchor: "bottom",
            showarrow: false, font: { size: 12, color: h.css("--ink") },
          });
        }
      };
      add(series, false);
      add(ivsSeries, true);
    });
    const layout = h.baseLayout({
      showlegend: true, legend: h.legendTop,
      height: 70 + 170 * n, grid: { rows: n, columns: 1, pattern: "coupled", ygap: 0.3 }, annotations,
      margin: { l: 56, r: 16, t: 44, b: 36 }, xaxis: { type: "date", gridcolor: h.css("--grid") },
    });
    comps.forEach((_, k) => {
      layout["yaxis" + (k === 0 ? "" : k + 1)] = { title: { text: "mm" }, range: ranges[k], gridcolor: h.css("--grid"), zerolinecolor: h.css("--axis") };
    });
    Plotly.react(div, traces, layout, h.config);
  }

  // ---- Stations ---------------------------------------------------------------------
  function renderStations(trf, f, h) {
    const acs = acList(trf, f);
    const byKey = new Map(trf.pos.map((s) => [s.ac + "|" + s.st, s]));
    const stats = new Map();  // ac|st -> {e,n,u: summary}
    for (const s of trf.pos) {
      if (!f.acs.includes(s.ac)) continue;
      const r = {};
      for (const c of ["e", "n", "u"]) r[c] = window_(trf, s, f, c, "s" + c).st;
      if (r.u && r.u.n >= MIN_N) stats.set(s.ac + "|" + s.st, r);
    }
    // summary table
    fillTable("sta-summary", acs.map((a) => {
      const rs = [...stats.entries()].filter(([k]) => k.startsWith(a.key + "|")).map(([, v]) => v);
      return {
        combined: a.key === trf.combined_ac,
        cells: [a.name, String(rs.length), String(rs.reduce((p, r) => p + r.u.n, 0)),
          ...["e", "n", "u"].map((c) => h.fmt(median(rs.map((r) => r[c].wrms)), 1))],
      };
    }));
    // heatmap: stations (rows) x ACs (columns)
    const stCount = new Map();
    for (const [k, r] of stats) { const st = k.split("|")[1]; stCount.set(st, (stCount.get(st) || 0) + r.u.n); }
    const stList = [...stCount.keys()].sort((p, q) => stCount.get(q) - stCount.get(p));
    const comp = f.comp;
    $("sta-matrix-title").textContent = `WRMS ${COMP[comp]} per station and AC [mm]`;
    if (!stList.length) {
      Plotly.purge("c-sta-matrix");
      $("c-sta-matrix").textContent = "No station has 5 or more solutions in this selection.";
      renderDetail("c-sta-detail", trf, null, null, [], f, h, "Station time series", "sta-detail-title");
      return;
    }
    const z = stList.map((st) => acs.map((a) => { const r = stats.get(a.key + "|" + st); return r ? r[comp].wrms : null; }));
    const text = z.map((row) => row.map((v) => (v === null ? "" : v.toFixed(1))));
    const hover = stList.map((st) => acs.map((a) => {
      const r = stats.get(a.key + "|" + st);
      return r ? `${staName(trf, st)} · ${a.name}<br>E ${r.e.wrms.toFixed(1)}  N ${r.n.wrms.toFixed(1)}  U ${r.u.wrms.toFixed(1)} mm<br>${r.u.n} solutions` : "";
    }));
    const zs = z.flat().filter((v) => v !== null).sort((p, q) => p - q);
    const zmax = zs[Math.floor(zs.length * 0.95)] || 1;
    Plotly.react("c-sta-matrix", [{
      type: "heatmap", x: acs.map((a) => a.name), y: stList.map((st) => staName(trf, st)), z,
      text, texttemplate: "%{text}", textfont: { size: 10 }, customdata: hover,
      hovertemplate: "%{customdata}<extra></extra>", xgap: 2, ygap: 2, zmin: 0, zmax,
      colorscale: [[0, "#cde2fb"], [0.5, "#5598e7"], [1, "#104281"]],
      colorbar: { title: { text: "mm", side: "right" }, thickness: 10, outlinewidth: 0 },
    }], h.baseLayout({
      height: 80 + 22 * stList.length, margin: { l: 90, r: 16, t: 30, b: 16 },
      xaxis: { side: "top", type: "category" }, yaxis: { autorange: "reversed", type: "category" },
    }), h.config);
    $("c-sta-matrix").removeAllListeners?.("plotly_click");
    $("c-sta-matrix").on("plotly_click", (ev) => {
      const pt = ev.points[0];
      pickSta = { ac: acs[pt.pointNumber[1]].key, key: stList[pt.pointNumber[0]] };
      renderStaDetail(trf, f, h, byKey);
    });
    if (!pickSta || !stats.has(pickSta.ac + "|" + pickSta.key)) {
      const first = [...stats.keys()].find((k) => k.split("|")[1] === stList[0]);
      pickSta = first ? { ac: first.split("|")[0], key: stList[0] } : null;
    }
    renderStaDetail(trf, f, h, byKey);
  }

  function renderStaDetail(trf, f, h, byKey) {
    if (!pickSta) return renderDetail("c-sta-detail", trf, null, null, [], f, h, "Station time series", "sta-detail-title");
    const s = byKey.get(pickSta.ac + "|" + pickSta.key);
    const ref = pickSta.ac === trf.combined_ac ? null : byKey.get(trf.combined_ac + "|" + pickSta.key);
    const acName = (trf.acs.find((a) => a.key === pickSta.ac) || {}).name || pickSta.ac;
    renderDetail("c-sta-detail", trf, s, ref, [["e", "se", "East"], ["n", "sn", "North"], ["u", "su", "Up"]], f, h,
      `${staName(trf, pickSta.key)} (${pickSta.key.slice(0, 4)}) · ${acName}` + (ref ? " (grey: IVS combined)" : ""),
      "sta-detail-title");
  }

  // ---- Baselines --------------------------------------------------------------------
  function fitAB(points) {
    // WRMS = sqrt(a² + (b·L)²), fitted robustly (least absolute deviations) on a grid:
    // a 0–30 mm in 0.25 mm steps, b 0–15 ppb in 0.05 ppb steps. Single bad baselines would
    // otherwise dominate a least-squares fit.
    if (points.length < 5) return null;
    let best = null;
    for (let ia = 0; ia <= 120; ia++) {
      const a = ia * 0.25, a2 = a * a;
      for (let ib = 0; ib <= 300; ib++) {
        const b = ib * 0.05e-3;  // mm per km
        let cost = 0;
        for (const p of points) cost += Math.abs(p.w - Math.sqrt(a2 + (b * p.L) ** 2));
        if (!best || cost < best.cost) best = { a, b, cost };
      }
    }
    return best;  // a mm, b mm/km (×1000 = ppb)
  }

  function renderBaselines(trf, f, h) {
    const acs = acList(trf, f);
    const byKey = new Map(trf.bl.map((s) => [s.ac + "|" + s.bl, s]));
    const per = new Map(acs.map((a) => [a.key, []]));
    for (const s of trf.bl) {
      if (!per.has(s.ac)) continue;
      const w = window_(trf, s, f, "v", "s");
      if (w.st && w.st.n >= MIN_N) per.get(s.ac).push({ bl: s.bl, L: trf.baselines[s.bl], w: w.st.wrms, n: w.st.n });
    }
    const fits = new Map(acs.map((a) => [a.key, fitAB(per.get(a.key))]));
    fillTable("bl-summary", acs.map((a) => {
      const p = per.get(a.key), ft = fits.get(a.key);
      return {
        combined: a.key === trf.combined_ac,
        cells: [a.name, String(p.length), ft ? ft.a.toFixed(1) : "–", ft ? (ft.b * 1000).toFixed(2) : "–",
          h.fmt(median(p.map((x) => x.w)), 1)],
      };
    }));

    const panels = acs.filter((a) => per.get(a.key).length);
    if (!panels.length) {
      Plotly.purge("c-bl-panels");
      $("c-bl-panels").textContent = "No baseline has 5 or more sessions in this selection.";
      return;
    }
    const cols = window.innerWidth < 700 ? 1 : window.innerWidth < 1100 ? 2 : 3;
    const rows = Math.ceil(panels.length / cols);
    const color = h.css("--series"), grey = h.css("--muted");
    const ivs = per.get(trf.combined_ac) || [];
    const xmax = Math.max(...Object.values(trf.baselines)) * 1.03;
    // Shared scale tied to the typical AC: 2.5 x the median fitted WRMS at the longest baseline.
    // Weak ACs and single bad baselines do not stretch it; points above sit on the top edge.
    const atMax = panels.map((a) => fits.get(a.key)).filter(Boolean).map((ft) => Math.sqrt(ft.a ** 2 + (ft.b * xmax) ** 2));
    const allW = panels.flatMap((a) => per.get(a.key).map((p) => p.w)).sort((p, q) => p - q);
    const ymax = atMax.length ? 2.5 * median(atMax) : (allW[Math.floor(allW.length * 0.9)] || 10) * 1.2;
    const traces = [], annotations = [], layout = h.baseLayout({
      height: 40 + 230 * rows, grid: { rows, columns: cols, pattern: "independent", xgap: 0.08, ygap: 0.28 },
      margin: { l: 50, r: 16, t: 24, b: 40 }, annotations,
    });
    panels.forEach((a, k) => {
      const ax = k === 0 ? "" : String(k + 1);
      if (a.key !== trf.combined_ac && ivs.length) {
        traces.push({ type: "scatter", mode: "markers", xaxis: "x" + ax, yaxis: "y" + ax,
          x: ivs.map((p) => p.L), y: ivs.map((p) => Math.min(p.w, ymax * 0.985)), marker: { color: grey, size: 4, opacity: 0.45 },
          hoverinfo: "skip" });
      }
      const p = per.get(a.key);
      const top = ymax * 0.985, off = p.filter((q) => q.w > ymax).length;
      traces.push({ type: "scatter", mode: "markers", xaxis: "x" + ax, yaxis: "y" + ax,
        x: p.map((q) => q.L), y: p.map((q) => Math.min(q.w, top)),
        marker: { color, size: 6, symbol: p.map((q) => (q.w > ymax ? "triangle-up" : "circle")) },
        customdata: p.map((q) => [blName(trf, q.bl), q.n, a.key, q.bl, q.w]),
        hovertemplate: `%{customdata[0]}<br>%{x:.0f} km · <b>%{customdata[4]:.1f} mm</b> · N %{customdata[1]}<extra>${a.name}</extra>` });
      const ft = fits.get(a.key);
      if (ft) {
        const xs = Array.from({ length: 50 }, (_, i) => (xmax * i) / 49);
        traces.push({ type: "scatter", mode: "lines", xaxis: "x" + ax, yaxis: "y" + ax, x: xs,
          y: xs.map((L) => Math.sqrt(ft.a ** 2 + (ft.b * L) ** 2)), line: { color: h.css("--ink-2"), width: 1.5 },
          hoverinfo: "skip" });
      }
      annotations.push({
        text: `<b>${a.name}</b>` + (ft ? `  a ${ft.a.toFixed(1)} mm · b ${(ft.b * 1000).toFixed(2)} ppb` : "") +
          (off ? ` · ${off} above ${ymax.toFixed(0)} mm ▲` : ""),
        xref: "x" + ax + " domain", yref: "y" + ax + " domain", x: 0, y: 1.02, xanchor: "left", yanchor: "bottom",
        showarrow: false, font: { size: 12, color: h.css("--ink") },
      });
      layout["xaxis" + ax] = { range: [0, xmax], gridcolor: h.css("--grid"), title: k >= panels.length - cols ? { text: "km" } : undefined };
      layout["yaxis" + ax] = { range: [0, ymax], gridcolor: h.css("--grid"), title: k % cols === 0 ? { text: "mm" } : undefined };
    });
    layout.showlegend = false;
    Plotly.react("c-bl-panels", traces, layout, h.config);
    $("c-bl-panels").removeAllListeners?.("plotly_click");
    $("c-bl-panels").on("plotly_click", (ev) => {
      const cd = ev.points[0].customdata;
      if (!cd) return;
      pickBl = { ac: cd[2], key: cd[3] };
      renderBlDetail(trf, f, h, byKey);
    });
    if (!pickBl || !byKey.has(pickBl.ac + "|" + pickBl.key) || !f.acs.includes(pickBl.ac)) {
      const a = panels.find((x) => x.key !== trf.combined_ac) || panels[0];
      const best = per.get(a.key).sort((p, q) => q.n - p.n)[0];
      pickBl = best ? { ac: a.key, key: best.bl } : null;
    }
    renderBlDetail(trf, f, h, byKey);
  }

  function renderBlDetail(trf, f, h, byKey) {
    if (!pickBl) return renderDetail("c-bl-detail", trf, null, null, [], f, h, "Baseline time series", "bl-detail-title");
    const s = byKey.get(pickBl.ac + "|" + pickBl.key);
    const ref = pickBl.ac === trf.combined_ac ? null : byKey.get(trf.combined_ac + "|" + pickBl.key);
    const acName = (trf.acs.find((a) => a.key === pickBl.ac) || {}).name || pickBl.ac;
    renderDetail("c-bl-detail", trf, s, ref, [["v", "s", "Length"]], f, h,
      `${blName(trf, pickBl.key)} (${trf.baselines[pickBl.key]} km) · ${acName}` + (ref ? " (grey: IVS combined)" : ""),
      "bl-detail-title");
  }

  function render(view, trf, f, h) {
    if (view === "sta") renderStations(trf, f, h);
    else renderBaselines(trf, f, h);
  }

  window.IvsTrf = { render };
})();
