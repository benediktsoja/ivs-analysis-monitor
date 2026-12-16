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

  // Scatter of one AC's source about the consensus: per component the rms about the median difference, after dropping
  // values beyond 5 robust σ when requested. Outliers are counted either way.
  function compStat(vals, robust) {
    const v = vals.filter(Number.isFinite);
    if (v.length < MIN_N) return null;
    const m = median(v), lim = CLIP * Math.max(rsd(v), FLOOR);
    const kept = v.filter((x) => Math.abs(x - m) <= lim);
    const use = robust ? kept : v;
    return { sd: rms(use, median(use)), out: v.length - kept.length, n: v.length };
  }
  function acStat(d, s, f) {
    const p = points(d, s, f);
    const A = compStat(p.map((x) => x.ra), f.robust), D = compStat(p.map((x) => x.rd), f.robust);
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
      for (const id of ["src-summary", "src-table"]) $(id).querySelector("tbody").replaceChildren();
      Plotly.purge("c-src-detail");
      return;
    }
    status("");
    const d = src, acs = d.acs.filter((a) => a.has && f.acs.includes(a.key)).sort((p, q) => acCompare(p.name, q.name));
    const stats = new Map();  // ac|src -> stat
    for (const a of acs) for (const [name, m] of d.bySrc) { const s = m.get(a.key); if (s) { const st = acStat(d, s, f); if (st.n >= MIN_N) stats.set(a.key + "|" + name, st); } }
    renderSummary(d, acs, stats, f, h);
    renderSources(d, acs, stats, f, h);
    renderDetail(d, acs, f, h);
  }

  function renderSummary(d, acs, stats, f, h) {
    const cols = [["AC"], ["Sources", "Sources with at least 5 solutions in the selection"], ["Solutions"],
      ["Formal err. RA·cosδ", "Median formal error, median over the AC's sources [mas]"], ["Formal err. Dec"],
      ["Scatter RA·cosδ", "Median over sources of the rms of AC − ACo [mas]"], ["Scatter Dec"],
      ["Scatter 2D", "Median over sources of √(RA² + Dec²) of the scatter [mas]"],
      ["Error scale", "Scatter (2D) / formal error (2D): above 1 the formal errors are too small (the consensus contains the AC itself, so this is a lower limit)"],
      ["Outliers", "Solutions beyond 5 robust σ of the AC − ACo differences, share of all solutions"]];
    head("src-summary", cols);
    const rows = acs.map((a) => {
      const ss = [...stats].filter(([k]) => k.startsWith(a.key + "|")).map(([, v]) => v);
      const aco = a.key === d.check_ac;
      const n = ss.reduce((p, s) => p + s.n, 0);
      const fa = median(ss.map((s) => s.fa)), fd = median(ss.map((s) => s.fd));
      const sa = aco ? NaN : median(ss.map((s) => (s.A ? s.A.sd : NaN))), sdd = aco ? NaN : median(ss.map((s) => (s.D ? s.D.sd : NaN)));
      const s2 = aco ? NaN : median(ss.map((s) => s.sd2));
      const es = aco ? NaN : s2 / median(ss.map((s) => Math.hypot(s.fa, s.fd)));
      const out = aco ? NaN : (100 * ss.reduce((p, s) => p + s.out, 0)) / Math.max(1, n);
      const keys = [acKey(a.name), ss.length, n, fa, fd, sa, sdd, s2, es, out];
      return { ac: a.key, combined: aco, keys, cells: [a.name, String(ss.length), String(n), h.fmt(fa, 2), h.fmt(fd, 2),
        h.fmt(sa, 2), h.fmt(sdd, 2), h.fmt(s2, 2), h.fmt(es, 2), Number.isFinite(out) ? h.fmt(out, 1) + " %" : "–"] };
    });
    table("src-summary", rows, sortSum || { col: 0, asc: true }, (c) => { sortSum = c; });
  }

  function renderSources(d, acs, stats, f, h) {
    const names = [...d.bySrc.keys()];
    const real = acs.filter((a) => a.key !== d.check_ac);
    head("src-table", [["Source", "IERS name; click a row for its time series"], ["Dec [°]"], ["Solutions", "ACo (consensus) values in the selection"],
      ["Scatter 2D", "Median over the selected ACs of √(RA² + Dec²) of the scatter of AC − ACo [mas]"], ["Worst AC", "AC with the largest 2D scatter"],
      ["Outliers", "AC solutions beyond 5 robust σ of AC − ACo, all selected ACs"], ...real.map((a) => [a.name + " 2D", `${a.name}: 2D scatter of AC − ACo [mas]`])]);
    const rows = [];
    for (const n of names) {
      const cs = d.cons.get(n), cser = d.bySrc.get(n).get(d.check_ac);
      const nc = cser ? points(d, cser, f).length : 0;
      if (nc < MIN_N) continue;
      const per = real.map((a) => stats.get(a.key + "|" + n));
      const vals = per.map((s) => (s ? s.sd2 : NaN));
      const fin = vals.filter(Number.isFinite);
      if (!fin.length) continue;
      const worst = vals.indexOf(Math.max(...fin));
      const out = per.reduce((p, s) => p + (s ? s.out : 0), 0);
      const dec = d.sources[n][1];
      rows.push({ keys: [n, dec, nc, median(fin), real[worst].name, out, ...vals], sel: n === pick,
        cells: [n, h.fmt(dec, 0), String(nc), h.fmt(median(fin), 2), real[worst].name + " " + h.fmt(vals[worst], 1), String(out), ...vals.map((v) => h.fmt(v, 2))],
        tips: [d.sources[n][2] || "", , , , , , ...real.map(() => "")],
        onclick: () => { pick = n; rerender(); } });
    }
    if (!rows.length) { $("src-table").querySelector("tbody").replaceChildren(); status("No source has 5 or more solutions in this selection."); }
    table("src-table", rows, sortSt, (c) => { sortSt = c; });
    const sel = $("src-pick-key");
    const list = rows.map((r) => r.keys[0]).sort();
    if (!list.includes(pick)) pick = rows.length ? [...rows].sort((p, q) => q.keys[2] - p.keys[2])[0].keys[0] : null;
    sel.replaceChildren(...list.map((n) => Object.assign(document.createElement("option"), { value: n, textContent: `${n}  (δ ${d.sources[n][1].toFixed(0)}°)` })));
    sel.value = pick || "";
    sel.onchange = () => { pick = sel.value; rerender(); };
    const md = $("src-pick-mode");
    md.value = mode;
    md.onchange = () => { mode = md.value; rerender(); };
  }

  function renderDetail(d, acs, f, h) {
    const title = $("src-detail-title");
    if (!pick || !d.bySrc.has(pick)) { title.textContent = "Source time series"; Plotly.purge("c-src-detail"); return; }
    const info = d.sources[pick];
    title.textContent = `${pick}${info[2] ? " (" + info[2] + ")" : ""} · α ${info[0].toFixed(2)}° δ ${info[1].toFixed(2)}° · ` +
      (mode === "diff" ? "AC − ACo" : "offset from the reference position");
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
