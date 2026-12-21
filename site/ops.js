// IVS Analysis Monitor: Operations view (contribution, weighting, timeliness, scale) from data/ops.json.
(function () {
  "use strict";
  const { median } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  let sort = { k: "name", asc: true };
  let last = null;

  function quantile(xs, q) {
    const a = xs.filter(Number.isFinite).sort((p, r) => p - r);
    if (!a.length) return NaN;
    const pos = (a.length - 1) * q, lo = Math.floor(pos);
    return a[lo] + (a[Math.min(lo + 1, a.length - 1)] - a[lo]) * (pos - lo);
  }
  const mean = (xs) => { const a = xs.filter(Number.isFinite); return a.length ? a.reduce((p, q) => p + q, 0) / a.length : NaN; };
  const std = (xs) => {
    const a = xs.filter(Number.isFinite), m = mean(a);
    return a.length > 1 ? Math.sqrt(a.reduce((p, q) => p + (q - m) ** 2, 0) / (a.length - 1)) : NaN;
  };

  function select(ops, f) {
    const S = ops.sessions, C = ops.cells, types = new Set(f.types), acs = new Set(f.acs);
    const keep = new Set();
    for (let i = 0; i < S.code.length; i++) {
      if (S.mjd[i] >= f.from && S.mjd[i] < f.to && types.has(S.type[i])) keep.add(i);
    }
    // AC order as everywhere (alphabetical, the combination last); ops.acs itself is indexed by the cells
    const rows = ops.acs.filter((a) => acs.has(a.key)).sort((p, q) => window.IvsStats.acCompare(p.name, q.name)).map((a) => ({ ac: a, cells: [] }));
    const byIdx = new Map(rows.map((r) => [ops.acs.indexOf(r.ac), r]));
    for (let k = 0; k < C.i.length; k++) {
      const r = byIdx.get(C.a[k]);
      if (!r || !keep.has(C.i[k])) continue;
      r.cells.push({
        i: C.i[k], st: C.st[k], w: C.w[k], vf: C.vf[k], nobs: C.nobs[k],
        sc: C.sc[k], scs: C.scs[k], lat: C.lat[k],
      });
    }
    return { rows, sessions: [...keep].sort((p, q) => S.mjd[p] - S.mjd[q] || p - q) };
  }

  function num(x) { return x === null || x === undefined ? NaN : x; }

  function renderTable(rows, h, nSessions) {
    const items = rows.map((r) => {
      const c = r.cells, combined = c.filter((x) => x.st === 1), delivered = c.filter((x) => x.st > 0);
      return {
        name: r.ac.name, key: r.ac.key, sessions: delivered.length, combined: combined.length,
        share: c.length ? (100 * delivered.length) / c.length : NaN,
        late: c.filter((x) => x.st === 2).length,
        notcomb: c.filter((x) => x.st === 3).length,
        noproto: c.filter((x) => x.st === 4).length,
        lat50: median(c.map((x) => num(x.lat))), lat90: quantile(c.map((x) => num(x.lat)), 0.9),
        w: median(combined.map((x) => num(x.w))), vf: median(combined.map((x) => num(x.vf))),
        sc: mean(combined.map((x) => num(x.sc))), scs: std(combined.map((x) => num(x.sc))),
      };
    });
    items.sort((a, b) => sort.k === "name" ? (sort.asc ? 1 : -1) * window.IvsStats.acCompare(a.name, b.name) : window.IvsStats.compare(a[sort.k], b[sort.k], sort.asc));
    document.querySelectorAll("#ops-stats th").forEach((th) => {
      th.classList.toggle("sorted", th.dataset.k === sort.k);
      th.classList.toggle("asc", th.dataset.k === sort.k && sort.asc);
      window.IvsStats.sortable(th, th.dataset.k === sort.k, sort.asc);
    });
    const tb = document.querySelector("#ops-stats tbody");
    tb.replaceChildren();
    for (const it of items) {
      const tr = document.createElement("tr");
      const cells = [it.name, String(it.sessions), String(it.combined), h.fmt(it.share, 0) + " %",
        String(it.late), String(it.notcomb), String(it.noproto), h.fmt(it.lat50, 0), h.fmt(it.lat90, 0), h.fmt(it.w), h.fmt(it.vf),
        h.fmt(it.sc), h.fmt(it.scs)];
      cells.forEach((c, k) => {
        const td = document.createElement("td");
        td.textContent = c;
        if (k === 0) window.IvsStats.withRole(td, it.key);  // operational ACs are underlined
        if (k === 5 && it.notcomb > 0) { td.classList.add("flag"); td.title = "Arrived before the combination but not used"; }
        tr.append(td);
      });
      tb.append(tr);
    }
  }

  function renderMatrix(ops, sel, h) {
    const S = ops.sessions;
    const x = sel.sessions.map((i) => S.code[i].toUpperCase());
    const col = new Map(sel.sessions.map((i, k) => [i, k]));
    const y = sel.rows.map((r) => r.ac.name);
    const z = sel.rows.map(() => new Array(x.length).fill(null));
    const text = sel.rows.map(() => new Array(x.length).fill(""));
    sel.rows.forEach((r, j) => {
      for (const c of r.cells) {
        const k = col.get(c.i);
        z[j][k] = c.st;
        const d = h.mjdToDate(S.mjd[c.i]).toISOString().slice(0, 10);
        const ca = S.combined_after[c.i];
        text[j][k] = `<b>${ops.status[c.st]}</b><br>${S.code[c.i].toUpperCase()} (${S.type[c.i]}) ${d}` +
          (ca !== null ? `<br>combination run after ${ca} d` : "") +
          (c.w !== null ? `<br>weight ${c.w}` : "") + (c.vf !== null ? `<br>variance factor ${c.vf}` : "") +
          (c.nobs !== null ? `<br>${c.nobs} obs` : "") + (c.sc !== null ? `<br>scale ${c.sc} ± ${c.scs} ppb` : "") +
          (c.lat !== null ? `<br>arrived after ${c.lat} d` : "");
      }
    });
    const none = h.css("--grid"), comb = h.css("--series"), late = h.css("--warn"), unused = h.css("--critical"),
      noproto = h.css("--muted");
    Plotly.react("c-matrix", [{
      type: "heatmap", x, y, z, text, hoverinfo: "text", hovertemplate: "%{text}<extra>%{y}</extra>",
      zmin: 0, zmax: 4, showscale: false, xgap: 1, ygap: 2,
      colorscale: [[0, none], [0.19, none], [0.2, comb], [0.39, comb], [0.4, late], [0.59, late],
        [0.6, unused], [0.79, unused], [0.8, noproto], [1, noproto]],
    }], h.baseLayout({
      height: 84 + 24 * Math.max(y.length, 1),
      margin: { l: 56, r: 16, t: 52, b: 24 },
      xaxis: { type: "category", showticklabels: false, ticks: "" },
      yaxis: { autorange: "reversed", type: "category" },
      annotations: [{
        xref: "paper", yref: "paper", x: 0, y: 1.0, yanchor: "bottom", showarrow: false, align: "left",
        text: `<span style="color:${comb}">■</span> combined   <span style="color:${late}">■</span> arrived after the combination   ` +
          `<span style="color:${unused}">■</span> arrived in time, not combined   ` +
          `<span style="color:${noproto}">■</span> submitted, no protocol (before 2023)<br>` +
          `<span style="color:${none}">■</span> no contribution     ${x.length} sessions, time runs left → right`,
      }],
    }), h.config);
  }

  function renderBox(div, rows, key, unit, h, onlyCombined, maxX) {
    const color = h.css("--series");
    const traces = rows.map((r) => ({
      type: "box", orientation: "h", name: r.ac.name,
      x: r.cells.filter((c) => !onlyCombined || c.st === 1).map((c) => c[key]).filter((v) => v !== null),
      marker: { color, size: 4 }, line: { color, width: 1.5 }, fillcolor: h.css("--series-soft"),
      boxpoints: "outliers", hovertemplate: `%{x} ${unit}<extra>${r.ac.name}</extra>`,
    })).filter((t) => t.x.length);
    if (!traces.length) return empty(div, "No data for this selection.");
    Plotly.react(div, traces, h.baseLayout({
      yaxis: { autorange: "reversed", gridcolor: h.css("--grid") },
      xaxis: { title: { text: unit }, gridcolor: h.css("--grid"), zerolinecolor: h.css("--axis"), zerolinewidth: 1.5,
        range: maxX ? [0, maxX] : undefined },
      margin: { l: 56, r: 16, t: 8, b: 44 },
    }), h.config);
  }

  function renderVf(ops, sel, h) {
    const S = ops.sessions, legend = new Set();
    const panels = sel.rows.map((r) => ({ r, pts: r.cells.filter((c) => c.st === 1 && c.vf !== null) })).filter((p) => p.pts.length);
    if (!panels.length) return empty("c-vf", "No variance factors for this selection (protocols exist from 2023).");
    const n = panels.length, traces = [], annotations = [];
    const all = panels.flatMap((p) => p.pts.map((c) => c.vf));
    // Robust common range so a few extreme sessions do not flatten every panel.
    const top = Math.min(Math.max(2, (quantile(all, 0.95) || 2) * 1.3), 5);
    const over = (p) => p.pts.filter((c) => c.vf > top).length;
    panels.forEach((p, k) => {
      const ax = k === 0 ? "" : String(k + 1);
      traces.push(...h.bySystem(p.pts, (c) => S.type[c.i], (pts, sys) => ({
        type: "scatter", mode: "markers", xaxis: "x", yaxis: "y" + ax,
        x: pts.map((c) => h.mjdToDate(S.mjd[c.i])), y: pts.map((c) => c.vf),
        marker: { color: sys.color, size: 6 }, customdata: pts.map((c) => `${S.code[c.i].toUpperCase()} (${S.type[c.i]})`),
        hovertemplate: `<b>%{y:.2f}</b><br>%{customdata}<br>%{x|%Y-%m-%d}<extra>${p.r.ac.name}</extra>`,
      }), legend));
      annotations.push({
        text: `<b>${p.r.ac.name}</b>  median ${h.fmt(median(p.pts.map((c) => c.vf)))}` +
          (over(p) ? ` · ${over(p)} above ${h.fmt(top, 1)}` : ""),
        xref: "paper", yref: "y" + ax + " domain", x: 0, y: 1, xanchor: "left", yanchor: "bottom",
        showarrow: false, font: { size: 12, color: h.css("--ink") },
      });
    });
    const layout = h.baseLayout({
      showlegend: true, legend: h.legendTop,
      height: 70 + 110 * n, grid: { rows: n, columns: 1, pattern: "coupled", ygap: 0.4 }, annotations,
      margin: { l: 56, r: 16, t: 44, b: 36 }, xaxis: { type: "date", gridcolor: h.css("--grid") },
      shapes: panels.map((_, k) => ({
        type: "line", xref: "paper", x0: 0, x1: 1, yref: "y" + (k === 0 ? "" : k + 1), y0: 1, y1: 1,
        line: { color: h.css("--axis"), width: 1.5 },
      })),
    });
    panels.forEach((_, k) => { layout["yaxis" + (k === 0 ? "" : k + 1)] = { range: [0, top], gridcolor: h.css("--grid") }; });
    Plotly.react("c-vf", traces, layout, h.config);
  }

  // Plotly with no traces still draws empty axes; show a short note instead.
  function empty(div, msg) {
    Plotly.purge(div);
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = msg;
    $(div).replaceChildren(p);
  }

  function render(ops, f, h) {
    last = [ops, f, h];
    const sel = select(ops, f);
    renderTable(sel.rows, h, sel.sessions.length);
    $("ops-title").textContent = `Contribution, weighting and timeliness by AC · ${sel.sessions.length} sessions with a protocol`;
    renderMatrix(ops, sel, h);
    renderBox("c-lat", sel.rows, "lat", "days", h, false, 120);  // later arrivals are reprocessing
    renderBox("c-scale", sel.rows, "sc", "ppb", h, true);
    renderVf(ops, sel, h);
  }

  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("#ops-stats th").forEach((th) =>
      th.addEventListener("click", () => {
        sort = { k: th.dataset.k, asc: sort.k === th.dataset.k ? !sort.asc : th.dataset.k === "name" };
        if (last) render(...last);
      }));
  });

  window.IvsOps = { render };
})();
