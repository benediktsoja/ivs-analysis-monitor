// IVS Analysis Monitor: observation efficiency of the 24h sessions (Operations page). IVS master
// schedule (stations scheduled / removed) and the session analysis reports (observations
// scheduled, correlated, recoverable, used; official IVS report and the ACs' reports).
(function () {
  "use strict";
  const { median } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  const sortState = {};
  let last = null;

  function table(id, head, rows, defaultSort) {
    const t = $(id);
    const st = sortState[id] || defaultSort;
    if (st) rows.sort((a, b) => {
      const x = a.keys[st.col], y = b.keys[st.col];
      if (typeof x !== "string" && (!Number.isFinite(x) || !Number.isFinite(y))) return Number.isFinite(x) ? -1 : Number.isFinite(y) ? 1 : 0;
      const c = typeof x === "string" ? x.localeCompare(y) : x - y;
      return st.asc ? c : -c;
    });
    const tr = document.createElement("tr");
    head.forEach(([label, title], k) => {
      const th = document.createElement("th");
      th.textContent = label; if (title) th.title = title;
      th.classList.toggle("sorted", !!st && st.col === k);
      th.classList.toggle("asc", !!st && st.col === k && st.asc);
      window.IvsStats.sortable(th, !!st && st.col === k, !!st && st.asc);
      th.addEventListener("click", () => {
        const cur = sortState[id] || defaultSort;
        sortState[id] = { col: k, asc: cur && cur.col === k ? !cur.asc : k === 0 };
        if (last) render(...last);
      });
      tr.append(th);
    });
    t.querySelector("thead").replaceChildren(tr);
    t.querySelector("tbody").replaceChildren(...rows.map((r) => {
      const row = document.createElement("tr");
      if (r.combined) row.className = "combined";
      r.cells.forEach((c, k) => {
        const td = document.createElement("td");
        td.textContent = c;
        if (r.cls && r.cls[k]) td.className = r.cls[k];
        if (r.tips && r.tips[k]) td.title = r.tips[k];
        if (k === 0 && r.ac) window.IvsStats.withRole(td, r.ac);  // operational ACs are underlined
        row.append(td);
      });
      return row;
    }));
  }

  const pct = (a, b) => (b ? (100 * a) / b : NaN);
  const live = (M, i) => M.status[i] !== "cancelled" && M.status[i] !== "failed";
  const sum = (a) => a.reduce((p, q) => p + (Number.isFinite(q) ? q : 0), 0);

  const PS_MM = 0.299792458;  // 1 ps of delay in mm (speed of light)
  function render(ops, f, h) {
    last = [ops, f, h];
    const M = ops.master, R = ops.reports || {}, ivs = "ivs";
    if (!M) { $("eff-note").textContent = "No master schedule in ops.json (run a fetch)."; return; }
    const today = Date.now() / 86400e3 + 40587;
    const types = new Set(f.types);
    const sel = [];
    for (let i = 0; i < M.code.length; i++) {
      if (M.mjd[i] >= f.from && M.mjd[i] < f.to && M.mjd[i] <= today && types.has(M.type[i])) sel.push(i);
    }
    const rep = (i) => (R[M.code[i]] || {})[ivs];
    const fmt = h.fmt, d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);

    // ---- per session type
    table("eff-types", [["Type"], ["Sessions", "Scheduled in the period (IVS master schedule)"], ["Cancelled / failed"],
      ["With IVS report"], ["Obs scheduled", "Sum over the sessions with an IVS analysis report"],
      ["Correlated", "Observations in the database, share of scheduled"], ["Recoverable", "Usable in the solution, share of scheduled"],
      ["Used", "Used in the official IVS analysis, share of scheduled"], ["Used per session", "Median over sessions of used / scheduled"],
      ["Session fit [mm]", "Median post-fit WRMS of the IVS analysis: the delay residual [ps] times the speed of light, in mm"], ["Stations", "Median stations per session (scheduled, kept in the schedule)"],
      ["Removed", "Stations removed from scheduled sessions"]],
    f.types.filter((t) => sel.some((i) => M.type[i] === t)).map((t) => {
      const r = sel.filter((i) => M.type[i] === t), l = r.filter((i) => live(M, i)), w = l.filter((i) => rep(i) && rep(i).scheduled);
      const S = sum(w.map((i) => rep(i).scheduled)), C = sum(w.map((i) => rep(i).correlated)),
        V = sum(w.map((i) => rep(i).recoverable)), U = sum(w.map((i) => rep(i).used));
      const per = median(w.map((i) => pct(rep(i).used, rep(i).scheduled)));
      const fit = median(w.map((i) => rep(i).fit_ps ?? NaN)) * PS_MM;
      const nst = median(l.map((i) => M.stations[i].split(" ").filter(Boolean).length));
      const rm = sum(l.map((i) => M.removed[i].split(" ").filter(Boolean).length));
      const keys = [t, r.length, r.length - l.length, w.length, S, pct(C, S), pct(V, S), pct(U, S), per, fit, nst, rm];
      return { keys, cells: [t, String(r.length), String(r.length - l.length), String(w.length), String(S),
        `${fmt(pct(C, S), 0)} %`, `${fmt(pct(V, S), 0)} %`, `${fmt(pct(U, S), 0)} %`, `${fmt(per, 0)} %`, fmt(fit, 1), fmt(nst, 0), String(rm)] };
    }), { col: 0, asc: true });

    // ---- per session plot: used / scheduled and correlated / scheduled
    const pts = sel.filter((i) => rep(i) && rep(i).scheduled).map((i) => {
      const r = rep(i);
      return { i, type: M.type[i], mjd: M.mjd[i], used: pct(r.used, r.scheduled), corr: pct(r.correlated, r.scheduled), r };
    });
    if (!pts.length) {
      Plotly.purge("c-eff");
      $("c-eff").textContent = "No IVS analysis report in this selection yet.";
    } else {
      const legend = new Set(), traces = [];
      traces.push(...h.bySystem(pts, (p) => p.type, (q, sys) => ({
        type: "scatter", mode: "markers", x: q.map((p) => h.mjdToDate(p.mjd)), y: q.map((p) => p.corr),
        marker: { color: sys.color, size: 6, symbol: "circle-open", opacity: 0.6 }, hoverinfo: "skip",
      }), new Set()).map((t) => ({ ...t, showlegend: false, legendgroup: t.legendgroup })));
      traces.push(...h.bySystem(pts, (p) => p.type, (q, sys) => ({
        type: "scatter", mode: "markers", x: q.map((p) => h.mjdToDate(p.mjd)), y: q.map((p) => p.used),
        marker: { color: sys.color, size: 7 },
        customdata: q.map((p) => [M.code[p.i].toUpperCase(), p.type, p.r.scheduled, p.r.correlated, p.r.recoverable, p.r.used,
          p.r.fit_ps == null ? "–" : (p.r.fit_ps * PS_MM).toFixed(1), (p.r.problems || "").slice(0, 220).replace(/(.{70}\S*)\s/g, "$1<br>")]),
        hovertemplate: "<b>%{customdata[0]}</b> (%{customdata[1]}) %{x|%Y-%m-%d}<br>obs scheduled %{customdata[2]} · correlated %{customdata[3]}" +
          "<br>recoverable %{customdata[4]} · used %{customdata[5]} (%{y:.0f} %)<br>session fit %{customdata[6]} mm<br>%{customdata[7]}<extra></extra>",
      }), legend));
      Plotly.react("c-eff", traces, h.baseLayout({
        showlegend: true, legend: h.legendTop, margin: { l: 50, r: 16, t: 30, b: 36 },
        // some reports list more correlated / used observations than were scheduled: shown above 100 %
        yaxis: { title: { text: "% of scheduled observations" }, range: [0, Math.max(100, Math.ceil(Math.max(...pts.flatMap((p) => [p.used, p.corr]).filter(Number.isFinite)) / 10) * 10)], gridcolor: h.css("--grid") },
        shapes: [{ type: "line", xref: "paper", x0: 0, x1: 1, yref: "y", y0: 100, y1: 100, line: { color: h.css("--axis"), width: 1, dash: "dot" } }],
        xaxis: { type: "date", gridcolor: h.css("--grid") },
      }), h.config);
    }

    // ---- stations (official IVS reports; removals from the master schedule)
    const names = ops.station_names || {};
    const st = new Map();
    const get = (n) => { if (!st.has(n)) st.set(n, { n: 0, missed: 0, notcorr: 0, notused: 0, sch: 0, rec: 0, used: 0, removed: 0, last: -Infinity }); return st.get(n); };
    for (const i of sel) {
      if (!live(M, i)) continue;
      for (const c of M.removed[i].split(" ").filter(Boolean)) get(names[c.toLowerCase()] || c).removed++;
      const r = rep(i);
      if (!r || !r.stations) continue;
      for (const [n, [sch, rec, used, flag]] of Object.entries(r.stations)) {
        const e = get(n);
        e.n++; e.sch += sch;
        if (flag === "MISSED") e.missed++;
        else if (flag === "NOT CORR") e.notcorr++;
        else if (flag === "NOT USED") e.notused++;
        if (Number.isFinite(rec)) e.rec += rec;
        if (Number.isFinite(used)) { e.used += used; e.last = Math.max(e.last, M.mjd[i]); }
      }
    }
    table("eff-sta", [["Station"], ["Sessions", "Sessions with the station in the IVS analysis report"],
      ["Removed", "Taken out of a scheduled session before observing (master schedule)"],
      ["Missed", "Scheduled, but did not observe"], ["Not correlated"], ["Not used", "Usable data, all rejected by the analyst"],
      ["Obs scheduled"], ["Recoverable"], ["Used", "Share of the station's scheduled observations used"], ["Last used"]],
    [...st].filter(([, e]) => e.n || e.removed).map(([n, e]) => {
      const u = pct(e.used, e.sch), lost = e.missed + e.notcorr + e.notused;
      return {
        keys: [n, e.n, e.removed, e.missed, e.notcorr, e.notused, e.sch, pct(e.rec, e.sch), u, e.last],
        cells: [n, String(e.n), String(e.removed), String(e.missed), String(e.notcorr), String(e.notused), String(e.sch),
          `${fmt(pct(e.rec, e.sch), 0)} %`, `${fmt(u, 0)} %`, Number.isFinite(e.last) ? d(e.last) : "–"],
        cls: [, , , e.missed ? "flag" : "", e.notcorr ? "flag" : "", e.notused ? "flag" : "", , , u < 30 && e.n >= 3 ? "flag" : ""],
        tips: [, , , , , , , , `${e.used} of ${e.sch} scheduled observations used` + (lost ? ` · ${lost} sessions without usable data` : "")],
      };
    }), { col: 0, asc: true });

    // ---- ACs: their own reports against the official IVS report of the same session
    const acs = (ops.acs || []).filter((a) => f.acs.includes(a.key) && a.key !== ivs);
    table("eff-acs", [["AC"], ["Reports", "Sessions with a contributed analysis report of the AC"],
      ["Used vs IVS", "Median over sessions of the AC's used observations / those of the official IVS analysis"],
      ["Used", "Median share of the scheduled observations the AC used"], ["Session fit [mm]", "Median post-fit WRMS of the AC's analysis: the delay residual [ps] times the speed of light, in mm"],
      ["Fit vs IVS", "Median of the AC's session fit / IVS session fit"]],
    acs.map((a) => {
      const w = sel.filter((i) => R[M.code[i]] && R[M.code[i]][a.key] && rep(i));
      const ac = (i) => R[M.code[i]][a.key];
      const ratio = median(w.map((i) => (rep(i).used ? ac(i).used / rep(i).used : NaN)));
      const used = median(w.map((i) => pct(ac(i).used, ac(i).scheduled || rep(i).scheduled)));
      const fit = median(w.map((i) => ac(i).fit_ps ?? NaN)) * PS_MM;
      const fr = median(w.map((i) => (ac(i).fit_ps && rep(i).fit_ps ? ac(i).fit_ps / rep(i).fit_ps : NaN)));
      return { ac: a.key, keys: [window.IvsStats.acKey(a.name), w.length, ratio, used, fit, fr],
        cells: [a.name, String(w.length), w.length ? `×${fmt(ratio, 3)}` : "–", `${fmt(used, 0)} %`, fmt(fit, 1), w.length ? `×${fmt(fr, 2)}` : "–"] };
    }).filter((r) => r.keys[1] > 0), { col: 0, asc: true });
    $("eff-note").textContent = `${sel.length} sessions scheduled in the period, ${pts.length} with an official IVS analysis report.`;
  }

  window.IvsEff = { render };
})();
