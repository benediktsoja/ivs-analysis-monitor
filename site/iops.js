// IVS Analysis Monitor: Intensives / Operations. IVS master schedule (eopi.json "master") and the
// sessions each AC's newest eopi series contains.
(function () {
  "use strict";
  const { median } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  const sortState = {};
  let last = null, deliveredCache = null;

  // AC key -> Set of session codes with a UT1 solution (any reference).
  function delivered(eopi) {
    if (deliveredCache && deliveredCache.src === eopi) return deliveredCache.map;
    const map = new Map(eopi.acs.map((a) => [a.key, new Set()]));
    for (const s of eopi.series) for (const i of s.i) map.get(s.ac).add(eopi.sessions.code[i]);
    deliveredCache = { src: eopi, map };
    return map;
  }

  // Sortable table: head = [[label, title]], rows = [{cells: [text], keys: [sort value], cls: [class]}].
  function table(id, head, rows, defaultSort) {
    const t = $(id);
    const st = sortState[id] || defaultSort;
    if (st) rows.sort((a, b) => window.IvsStats.compare(a.keys[st.col], b.keys[st.col], st.asc));
    const tr = document.createElement("tr");
    head.forEach(([label, title], k) => {
      const th = document.createElement("th");
      th.textContent = label; if (title) th.title = title;
      if (rows.length && rows[0].cls && rows[0].cls[k] === "wrap") th.classList.add("wrap");  // text column: left-aligned header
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

  function render(eopi, f, h, ops) {
    last = [eopi, f, h, ops];
    // full station names (IVS 8-character names) from the 24h master schedule; the codes are two letters
    const nm = (c) => (ops && ops.station_names && ops.station_names[c.toLowerCase()]) || c;
    const M = eopi.master, today = Date.now() / 86400e3 + 40587;
    const types = new Set(f.types);
    const rows = [];
    for (let i = 0; i < M.code.length; i++) {
      if (M.mjd[i] >= f.from && M.mjd[i] < f.to && M.mjd[i] <= today && types.has(M.type[i])) rows.push(i);
    }
    const dlv = delivered(eopi);
    const acs = eopi.acs.filter((a) => f.acs.includes(a.key));
    const correlated = rows.filter((i) => live(M, i) && M.state[i] >= 2);
    const nAc = new Map(rows.map((i) => [i, acs.filter((a) => dlv.get(a.key).has(M.code[i])).length]));
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);
    $("iops-title").textContent = `Intensive solutions by AC · ${correlated.length} correlated sessions`;
    $("iops-types").textContent = `Session types: ${f.types.join(", ") || "none selected"}`;

    // ACs (the number of sessions is the same for all: it is in the title)
    table("iops-acs", [["AC"], ["Delivered", "Correlated sessions with a solution of the AC"],
      ["Share", "Delivered / correlated sessions of the session types the AC delivered for"],
      ["Latest solution"], ["Session types", "Session types the AC delivered for"]],
    acs.map((a) => {
      const set = dlv.get(a.key);
      const mine = correlated.filter((i) => set.has(M.code[i]));
      const progs = [...new Set(mine.map((i) => M.type[i]))];
      const own = correlated.filter((i) => progs.includes(M.type[i])).length;
      const lastM = mine.length ? Math.max(...mine.map((i) => M.mjd[i])) : NaN;
      return {
        ac: a.key, keys: [window.IvsStats.acKey(a.name), mine.length, pct(mine.length, own), lastM, progs.length],
        cells: [a.name, String(mine.length), own ? h.fmt(pct(mine.length, own), 0) + " %" : "–",
          Number.isFinite(lastM) ? d(lastM) : "–", progs.join(", ") || "–"],
        cls: [, , , , "wrap"],
      };
    }), { col: 0, asc: true });

    // Latency (OPAR listings): database and AC Intensive SINEX, hours after the session end
    const L = eopi.latency || { db: {}, sinex: {} };
    const end = (i) => M.mjd[i] + (M.hours[i] || 0) / 24;
    const hrs = (t, i) => 24 * (t - end(i));
    const latRow = (name, get, rel) => {
      const v = correlated.map((i) => [i, get(M.code[i])]).filter(([, t]) => Number.isFinite(t)).map(([i, t]) => hrs(t, i));
      const a = rel ? correlated.map((i) => [get(M.code[i]), L.db[M.code[i]]]).filter(([t, b]) => Number.isFinite(t) && Number.isFinite(b)).map(([t, b]) => 24 * (t - b)) : [];
      const q = window.IvsStats.quantile;
      const w24 = pct(v.filter((x) => x <= 24).length, v.length);
      return {
        keys: [rel ? name : " " + name, v.length, median(v), q(v, 0.9), w24, rel ? median(a) : NaN],  // database first
        cells: [name, String(v.length), h.fmt(median(v), 1), h.fmt(q(v, 0.9), 1), v.length ? h.fmt(w24, 0) + " %" : "–", rel && a.length ? h.fmt(median(a), 1) : "–"],
        cls: [, , median(v) > 48 ? "flag" : ""],
      };
    };
    const latAcs = acs.filter((a) => L.sinex[a.key]);
    table("iops-lat", [["File"], ["Sessions", "Correlated sessions in the selection with a time"],
      ["Median [h]", "Hours from the session end"], ["90 % [h]"], ["Within 24 h"], ["After database [h]", "Median hours from the database to the AC's SINEX"]],
    [latRow("Database (vgosDB)", (c) => L.db[c], false), ...latAcs.map((a) => latRow(`${a.name} SINEX`, (c) => L.sinex[a.key][c], true))], { col: 0, asc: true });
    const latPts = [];
    for (const i of correlated) {
      const c = M.code[i];
      if (Number.isFinite(L.db[c])) latPts.push({ s: "Database", i, h: hrs(L.db[c], i) });
      for (const a of latAcs) if (Number.isFinite(L.sinex[a.key][c])) latPts.push({ s: a.name, i, h: hrs(L.sinex[a.key][c], i) });
    }
    if (!latPts.length) {
      Plotly.purge("c-iops-lat");
      $("c-iops-lat").textContent = "No submission times in this selection (run a fetch).";
    } else {
      const groups = ["Database", ...latAcs.map((a) => a.name)];
      Plotly.react("c-iops-lat", groups.map((g, k) => {
        const q = latPts.filter((p) => p.s === g);
        return {
          type: "scatter", mode: "markers", name: g, x: q.map((p) => h.mjdToDate(M.mjd[p.i])), y: q.map((p) => Math.max(p.h, 0.1)),
          marker: { size: g === "Database" ? 6 : 5, color: g === "Database" ? h.css("--c-other") : h.palette(k - 1).color, opacity: 0.75, symbol: g === "Database" ? "square" : "circle" },
          customdata: q.map((p) => [M.code[p.i].toUpperCase(), M.type[p.i], p.h]),
          hovertemplate: `<b>${g}</b> %{customdata[0]} (%{customdata[1]})<br>%{x|%Y-%m-%d}: %{customdata[2]:.1f} h after the session<extra></extra>`,
        };
      }), h.baseLayout({
        showlegend: true, legend: h.legendTop, margin: { l: 56, r: 16, t: 30, b: 36 },
        xaxis: { type: "date", gridcolor: h.css("--grid") },
        yaxis: { type: "log", title: { text: "hours after the session" }, tickvals: [1, 3, 6, 12, 24, 48, 96, 240, 720], gridcolor: h.css("--grid") },
      }), h.config);
    }

    // Programmes
    const progs = f.types.filter((t) => rows.some((i) => M.type[i] === t));
    table("iops-prog", [["Session type"], ["Scheduled"], ["Cancelled / failed"], ["Observed"], ["Correlated"], ["Analysed"],
      ["With AC solution"], ["ACs per session", "Median over correlated sessions"], ["Stations per session", "Median"],
      ["Database after", "Median hours from the session end to the database at OPAR"], ["Correlator"], ["Analysis"]],
    progs.map((t) => {
      const r = rows.filter((i) => M.type[i] === t), l = r.filter((i) => live(M, i));
      const n = (k) => l.filter((i) => M.state[i] >= k).length;
      const withSol = l.filter((i) => nAc.get(i) > 0).length;
      const corr = l.filter((i) => M.state[i] >= 2);
      const uniq = (k) => [...new Set(r.map((i) => M[k][i]).filter(Boolean))].join(", ");
      const vals = [r.length, r.length - l.length, n(1), n(2), n(3), withSol];
      const dbl = median(corr.filter((i) => Number.isFinite(L.db[M.code[i]])).map((i) => hrs(L.db[M.code[i]], i)));
      return {
        keys: [t, ...vals, median(corr.map((i) => nAc.get(i))), median(l.map((i) => M.stations[i].split(" ").filter(Boolean).length)), dbl, uniq("correlator"), uniq("analysis")],
        cells: [t, ...vals.map((v, k) => (k === 0 ? String(v) : `${v} (${h.fmt(pct(v, k === 1 ? r.length : l.length), 0)} %)`)),
          h.fmt(median(corr.map((i) => nAc.get(i))), 0), h.fmt(median(l.map((i) => M.stations[i].split(" ").filter(Boolean).length)), 0),
          Number.isFinite(dbl) ? `${h.fmt(dbl, 1)} h` : "–", uniq("correlator"), uniq("analysis")],
      };
    }), { col: 1, asc: false });

    // Matrix: ACs x correlated sessions
    const cols = correlated.slice().sort((p, q) => M.mjd[p] - M.mjd[q]);
    if (!cols.length || !acs.length) {
      Plotly.purge("c-iops-matrix");
      $("c-iops-matrix").textContent = "No correlated session in this selection.";
    } else {
      const z = acs.map((a) => cols.map((i) => (dlv.get(a.key).has(M.code[i]) ? 1 : 0)));
      const text = acs.map((a) => cols.map((i) => `<b>${dlv.get(a.key).has(M.code[i]) ? "solution" : "no solution"}</b><br>` +
        `${M.code[i].toUpperCase()} (${M.type[i]}) ${d(M.mjd[i])}<br>${M.stations[i].split(" ").filter(Boolean).map(nm).join(" ")}` +
        (M.removed[i] ? ` (removed ${M.removed[i].split(" ").filter(Boolean).map(nm).join(" ")})` : "") + `<br>correlator ${M.correlator[i]} · ${nAc.get(i)} ACs`));
      const none = h.css("--grid"), yes = h.css("--series");
      Plotly.react("c-iops-matrix", [{
        type: "heatmap", x: cols.map((i) => M.code[i].toUpperCase()), y: acs.map((a) => a.name), z, text,
        hovertemplate: "%{text}<extra>%{y}</extra>", zmin: 0, zmax: 1, showscale: false, xgap: cols.length > 400 ? 0 : 1, ygap: 2,
        colorscale: [[0, none], [0.5, none], [0.5, yes], [1, yes]],
      }], h.baseLayout({
        height: 70 + 24 * acs.length, margin: { l: 56, r: 16, t: 40, b: 24 },
        xaxis: { type: "category", showticklabels: false, ticks: "" }, yaxis: { autorange: "reversed", type: "category" },
        annotations: [{ xref: "paper", yref: "paper", x: 0, y: 1, yanchor: "bottom", showarrow: false, align: "left",
          text: `<span style="color:${yes}">■</span> solution   <span style="color:${none}">■</span> no solution     ${cols.length} correlated sessions, time runs left → right` }],
      }), h.config);
    }

    // Stations
    const sta = new Map();
    for (const i of rows) {
      if (!live(M, i)) continue;
      for (const c of M.stations[i].split(" ").filter(Boolean)) { const e = sta.get(c) || { n: 0, rm: 0, last: -Infinity }; e.n++; e.last = Math.max(e.last, M.mjd[i]); sta.set(c, e); }
      for (const c of M.removed[i].split(" ").filter(Boolean)) { const e = sta.get(c) || { n: 0, rm: 0, last: -Infinity }; e.rm++; sta.set(c, e); }
    }
    table("iops-sta", [["Station"], ["Sessions"], ["Removed"], ["Removed share", "Removed / (sessions + removed)"], ["Last session"]],
      [...sta].map(([c, e]) => {
        const share = pct(e.rm, e.n + e.rm);
        return {
          keys: [nm(c), e.n, e.rm, share, e.last],
          tips: [`code ${c}`],
          cells: [nm(c), String(e.n), String(e.rm), h.fmt(share, 0) + " %", Number.isFinite(e.last) ? d(e.last) : "–"],
          cls: [, , , share >= 20 ? "flag" : ""],
        };
      }), { col: 1, asc: false });
  }

  window.IvsIops = { render };
})();
