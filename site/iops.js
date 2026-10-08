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
    if (st) rows.sort((a, b) => {
      const x = a.keys[st.col], y = b.keys[st.col];
      const c = typeof x === "string" ? x.localeCompare(y) : (Number.isFinite(x) ? x : -Infinity) - (Number.isFinite(y) ? y : -Infinity);
      return st.asc ? c : -c;
    });
    const tr = document.createElement("tr");
    head.forEach(([label, title], k) => {
      const th = document.createElement("th");
      th.textContent = label; if (title) th.title = title;
      th.classList.toggle("sorted", !!st && st.col === k);
      th.classList.toggle("asc", !!st && st.col === k && st.asc);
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
        row.append(td);
      });
      return row;
    }));
  }

  const pct = (a, b) => (b ? (100 * a) / b : NaN);
  const live = (M, i) => M.status[i] !== "cancelled" && M.status[i] !== "failed";

  function render(eopi, f, h) {
    last = [eopi, f, h];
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
    $("iops-title").textContent = `Intensive solutions by AC · ${correlated.length} correlated sessions · ${f.types.join(", ") || "no programme selected"}`;

    // ACs (the number of sessions is the same for all: it is in the title)
    table("iops-acs", [["AC"], ["Delivered", "Correlated sessions with a solution of the AC"],
      ["Share", "Delivered / all correlated sessions of the selected programmes"],
      ["Share of its programmes", "Delivered / correlated sessions of the programmes the AC delivered for"],
      ["Programmes", "Programmes the AC delivered for"], ["Latest solution"]],
    acs.map((a) => {
      const set = dlv.get(a.key);
      const mine = correlated.filter((i) => set.has(M.code[i]));
      const progs = [...new Set(mine.map((i) => M.type[i]))];
      const own = correlated.filter((i) => progs.includes(M.type[i])).length;
      const lastM = mine.length ? Math.max(...mine.map((i) => M.mjd[i])) : NaN;
      return {
        keys: [a.name, mine.length, pct(mine.length, correlated.length), pct(mine.length, own), progs.length, lastM],
        cells: [a.name, String(mine.length), h.fmt(pct(mine.length, correlated.length), 0) + " %",
          own ? h.fmt(pct(mine.length, own), 0) + " %" : "–", progs.join(", ") || "–", Number.isFinite(lastM) ? d(lastM) : "–"],
      };
    }), { col: 1, asc: false });

    // Programmes
    const progs = f.types.filter((t) => rows.some((i) => M.type[i] === t));
    table("iops-prog", [["Programme"], ["Scheduled"], ["Cancelled / failed"], ["Observed"], ["Correlated"], ["Analysed"],
      ["With AC solution"], ["ACs per session", "Median over correlated sessions"], ["Stations per session", "Median"],
      ["Correlator"], ["Analysis"]],
    progs.map((t) => {
      const r = rows.filter((i) => M.type[i] === t), l = r.filter((i) => live(M, i));
      const n = (k) => l.filter((i) => M.state[i] >= k).length;
      const withSol = l.filter((i) => nAc.get(i) > 0).length;
      const corr = l.filter((i) => M.state[i] >= 2);
      const uniq = (k) => [...new Set(r.map((i) => M[k][i]).filter(Boolean))].join(", ");
      const vals = [r.length, r.length - l.length, n(1), n(2), n(3), withSol];
      return {
        keys: [t, ...vals, median(corr.map((i) => nAc.get(i))), median(l.map((i) => M.stations[i].split(" ").filter(Boolean).length)), uniq("correlator"), uniq("analysis")],
        cells: [t, ...vals.map((v, k) => (k === 0 ? String(v) : `${v} (${h.fmt(pct(v, k === 1 ? r.length : l.length), 0)} %)`)),
          h.fmt(median(corr.map((i) => nAc.get(i))), 0), h.fmt(median(l.map((i) => M.stations[i].split(" ").filter(Boolean).length)), 0),
          uniq("correlator"), uniq("analysis")],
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
        `${M.code[i].toUpperCase()} (${M.type[i]}) ${d(M.mjd[i])}<br>${M.stations[i]}` +
        (M.removed[i] ? ` (removed ${M.removed[i]})` : "") + `<br>correlator ${M.correlator[i]} · ${nAc.get(i)} ACs`));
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
          keys: [c, e.n, e.rm, share, e.last],
          cells: [c, String(e.n), String(e.rm), h.fmt(share, 0) + " %", Number.isFinite(e.last) ? d(e.last) : "–"],
          cls: [, , , share >= 20 ? "flag" : ""],
        };
      }), { col: 1, asc: false });
  }

  window.IvsIops = { render };
})();
