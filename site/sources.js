// IVS Analysis Monitor: Sources tab (radio source positions of the AC session solutions) from data/sources.json.
// Offsets from one common reference position per source, in mas on the sky (dRA·cos δ, dDec); the consensus of the
// ACs per session is the "ACo" series of this tab (weighted median with robust clipping, see ivsmon/sources.py).
(function () {
  "use strict";
  const { median, compare, sortable, acCompare, acKey, withRole } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  const MIN_N = 5;          // sessions of a source and AC in the period
  const CLIP = 5;           // robust sigmas: outlier flag
  const FLOOR = 0.1;        // mas: floor of the robust scatter in the outlier test
  let src = null, loading = null, failed = null;
  let pick = null;          // selected source name
  let mode = "val";         // detail plot: "val" offsets from the reference, "diff" AC − ACo
  let sortSt = { col: 3, asc: false }, sortSum = null;
  let rerender = null;

  function prepare(d) {
    const u = d.unit;
    d.bySrc = new Map();    // source -> Map(ac -> series with decoded numbers)
    d.cons = new Map();     // source -> Map(session idx -> {a, d})
    for (const s of d.series) {
      const dec = (v) => v.map((x) => (x === null ? NaN : x * u));
      s.A = dec(s.a); s.D = dec(s.d); s.SA = dec(s.sa); s.SD = dec(s.sd);
      if (!d.bySrc.has(s.src)) d.bySrc.set(s.src, new Map());
      d.bySrc.get(s.src).set(s.ac, s);
      if (s.ac === d.check_ac) d.cons.set(s.src, new Map(s.i.map((i, k) => [i, { a: s.A[k], d: s.D[k] }])));
    }
    d.acByKey = new Map(d.acs.map((a, k) => [a.key, { ...a, q: k }]));
    return d;
  }

  const rsd = (v) => { const m = median(v); return 1.4826 * median(v.map((x) => Math.abs(x - m))); };
  const rms = (v, m) => Math.sqrt(v.reduce((p, x) => p + (x - m) ** 2, 0) / v.length);

  // Points of a series inside the period and the selected session types: {k, i, a, d, sa, sd, ra, rd} (ra, rd: minus ACo)
  function points(d, s, f) {
    const S = d.sessions, types = new Set(f.types), cons = d.cons.get(s.src), out = [];
    for (let k = 0; k < s.i.length; k++) {
      const i = s.i[k];
      if (S.mjd[i] < f.from || S.mjd[i] >= f.to || !types.has(S.type[i])) continue;
      const c = cons && cons.get(i);
      out.push({ k, i, a: s.A[k], d: s.D[k], sa: s.SA[k], sd: s.SD[k],
        ra: c && Number.isFinite(s.A[k]) ? s.A[k] - c.a : NaN, rd: c && Number.isFinite(s.D[k]) ? s.D[k] - c.d : NaN });
    }
    return out;
  }

  // Scatter of one AC's source (also the ACo consensus): per component the rms of the offset series about its median,
  // after dropping values beyond 5 robust σ when requested. Outliers are counted either way.
  function compStat(vals, robust) {
    const v = vals.filter(Number.isFinite);
    if (v.length < MIN_N) return null;
    const m = median(v), lim = CLIP * Math.max(rsd(v), FLOOR);
    const kept = v.filter((x) => Math.abs(x - m) <= lim);
    const use = robust ? kept : v;
    return { sd: rms(use, median(use)), out: v.length - kept.length, n: v.length, med: median(use) };
  }
  function acStat(d, s, f) {
    const p = points(d, s, f);
    const A = compStat(p.map((x) => x.a), f.robust), D = compStat(p.map((x) => x.d), f.robust);
    const fa = median(p.map((x) => x.sa)), fd = median(p.map((x) => x.sd));
    return { n: p.length, A, D, fa, fd, out: (A ? A.out : 0) + (D ? D.out : 0),
      sd2: A && D ? Math.hypot(A.sd, D.sd) : NaN };
  }

  // Tables: header clicks sort; rows {cells, keys, ac?, cls?, tips?, onclick?}
  function table(id, rows, st, setSt) {
    const t = $(id);
    t.querySelectorAll("thead tr:last-child th").forEach((th, k) => {
      th.classList.toggle("sorted", st.col === k);
      th.classList.toggle("asc", st.col === k && st.asc);
      sortable(th, st.col === k, st.asc);
      if (!th.dataset.bound) {
        th.dataset.bound = "1";
        th.addEventListener("click", () => { const c = st.col === k ? { col: k, asc: !st.asc } : { col: k, asc: k === 0 }; setSt(c); rerender && rerender(); });
      }
    });
    rows.sort((a, b) => compare(a.keys[st.col], b.keys[st.col], st.asc));
    const tb = t.querySelector("tbody");
    tb.replaceChildren();
    for (const r of rows) {
      const tr = document.createElement("tr");
      if (r.combined) tr.className = "combined";
      if (r.sel) tr.style.background = "var(--surface-2, rgba(128,128,128,.15))";
      r.cells.forEach((c, k) => {
        const td = document.createElement("td");
        td.textContent = c;
        if (r.tips && r.tips[k]) td.title = r.tips[k];
        if (k === 0 && r.ac) withRole(td, r.ac);
        tr.append(td);
      });
      if (r.onclick) { tr.style.cursor = "pointer"; tr.addEventListener("click", r.onclick); }
      tb.append(tr);
    }
  }
  const head = (id, cols) => {
    const t = $(id).querySelector("thead");
    if (t.dataset.built === cols.map((c) => c[0]).join("|")) return;
    t.dataset.built = cols.map((c) => c[0]).join("|");
    t.replaceChildren();
    const tr = document.createElement("tr");
    for (const [txt, tip] of cols) { const th = document.createElement("th"); th.textContent = txt; if (tip) th.title = tip; tr.append(th); }
    t.append(tr);
    t.querySelectorAll("th").forEach((th) => delete th.dataset.bound);
  };

  function status(text, bad) {
    const p = $("src-status");
    p.hidden = !text;
    p.textContent = text || "";
    p.className = "note" + (bad ? " flag" : "");
  }

  function render(f, h, redraw) {
    rerender = redraw;
    if (!src) {
      if (!loading && !failed) {
        loading = fetch("data/sources.json", { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
          .then((d) => { src = prepare(d); loading = null; redraw(); })
          .catch((e) => { failed = "No source data yet (data/sources.json: " + e.message + "). The source positions are extracted from the AC SINEX files over several daily runs."; loading = null; redraw(); });
      }
      status(failed || "Loading source positions …", !!failed);
      for (const id of ["src-summary"]) $(id).querySelector("tbody").replaceChildren();
      for (const id of ["c-src-detail", "c-src-off", "c-src-sc", "c-src-sky", "c-src-sky2"]) Plotly.purge(id);
      return;
    }
    status("");
    if (window.IvsSF) window.IvsSF.apply(src.sessions, f);
    const d = src, acs = d.acs.filter((a) => a.has && f.acs.includes(a.key)).sort((p, q) => acCompare(p.name, q.name));
    const stats = new Map();  // ac|src -> stat
    for (const a of acs) for (const [name, m] of d.bySrc) { const s = m.get(a.key); if (s) { const st = acStat(d, s, f); if (st.n >= MIN_N) stats.set(a.key + "|" + name, st); } }
    renderSummary(d, acs, stats, f, h);
    renderSources(d, acs, stats, f, h);
    renderDec(d, acs, stats, f, h);
    renderDetail(d, acs, f, h);
  }

  function renderSummary(d, acs, stats, f, h) {
    const cols = [["AC"], ["Sources", "Sources with at least 5 solutions in the selection"], ["Solutions"],
      ["Scatter RA·cosδ", "Median over the AC's sources of the rms of the source's offset series about its median [mas]"], ["Scatter Dec"],
      ["Scatter 2D", "Median over sources of √((RA·cosδ scatter)² + (Dec scatter)²) [mas]: the combined scatter on the sky"],
      ["Formal err. RA·cosδ", "Median formal error, median over the AC's sources [mas]"], ["Formal err. Dec"],
      ["Error scale", "Scatter (2D) / formal error (2D): above 1 the formal errors are too small. For ACo the error includes the disagreement between the ACs, so it is realistic by construction (about 1)"],
      ["Outliers", "Solutions beyond 5 robust σ of the source's series, share of all solutions"]];
    head("src-summary", cols);
    const rows = acs.map((a) => {
      const ss = [...stats].filter(([k]) => k.startsWith(a.key + "|")).map(([, v]) => v);
      const aco = a.key === d.check_ac;
      const n = ss.reduce((p, s) => p + s.n, 0);
      const fa = median(ss.map((s) => s.fa)), fd = median(ss.map((s) => s.fd));
      const sa = median(ss.map((s) => (s.A ? s.A.sd : NaN))), sdd = median(ss.map((s) => (s.D ? s.D.sd : NaN)));
      const s2 = median(ss.map((s) => s.sd2));
      const es = s2 / median(ss.map((s) => Math.hypot(s.fa, s.fd)));
      const out = (100 * ss.reduce((p, s) => p + s.out, 0)) / Math.max(1, n);
      const keys = [acKey(a.name), ss.length, n, sa, sdd, s2, fa, fd, es, out];
      return { ac: a.key, combined: aco, keys, cells: [a.name, String(ss.length), String(n), h.fmt(sa, 2), h.fmt(sdd, 2), h.fmt(s2, 2),
        h.fmt(fa, 2), h.fmt(fd, 2), h.fmt(es, 2), Number.isFinite(out) ? h.fmt(out, 1) + " %" : "–"] };
    });
    table("src-summary", rows, sortSum || { col: 0, asc: true }, (c) => { sortSum = c; });
  }

  // The source choice for the time series below (sources with enough ACo solutions) and the plots against declination.
  function renderSources(d, acs, stats, f, h) {
    const list = [];
    for (const n of d.bySrc.keys()) {
      const cser = d.bySrc.get(n).get(d.check_ac);
      if (cser && points(d, cser, f).length >= MIN_N) list.push(n);
    }
    list.sort();
    if (!list.length) status("No source has 5 or more solutions in this selection.");
    if (!list.includes(pick)) {
      const cnt = (n) => points(d, d.bySrc.get(n).get(d.check_ac), f).length;
      pick = list.length ? list.reduce((p, q) => (cnt(q) > cnt(p) ? q : p)) : null;
    }
    const sel = $("src-pick-key");
    sel.replaceChildren(...list.map((n) => Object.assign(document.createElement("option"), { value: n, textContent: `${n}  (δ ${d.sources[n][1].toFixed(0)}°)` })));
    sel.value = pick || "";
    sel.onchange = () => { pick = sel.value; rerender(); };
    const md = $("src-pick-mode");
    md.value = mode;
    md.onchange = () => { mode = md.value; rerender(); };
  }

  // Plots against declination: median offset from the reference position and scatter per source and AC; sky map of the
  // consensus offsets. Points are sources; ACo is the teal star. A click selects the source for the time series.
  function bindClick(div) {
    const el = $(div);
    if (el.dataset.bound) return;
    el.dataset.bound = "1";
    el.on("plotly_click", (ev) => { const n = ev.points && ev.points[0] && ev.points[0].customdata && ev.points[0].customdata[0]; if (n && src.bySrc.has(n)) { pick = n; rerender(); } });
  }
  const BIN = 20;  // declination bins [°]
  function renderDec(d, acs, stats, f, h) {
    const comps = [["A", "RA·cosδ"], ["D", "Dec"]];
    // per AC the median over the sources of each declination bin (at least 3 sources); the ACo sources are the points
    const binned = (a, ck, kind) => {
      const bins = new Map();
      for (const [name] of d.bySrc) {
        const st = stats.get(a.key + "|" + name);
        if (!st || !st[ck]) continue;
        const k = Math.min(Math.floor((d.sources[name][1] + 90) / BIN), 180 / BIN - 1);
        if (!bins.has(k)) bins.set(k, []);
        bins.get(k).push(st[ck][kind]);
      }
      const X = [], Y = [], N = [];
      [...bins].sort((p, q) => p[0] - q[0]).forEach(([k, v]) => { if (v.length >= 3) { X.push(-90 + (k + 0.5) * BIN); Y.push(median(v)); N.push(v.length); } });
      return { X, Y, N };
    };
    for (const [id, kind] of [["c-src-off", "med"], ["c-src-sc", "sd"]]) {
      const traces = [], annotations = [], ranges = [];
      comps.forEach(([ck, label], c) => {
        const ax = c === 0 ? "" : String(c + 1), all = [];
        const dom = c === 0 ? 0 : 0.54;
        const real = acs.filter((a) => a.key !== d.check_ac);
        // ACo: one point per source
        const cser = acs.find((a) => a.key === d.check_ac);
        if (cser) {
          const X = [], Y = [], C = [];
          for (const [name] of d.bySrc) {
            const st = stats.get(d.check_ac + "|" + name);
            if (!st || !st[ck]) continue;
            X.push(d.sources[name][1]); Y.push(st[ck][kind]); C.push([name, d.sources[name][2] || "", st[ck].n, st[ck].sd]);
          }
          all.push(...Y);
          traces.push({ type: "scatter", mode: "markers", name: "ACo, single sources", legendgroup: "acos", showlegend: c === 0, xaxis: "x" + ax, yaxis: "y" + ax, x: X, y: Y, customdata: C,
            marker: { size: 5, symbol: "star", color: h.css("--aco"), opacity: 0.3, line: { width: 0 } },
            hovertemplate: `<b>%{customdata[0]}</b> %{customdata[1]}<br>ACo, δ %{x:.0f}°<br>${kind === "med" ? "median offset" : "scatter"} %{y:.2f} mas<br>${kind === "med" ? "scatter %{customdata[3]:.2f} mas · " : ""}N %{customdata[2]}<extra></extra>` });
        }
        if (cser) {
          const bn = binned(cser, ck, kind);
          traces.push({ type: "scatter", mode: "lines+markers", name: "ACo", legendgroup: "aco", showlegend: c === 0, xaxis: "x" + ax, yaxis: "y" + ax, x: bn.X, y: bn.Y, customdata: bn.N.map((n) => [n]),
            line: { width: 3, color: h.css("--aco") }, marker: { size: 9, color: h.css("--aco"), symbol: "star" },
            hovertemplate: `<b>ACo</b> δ %{x:.0f}° (${BIN}° bin)<br>${kind === "med" ? "median offset" : "median scatter"} %{y:.2f} mas<br>%{customdata[0]} sources<extra></extra>` });
        }
        for (const a of real) {
          const q = d.acByKey.get(a.key).q, bn = binned(a, ck, kind);
          all.push(...bn.Y);
          traces.push({ type: "scatter", mode: "lines+markers", name: a.name, legendgroup: a.key, showlegend: c === 0, xaxis: "x" + ax, yaxis: "y" + ax, x: bn.X, y: bn.Y, customdata: bn.N.map((n) => [n]),
            line: { width: 1.4, color: h.palette(q).color }, marker: { size: 5, color: h.palette(q).color, symbol: h.palette(q).symbol },
            hovertemplate: `<b>${a.name}</b> δ %{x:.0f}° (${BIN}° bin)<br>${kind === "med" ? "median offset" : "median scatter"} %{y:.2f} mas<br>%{customdata[0]} sources<extra></extra>` });
        }
        let lo, hi;
        if (kind === "med") { const half = Math.max(1.1 * Math.max(...all.map(Math.abs).filter(Number.isFinite).sort((p, q) => p - q).slice(0, Math.ceil(0.97 * all.length)), 0), 0.3); lo = -half; hi = half; }
        else { lo = 0; const sorted = all.filter(Number.isFinite).sort((p, q) => p - q); hi = Math.max(0.5, (sorted[Math.floor(0.97 * (sorted.length - 1))] || 1) * 1.15); }
        ranges.push([lo, hi]);
        const off = all.filter((v) => v < lo || v > hi).length;
        annotations.push({ text: `<b>${label}</b> [mas]${off ? ` · ${off} off-scale` : ""}`, xref: "paper", yref: "paper", x: dom, y: 1, xanchor: "left", yanchor: "bottom",
          showarrow: false, font: { size: 12, color: h.css("--ink") } });
      });
      const layout = h.baseLayout({
        showlegend: true, legend: { ...h.legendTop, y: 1.2, yanchor: "bottom" }, height: 360, grid: { rows: 1, columns: 2, pattern: "independent", xgap: 0.08 }, annotations,
        margin: { l: 56, r: 16, t: 84, b: 44 },
      });
      ranges.forEach((r, k) => {
        const ax = k === 0 ? "" : String(k + 1);
        layout["xaxis" + ax] = { title: { text: "Declination [°]" }, range: [-95, 95], gridcolor: h.css("--grid"), zerolinecolor: h.css("--axis") };
        layout["yaxis" + ax] = { title: { text: "mas" }, range: r, gridcolor: h.css("--grid"), zerolinecolor: h.css("--axis") };
      });
      Plotly.react(id, traces, layout, h.config);
      bindClick(id);
    }
    // sky maps of the consensus (ACo): size of the median offset, and 2D scatter
    const cs = d.acs.find((a) => a.key === d.check_ac);
    const O = { X: [], Y: [], Z: [], C: [] }, S2 = { X: [], Y: [], Z: [], C: [] };
    if (cs) for (const [name, m] of d.bySrc) {
      const st = stats.get(d.check_ac + "|" + name) || (() => { const s = m.get(d.check_ac); if (!s) return null; const t = acStat(d, s, f); return t.n >= MIN_N ? t : null; })();
      if (!st || !st.A || !st.D) continue;
      const info = d.sources[name], c = [name, info[2] || "", st.A.med, st.D.med, st.n, info[0], st.sd2];
      O.X.push(info[0]); O.Y.push(info[1]); O.Z.push(Math.hypot(st.A.med, st.D.med)); O.C.push(c);
      if (Number.isFinite(st.sd2)) { S2.X.push(info[0]); S2.Y.push(info[1]); S2.Z.push(st.sd2); S2.C.push(c); }
    }
    skyMap("c-src-sky", O, h);
    skyMap("c-src-sky2", S2, h);
  }
  // Aitoff projection as in the CRF plots: RA increases to the left, center at RA 12 h; colour up to the 95th percentile
  function skyMap(id, P, h) {
    const zmax = Math.max(0.3, [...P.Z].sort((p, q) => p - q)[Math.floor(0.95 * (P.Z.length - 1))] || 0.3);
    const lon = (ra) => 180 - ra, grid = h.css("--grid"), ink = h.css("--ink-2") || h.css("--ink");
    const lab = { type: "scattergeo", mode: "text", hoverinfo: "skip", showlegend: false, textfont: { size: 10, color: ink },
      lon: [], lat: [], text: [] };
    for (let hh = 2; hh <= 22; hh += 2) { lab.lon.push(lon(hh * 15)); lab.lat.push(-4); lab.text.push(hh + "h"); }
    for (const dd of [-60, -30, 30, 60]) { lab.lon.push(-176); lab.lat.push(dd); lab.text.push(dd + "°"); }
    Plotly.react(id, [lab, {
      type: "scattergeo", mode: "markers", lon: P.X.map(lon), lat: P.Y, customdata: P.C,
      marker: { size: 7, color: P.Z, cmin: 0, cmax: zmax, colorscale: "Viridis", reversescale: true, line: { width: 0 }, colorbar: { title: { text: "mas" }, thickness: 12, len: 0.8 } },
      hovertemplate: "<b>%{customdata[0]}</b> %{customdata[1]}<br>α %{customdata[5]:.1f}° δ %{lat:.1f}°<br>dRA·cosδ %{customdata[2]:+.2f}, dDec %{customdata[3]:+.2f} mas<br>2D scatter %{customdata[6]:.2f} mas · N %{customdata[4]}<extra></extra>",
    }], h.baseLayout({
      showlegend: false, height: 340, margin: { l: 4, r: 4, t: 4, b: 4 },
      geo: { projection: { type: "aitoff" }, showland: false, showcoastlines: false, showcountries: false, showocean: false, showlakes: false, showrivers: false,
        bgcolor: "rgba(0,0,0,0)", showframe: true, framecolor: h.css("--axis"),
        lonaxis: { range: [-180, 180], showgrid: true, dtick: 30, gridcolor: grid }, lataxis: { range: [-90, 90], showgrid: true, dtick: 30, gridcolor: grid } },
    }), h.config);
    bindClick(id);
  }
  const aco0 = (t) => (t.aco ? 1 : 0);

  function renderDetail(d, acs, f, h) {
    const title = $("src-detail-title");
    if (!pick || !d.bySrc.has(pick)) { title.textContent = "Source time series"; Plotly.purge("c-src-detail"); return; }
    const info = d.sources[pick];
    title.textContent = `${pick}${info[2] ? " (" + info[2] + ")" : ""} · α ${info[0].toFixed(2)}° δ ${info[1].toFixed(2)}° · ` +
      (mode === "diff" ? "AC − ACo" : "offset from ICRF3");
    const S = d.sessions, per = d.bySrc.get(pick);
    const comps = [["a", "ra", "sa", "RA·cosδ"], ["d", "rd", "sd", "Dec"]];
    const traces = [], annotations = [], ranges = [];
    const list = acs.filter((a) => per.has(a.key) && !(mode === "diff" && a.key === d.check_ac));
    comps.forEach(([vk, rk, sk, label], c) => {
      const ax = c === 0 ? "" : String(c + 1);
      const key = mode === "diff" ? rk : vk;
      const data = list.map((a) => ({ a, p: points(d, per.get(a.key), f).filter((x) => Number.isFinite(x[key])) }));
      const all = data.flatMap(({ a, p }) => (mode === "diff" && a.key === d.check_ac ? [] : p.map((x) => x[key])));
      const m = mode === "diff" ? 0 : median(all), half = Math.max(6 * rsd(all) || 0, 1);
      const lo = m - half, hi = m + half;
      ranges.push([lo - 0.04 * half, hi + 0.04 * half]);
      let off = 0;
      for (const { a, p } of data) {
        const aco = a.key === d.check_ac, q = d.acByKey.get(a.key).q, col = aco ? h.css("--aco") : h.palette(q).color;
        off += p.filter((x) => x[key] < lo || x[key] > hi).length;
        traces.push({
          type: "scatter", mode: "markers", name: a.name, legendgroup: a.key, showlegend: c === 0, xaxis: "x", yaxis: "y" + ax,
          x: p.map((x) => h.mjdToDate(S.mjd[x.i])), y: p.map((x) => Math.min(hi, Math.max(lo, x[key]))),
          marker: { size: aco ? 8 : 5, color: col, opacity: aco ? 1 : 0.7, line: { width: 0 },
            symbol: p.map((x) => (x[key] > hi ? "triangle-up" : x[key] < lo ? "triangle-down" : aco ? "star" : h.palette(q).symbol)) },
          customdata: p.map((x) => [S.code[x.i].toUpperCase(), S.type[x.i], x[key], x[c === 0 ? "sa" : "sd"]]),
          hovertemplate: `<b>${a.name}</b> %{customdata[0]} (%{customdata[1]}) %{x|%Y-%m-%d}<br>${mode === "diff" ? "AC − ACo" : label} %{customdata[2]:+.2f} ± %{customdata[3]:.2f} mas<extra></extra>`,
        });
      }
      annotations.push({ text: `<b>${label}</b> [mas]${off ? ` · ${off} off-scale ▲▼` : ""}`, xref: "paper", yref: "y" + ax + " domain", x: 0, y: 1, xanchor: "left", yanchor: "bottom",
        showarrow: false, font: { size: 12, color: h.css("--ink") } });
    });
    const layout = h.baseLayout({
      showlegend: true, legend: h.legendTop, height: 70 + 220 * 2, grid: { rows: 2, columns: 1, pattern: "coupled", ygap: 0.3 }, annotations,
      margin: { l: 56, r: 16, t: 44, b: 36 }, xaxis: { type: "date", gridcolor: h.css("--grid") },
    });
    ranges.forEach((r, k) => { layout["yaxis" + (k === 0 ? "" : k + 1)] = { title: { text: "mas" }, range: r, gridcolor: h.css("--grid"), zerolinecolor: h.css("--axis") }; });
    Plotly.react("c-src-detail", traces, layout, h.config);
  }

  window.IvsSrc = { render };
})();
