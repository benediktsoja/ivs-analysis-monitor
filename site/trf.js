// IVS Analysis Monitor: Stations and Baselines views from data/trf.json.
(function () {
  "use strict";
  const { summarize, median, errorScale } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  const MIN_N = 5;
  const COMP = { e: "East", n: "North", u: "Up" };
  let pickSta = null, pickBl = null;  // {ac, key} of the selected series
  let blChoices = null;  // Map ac -> baselines shown in the panels (detail picker)

  // Rows of one series inside the filter window, optionally without outliers beyond 5 robust σ.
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

  // Tables: rows are {combined, cells: [text...], keys: [sort value...]}; clicking a header sorts
  // by that column (again: reverse). Sort state is kept per table.
  const sortState = {};
  let rerender = null;
  function fillTable(id, rows) {
    const st = sortState[id];
    if (st) {
      rows.sort((a, b) => window.IvsStats.compare(a.keys[st.col], b.keys[st.col], st.asc));
    }
    const table = $(id);
    table.querySelectorAll("thead tr:last-child th").forEach((th, k) => {
      th.classList.toggle("sorted", !!st && st.col === k);
      th.classList.toggle("asc", !!st && st.col === k && st.asc);
      window.IvsStats.sortable(th, !!st && st.col === k, !!st && st.asc);
      if (!th.dataset.bound) {
        th.dataset.bound = "1";
        th.addEventListener("click", () => {
          const cur = sortState[id];
          sortState[id] = { col: k, asc: cur && cur.col === k ? !cur.asc : k === 0 };
          if (rerender) rerender();
        });
      }
    });
    const tb = table.querySelector("tbody");
    tb.replaceChildren();
    for (const r of rows) {
      const tr = document.createElement("tr");
      if (r.combined) tr.className = "combined";
      r.cells.forEach((c, k) => {
        const td = document.createElement("td");
        td.textContent = c;
        if (r.tips && r.tips[k]) td.title = r.tips[k];
        tr.append(td);
      });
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
      r.k = {};
      for (const c of ["e", "n", "u"]) {
        const w = window_(trf, s, f, c, "s" + c);
        r[c] = w.st;
        r.k[c] = errorScale(w.pts.map((p) => p.v), w.pts.map((p) => p.s));
        r["f" + c] = median(w.pts.map((p) => p.s));
      }
      if (r.u && r.u.n >= MIN_N) stats.set(s.ac + "|" + s.st, r);
    }
    // summary table
    fillTable("sta-summary", acs.map((a) => {
      const rs = [...stats.entries()].filter(([k]) => k.startsWith(a.key + "|")).map(([, v]) => v);
      // One formal-error scale factor per AC: median over its stations and components.
      const kc = Object.fromEntries(["e", "n", "u"].map((c) => [c, median(rs.map((r) => r.k[c]))]));
      const k = median(rs.flatMap((r) => ["e", "n", "u"].map((c) => r.k[c])));
      const fu = median(rs.map((r) => r.fu));
      const keys = [a.name, rs.length, rs.reduce((p, r) => p + r.u.n, 0),
        ...["e", "n", "u"].map((c) => median(rs.map((r) => r[c].wrms))), k, fu, fu * k];
      return {
        combined: a.key === trf.combined_ac, keys,
        cells: [a.name, String(keys[1]), String(keys[2]), ...keys.slice(3, 6).map((x) => h.fmt(x, 1)),
          h.fmt(k, 2), h.fmt(fu, 1), h.fmt(fu * k, 1)],
        tips: [, , , , , , `E ×${h.fmt(kc.e, 2)} · N ×${h.fmt(kc.n, 2)} · U ×${h.fmt(kc.u, 2)}`],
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
      colorscale: [[0, h.css("--seq-1")], [0.5, h.css("--seq-2")], [1, h.css("--seq-3")]],
      colorbar: { title: { text: "mm", side: "right" }, thickness: 10, outlinewidth: 0 },
    }], h.baseLayout({
      height: 80 + 22 * stList.length, margin: { l: 90, r: 16, t: 30, b: 16 },
      xaxis: { side: "top", type: "category" }, yaxis: { autorange: "reversed", type: "category" },
    }), h.config);
    if (!pickSta || !stats.has(pickSta.ac + "|" + pickSta.key)) {
      const first = [...stats.keys()].find((k) => k.split("|")[1] === stList[0]);
      pickSta = first ? { ac: first.split("|")[0], key: stList[0] } : null;
    }
    const choices = new Map(acs.map((a) => [a.key, []]));
    for (const k of stats.keys()) { const [a, st] = k.split("|"); if (choices.has(a)) choices.get(a).push(st); }
    const draw = () => {
      fillPicker("sta", trf, choices, (st) => `${staName(trf, st)} (${st.slice(0, 4)})`, pickSta, (p) => { pickSta = p; draw(); });
      renderStaDetail(trf, f, h, byKey);
    };
    // a click in the heatmap goes through the same path (keeps the pickers in step)
    $("c-sta-matrix").removeAllListeners?.("plotly_click");
    $("c-sta-matrix").on("plotly_click", (ev) => {
      const pt = ev.points[0];
      pickSta = { ac: acs[pt.pointNumber[1]].key, key: stList[pt.pointNumber[0]] };
      draw();
    });
    draw();
  }

  // Detail pickers (AC, series): the keyboard way to what clicking the heatmap / a point does.
  // choices: Map ac -> [series keys]; name(key) the label; cur {ac, key}; onPick({ac, key}).
  function fillPicker(prefix, trf, choices, name, cur, onPick) {
    const selAc = $(prefix + "-pick-ac"), selKey = $(prefix + "-pick-key");
    if (!selAc || !selKey) return;
    const acName = (k) => (trf.acs.find((a) => a.key === k) || {}).name || k;
    const opts = (sel, items, val) => {
      sel.replaceChildren(...items.map(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; return o; }));
      if (val !== undefined) sel.value = val;
    };
    const acs = [...choices.keys()].filter((a) => choices.get(a).length);
    const ac = cur && choices.has(cur.ac) ? cur.ac : acs[0];
    opts(selAc, acs.map((a) => [a, acName(a)]), ac);
    const keys = (a) => (choices.get(a) || []).slice().sort((p, q) => name(p).localeCompare(name(q)));
    opts(selKey, keys(ac).map((k) => [k, name(k)]), cur ? cur.key : undefined);
    selAc.onchange = () => {
      const ks = keys(selAc.value), key = ks.includes(selKey.value) ? selKey.value : ks[0];
      opts(selKey, ks.map((k) => [k, name(k)]), key);
      onPick({ ac: selAc.value, key });
    };
    selKey.onchange = () => onPick({ ac: selAc.value, key: selKey.value });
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
  // WRMS = sqrt(a² + (b·L)²), fitted robustly (least absolute deviations) on a grid:
  // a 0–30 mm in 0.25 mm steps, b 0–15 ppb in 0.05 ppb steps. Single bad baselines would
  // otherwise dominate a least-squares fit. Searched coarse (1 mm, 0.25 ppb) then fine around
  // the best coarse points (±2 coarse steps); same minimum as the full grid (tests/test_site_fit.py).
  // Cached by the exact input (every baseline's length and WRMS): other data, period or filters
  // give another key, so a cached fit can never be stale; the cache lives only in the open page.
  const fitCache = new Map();
  const FIT_TOP = 8;
  function fitAB(points) {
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

  function renderBaselines(trf, f, h) {
    const acs = acList(trf, f);
    const byKey = new Map(trf.bl.map((s) => [s.ac + "|" + s.bl, s]));
    // Repeatability per session type (R1, R4, VO): each is evaluated and fitted separately.
    const systems = h.systems().filter((sys) => f.types.some(sys.has));
    const per = new Map(acs.map((a) => [a.key, Object.fromEntries(systems.map((sys) => [sys.key, []]))]));
    for (const sys of systems) {
      const fs = { ...f, types: f.types.filter(sys.has) };
      for (const s of trf.bl) {
        if (!per.has(s.ac)) continue;
        const w = window_(trf, s, fs, "v", "s");
        if (w.st && w.st.n >= MIN_N) per.get(s.ac)[sys.key].push({ bl: s.bl, L: trf.baselines[s.bl], w: w.st.wrms, n: w.st.n });
      }
    }
    blChoices = new Map(acs.map((a) => [a.key, [...new Set(systems.flatMap((sys) => per.get(a.key)[sys.key].map((x) => x.bl)))]]));
    const fits = new Map(acs.map((a) => [a.key, Object.fromEntries(systems.map((sys) => [sys.key, fitAB(per.get(a.key)[sys.key])]))]));

    // summary table: one block of columns per system
    const head = $("bl-summary").querySelector("thead");
    head.innerHTML = "";
    const r1 = document.createElement("tr"), r2 = document.createElement("tr");
    const th = (text, attrs = {}) => { const e = document.createElement("th"); e.textContent = text; Object.assign(e, attrs); return e; };
    r1.append(th("", {}));
    r2.append(th("AC"));
    for (const sys of systems) {
      const g = th(sys.name, { colSpan: 4 });
      g.className = "group";
      r1.append(g);
      ["Baselines", "a [mm]", "b [ppb]", "Median WRMS [mm]"].forEach((t) => r2.append(th(t)));
    }
    head.append(r1, r2);
    fillTable("bl-summary", acs.map((a) => {
      const keys = [a.name], cells = [a.name];
      for (const sys of systems) {
        const p = per.get(a.key)[sys.key], ft = fits.get(a.key)[sys.key], med = median(p.map((x) => x.w));
        keys.push(p.length, ft ? ft.a : NaN, ft ? ft.b * 1000 : NaN, med);
        cells.push(String(p.length), ft ? ft.a.toFixed(1) : "–", ft ? (ft.b * 1000).toFixed(2) : "–", h.fmt(med, 1));
      }
      return { combined: a.key === trf.combined_ac, keys, cells };
    }));

    const count = (a) => systems.reduce((n, sys) => n + per.get(a.key)[sys.key].length, 0);
    const panels = acs.filter((a) => count(a));
    if (!panels.length) {
      Plotly.purge("c-bl-panels");
      $("c-bl-panels").textContent = "No baseline has 5 or more sessions in this selection.";
      // the IVS combined plot does not depend on the AC selection; the detail has nothing to show
      renderIvsBaselines(trf, f, h, byKey, systems, Math.max(...Object.values(trf.baselines)) * 1.03);
      pickBl = null;
      renderBlDetail(trf, f, h, byKey);
      return;
    }
    const cols = window.innerWidth < 700 ? 1 : window.innerWidth < 1100 ? 2 : 3;
    const rows = Math.ceil(panels.length / cols);
    const grey = h.css("--muted");
    const ivs = per.get(trf.combined_ac);
    const xmax = Math.max(...Object.values(trf.baselines)) * 1.03;
    // Shared scale tied to the typical AC: 2.5 x the median fitted WRMS at the longest baseline
    // (fits of the first selected session type). Points above sit on the top edge.
    const scaleSys = systems[0].key;
    const atMax = panels.map((a) => fits.get(a.key)[scaleSys]).filter(Boolean).map((ft) => Math.sqrt(ft.a ** 2 + (ft.b * xmax) ** 2));
    const ymax = atMax.length ? 2.5 * median(atMax) : 50;
    const top = ymax * 0.985, legend = new Set();
    const height = 90 + 230 * rows;
    const traces = [], annotations = [], layout = h.baseLayout({
      // keep a strip above the first row for the legend, clear of the panel titles
      height, grid: { rows, columns: cols, pattern: "independent", xgap: 0.08, ygap: 0.3,
        domain: { x: [0, 1], y: [0, 1 - 46 / (height - 60)] } },
      margin: { l: 50, r: 16, t: 20, b: 40 }, annotations, showlegend: true,
      legend: { ...h.legendTop, x: 0, xanchor: "left", y: 1, yanchor: "top" },
    });
    panels.forEach((a, k) => {
      const ax = k === 0 ? "" : String(k + 1);
      const labels = [];
      if (a.key !== trf.combined_ac && ivs) {
        const ref = systems.flatMap((sys) => ivs[sys.key]);
        traces.push({ type: "scatter", mode: "markers", xaxis: "x" + ax, yaxis: "y" + ax, name: "IVS combined",
          legendgroup: "ivs", showlegend: !legend.has("ivs"),
          x: ref.map((p) => p.L), y: ref.map((p) => Math.min(p.w, top)), marker: { color: grey, size: 4, opacity: 0.4 },
          hoverinfo: "skip" });
        legend.add("ivs");
      }
      for (const sys of systems) {
        const p = per.get(a.key)[sys.key];
        if (!p.length) continue;
        const off = p.filter((q) => q.w > ymax).length;
        traces.push({ type: "scatter", mode: "markers", xaxis: "x" + ax, yaxis: "y" + ax, name: sys.name,
          legendgroup: sys.key, showlegend: !legend.has(sys.key),
          x: p.map((q) => q.L), y: p.map((q) => Math.min(q.w, top)),
          marker: { color: sys.color, size: 6, symbol: p.map((q) => (q.w > ymax ? "triangle-up" : "circle")) },
          customdata: p.map((q) => [blName(trf, q.bl), q.n, a.key, q.bl, q.w]),
          hovertemplate: `%{customdata[0]}<br>%{x:.0f} km · <b>%{customdata[4]:.1f} mm</b> · N %{customdata[1]}<extra>${a.name} ${sys.name}</extra>` });
        legend.add(sys.key);
        const ft = fits.get(a.key)[sys.key];
        if (ft) {
          const lmax = Math.max(...p.map((q) => q.L)) * 1.02;  // draw each fit only over its own baselines
          const xs = Array.from({ length: 40 }, (_, i) => (lmax * i) / 39);
          traces.push({ type: "scatter", mode: "lines", xaxis: "x" + ax, yaxis: "y" + ax, showlegend: false,
            legendgroup: sys.key, x: xs, y: xs.map((L) => Math.sqrt(ft.a ** 2 + (ft.b * L) ** 2)),
            line: { color: sys.color, width: 2 }, hoverinfo: "skip" });
        }
        // one line per session type: coloured marker, then text in ink (identity is not colour alone)
        labels.push(`<span style="color:${sys.color}">●</span> ${sys.name} ` +
          (ft ? `${ft.a.toFixed(1)} mm + ${(ft.b * 1000).toFixed(2)} ppb` : `${p.length} baselines`) + (off ? ` · ${off} ▲` : ""));
      }
      annotations.push({
        text: `<b>${a.name}</b>`,
        xref: "x" + ax + " domain", yref: "y" + ax + " domain", x: 0, y: 1.02, xanchor: "left", yanchor: "bottom",
        showarrow: false, font: { size: 12, color: h.css("--ink") },
      });
      if (labels.length) annotations.push({
        text: labels.join("<br>"), align: "left",
        xref: "x" + ax + " domain", yref: "y" + ax + " domain", x: 0.015, y: 0.97, xanchor: "left", yanchor: "top",
        showarrow: false, font: { size: 10, color: h.css("--ink-2") },
        bgcolor: h.css("--surface"), opacity: 0.9, borderpad: 3,
      });
      layout["xaxis" + ax] = { range: [0, xmax], gridcolor: h.css("--grid"), title: k >= panels.length - cols ? { text: "km" } : undefined };
      layout["yaxis" + ax] = { range: [0, ymax], gridcolor: h.css("--grid"), title: k % cols === 0 ? { text: "mm" } : undefined };
    });
    Plotly.react("c-bl-panels", traces, layout, h.config);
    $("c-bl-panels").removeAllListeners?.("plotly_click");
    $("c-bl-panels").on("plotly_click", (ev) => {
      const cd = ev.points[0].customdata;
      if (!cd) return;
      pickBl = { ac: cd[2], key: cd[3], user: true };
      renderBlDetail(trf, f, h, byKey);
    });
    renderIvsBaselines(trf, f, h, byKey, systems, xmax);
    const hasPts = (p) => byKey.has(p.ac + "|" + p.key) && window_(trf, byKey.get(p.ac + "|" + p.key), f, "v", "s").pts.length > 0;
    if (!pickBl || !hasPts(pickBl) || (!f.acs.includes(pickBl.ac) && pickBl.ac !== trf.combined_ac)) {
      // Default: the IVS combined solution's baseline with the most sessions (else the first AC).
      const a = panels.find((x) => x.key === trf.combined_ac) || panels[0];
      const best = systems.flatMap((sys) => per.get(a.key)[sys.key]).sort((p, q) => q.n - p.n)[0];
      pickBl = best ? { ac: a.key, key: best.bl, user: false } : null;
    }
    renderBlDetail(trf, f, h, byKey);
  }

  // IVS combined solution only, per session type, independent of the AC selection.
  function renderIvsBaselines(trf, f, h, byKey, systems, xmax) {
    const traces = [];
    let ymax = 0;
    for (const sys of systems) {
      const fs = { ...f, types: f.types.filter(sys.has) };
      const p = [];
      for (const s of trf.bl) {
        if (s.ac !== trf.combined_ac) continue;
        const w = window_(trf, s, fs, "v", "s");
        if (w.st && w.st.n >= MIN_N) p.push({ bl: s.bl, L: trf.baselines[s.bl], w: w.st.wrms, n: w.st.n });
      }
      if (!p.length) continue;
      const ft = fitAB(p);
      const fitTxt = ft ? ` · ${ft.a.toFixed(1)} mm + ${(ft.b * 1000).toFixed(2)} ppb · ${p.length} baselines` : ` · ${p.length} baselines`;
      traces.push({ type: "scatter", mode: "markers", name: sys.name + fitTxt, legendgroup: sys.key,
        x: p.map((q) => q.L), y: p.map((q) => q.w), marker: { color: sys.color, size: 7 },
        customdata: p.map((q) => [blName(trf, q.bl), q.n, trf.combined_ac, q.bl, q.w]),
        hovertemplate: `%{customdata[0]}<br>%{x:.0f} km · <b>%{y:.1f} mm</b> · N %{customdata[1]}<extra>IVS ${sys.name}</extra>` });
      if (ft) {
        const lmax = Math.max(...p.map((q) => q.L)) * 1.02;
        const xs = Array.from({ length: 60 }, (_, i) => (lmax * i) / 59);
        traces.push({ type: "scatter", mode: "lines", legendgroup: sys.key, showlegend: false, hoverinfo: "skip",
          x: xs, y: xs.map((L) => Math.sqrt(ft.a ** 2 + (ft.b * L) ** 2)), line: { color: sys.color, width: 2.5 } });
        ymax = Math.max(ymax, 2.5 * Math.sqrt(ft.a ** 2 + (ft.b * lmax) ** 2));
      }
    }
    if (!traces.length) {
      Plotly.purge("c-bl-ivs");
      $("c-bl-ivs").textContent = "No IVS combined baselines with 5 or more sessions in this selection.";
      return;
    }
    // points above the scale are shown on the top edge
    for (const t of traces) {
      if (t.mode !== "markers" || !ymax) continue;
      t.marker.symbol = t.y.map((v) => (v > ymax ? "triangle-up" : "circle"));
      t.y = t.y.map((v) => Math.min(v, ymax * 0.985));
    }
    Plotly.react("c-bl-ivs", traces, h.baseLayout({
      showlegend: true, legend: { ...h.legendTop, x: 0, xanchor: "left" },
      margin: { l: 56, r: 16, t: 44, b: 44 },
      xaxis: { title: { text: "baseline length [km]" }, range: [0, xmax], gridcolor: h.css("--grid") },
      yaxis: { title: { text: "WRMS [mm]" }, range: [0, ymax || undefined], rangemode: "tozero", gridcolor: h.css("--grid") },
    }), h.config);
    $("c-bl-ivs").removeAllListeners?.("plotly_click");
    $("c-bl-ivs").on("plotly_click", (ev) => {
      const cd = ev.points[0].customdata;
      if (!cd) return;
      pickBl = { ac: cd[2], key: cd[3], user: true };
      renderBlDetail(trf, f, h, byKey);
    });
  }

  function renderBlDetail(trf, f, h, byKey) {
    if (blChoices) fillPicker("bl", trf, blChoices, (k) => blName(trf, k), pickBl, (p) => { pickBl = { ...p, user: true }; renderBlDetail(trf, f, h, byKey); });
    if (!pickBl) return renderDetail("c-bl-detail", trf, null, null, [], f, h, "Baseline time series", "bl-detail-title");
    const s = byKey.get(pickBl.ac + "|" + pickBl.key);
    const ref = pickBl.ac === trf.combined_ac ? null : byKey.get(trf.combined_ac + "|" + pickBl.key);
    const acName = (trf.acs.find((a) => a.key === pickBl.ac) || {}).name || pickBl.ac;
    renderDetail("c-bl-detail", trf, s, ref, [["v", "s", "Length"]], f, h,
      `${pickBl.user ? "Selected" : "Example"} baseline: ${blName(trf, pickBl.key)} (${trf.baselines[pickBl.key]} km) · ${acName}` +
      (ref ? " (grey: IVS combined)" : "") + (pickBl.user ? "" : " — click a point above to choose another"),
      "bl-detail-title");
  }

  // ---- frame parameters (7-parameter Helmert w.r.t. ITRF2020-u2024 per AC solution) ---------
  const FRAME = { tx: ["Tx", "mm", 1], ty: ["Ty", "mm", 1], tz: ["Tz", "mm", 1], rx: ["Rx", "mas", 3], ry: ["Ry", "mas", 3],
    rz: ["Rz", "mas", 3], sc: ["Scale", "ppb", 2] };
  function renderFrame(trf, f, h) {
    if (!trf.frame) { $("c-frame").textContent = "No frame parameters in trf.json (rebuild)."; return; }
    const S = trf.sessions, types = new Set(f.types), rsd = (v) => { const m = median(v); return 1.4826 * median(v.map((x) => Math.abs(x - m))); };
    const sel = trf.frame.filter((x) => f.acs.includes(x.ac)).map((x) => {
      const k = x.i.map((i, j) => j).filter((j) => { const m = S.mjd[x.i[j]]; return m >= f.from && m < f.to && types.has(S.type[x.i[j]]); });
      return { x, k, name: (trf.acs.find((a) => a.key === x.ac) || {}).name || x.ac };
    }).filter((r) => r.k.length);
    const keys = Object.keys(FRAME);
    fillTable("frame-summary", sel.map(({ x, k, name }) => {
      const med = keys.map((p) => median(k.map((j) => x[p][j])));
      const sd = keys.map((p) => rsd(k.map((j) => x[p][j])));
      const ssc = median(k.map((j) => x.ssc[j]));
      return {
        combined: x.ac === trf.combined_ac, keys: [name, k.length, ...med, sd[6], ssc],
        cells: [name, String(k.length), ...med.map((v, q) => (v >= 0 ? "+" : "") + h.fmt(v, FRAME[keys[q]][2])), h.fmt(sd[6], 2), h.fmt(ssc, 2)],
        tips: [, , ...sd.map((v, q) => `robust scatter ${h.fmt(v, FRAME[keys[q]][2])} ${FRAME[keys[q]][1]}`)],
      };
    }));
    const p = $("frame-param").value || "sc", [label, unit] = FRAME[p];
    // T and R exist only for constrained solutions (see the note); NaN/null elsewhere
    const kp = (x, k) => k.filter((j) => Number.isFinite(x[p][j]));
    const all = sel.flatMap(({ x, k }) => kp(x, k).map((j) => x[p][j]));
    if (!all.length) { Plotly.purge("c-frame"); $("c-frame").textContent = "No solutions in this selection."; return; }
    const m = median(all), half = Math.max(6 * rsd(all), 1e-3);
    const traces = sel.map(({ x, k: k0, name }, q) => {
      const k = kp(x, k0);
      if (!k.length) return null;
      const comb = x.ac === trf.combined_ac;
      return {
        type: "scatter", mode: "markers", name, x: k.map((j) => h.mjdToDate(S.mjd[x.i[j]])),
        y: k.map((j) => Math.min(m + half, Math.max(m - half, x[p][j]))),
        marker: { size: comb ? 7 : 5, color: comb ? h.css("--ink") : h.palette(q).color, opacity: comb ? 1 : 0.7,
          symbol: k.map((j) => (x[p][j] > m + half ? "triangle-up" : x[p][j] < m - half ? "triangle-down" : comb ? "circle" : h.palette(q).symbol)) },
        customdata: k.map((j) => [S.code[x.i[j]].toUpperCase(), x[p][j], x["s" + p][j], x.n[j]]),
        hovertemplate: `<b>${name}</b> %{customdata[0]} %{x|%Y-%m-%d}<br>${label} %{customdata[1]:.3f} ± %{customdata[2]:.3f} ${unit}<br>%{customdata[3]} datum stations<extra></extra>`,
      };
    }).filter(Boolean);
    Plotly.react("c-frame", traces, h.baseLayout({
      showlegend: true, legend: h.legendTop, margin: { l: 56, r: 16, t: 30, b: 36 },
      xaxis: { type: "date", gridcolor: h.css("--grid") },
      yaxis: { title: { text: `${label} [${unit}]` }, range: [m - 1.05 * half, m + 1.05 * half], gridcolor: h.css("--grid"), zerolinecolor: h.css("--axis") },
    }), h.config);
  }

  function render(view, trf, f, h) {
    rerender = () => render(view, trf, f, h);
    if (view === "sta") { renderStations(trf, f, h); renderFrame(trf, f, h); }
    else renderBaselines(trf, f, h);
  }

  // Select the series shown in the detail plot (used by links from the dashboard).
  function pick(view, ac, key) {
    if (view === "sta") pickSta = { ac, key };
    else pickBl = { ac, key, user: true };
  }

  document.addEventListener("DOMContentLoaded", () => {
    const el = document.getElementById("frame-param");
    if (el) el.addEventListener("change", () => { if (rerender) rerender(); });
  });

  window.IvsTrf = { render, pick };
})();
