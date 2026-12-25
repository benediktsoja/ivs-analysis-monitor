// IVS Analysis Monitor: Alerts tab. Reads data/alerts-history.json (written by the daily run from the headless
// dashboard snapshots, see tools/backtest.js and ivsmon/alerts.py): per date the dashboard rows with a problem
// cell. A problem that persists for at least MIN_DAYS is an alert; a younger one is pending.
(function () {
  "use strict";
  const MIN_DAYS = 7, RESOLVED_DAYS = 60, TIMELINE_WEEKS = 26;
  const TABLES = {
    "dash-acs": ["24h", "Analysis Center", "#dash"], "dash-sta": ["24h", "Station", "#dash"], "dash-types": ["24h", "Session type", "#dash"],
    "idash-acs": ["Intensives", "Analysis Center", "#idash?types=INT1,INT2"], "idash-sta": ["Intensives", "Station", "#idash?types=INT1,INT2"], "idash-prog": ["Intensives", "Session type", "#idash?types=INT1,INT2"],
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const day = (iso) => Date.parse(iso + "T00:00:00Z") / 86400e3;
  let history, loading = null;

  // Streaks of consecutive snapshots in which a row has a problem.
  function streaks(snaps) {
    const open = new Map(), done = [];
    snaps.forEach((s, n) => {
      for (const k of Object.keys(s.bad)) {
        const o = open.get(k);
        if (o) { o.last = s.date; o.detail = s.bad[k]; } else open.set(k, { from: s.date, last: s.date, detail: s.bad[k] });
      }
      for (const [k, o] of open) if (!(k in s.bad)) { done.push({ key: k, from: o.from, last: o.last, resolved: s.date, detail: o.detail }); open.delete(k); }
    });
    const cur = [...open].map(([key, o]) => ({ key, from: o.from, last: o.last, resolved: null, detail: o.detail }));
    return { done, cur };
  }

  const name = (key) => { const [t, ...r] = key.split("|"); return { table: t, row: r.join("|"), info: TABLES[t] || [t, "Row", "#dash"] }; };
  const dur = (a) => Math.round(day(a.last) - day(a.from));
  let firstDate = "";
  const dateText = (iso) => (iso === firstDate ? "≤ " : "") + iso;  // already running at the start of the history

  // The Status column repeats the problem; the EOP columns that only repeat the Delivery column's "none since / stopped" are dropped
  function tidy(detail) {
    const split = (d) => { const k = d.indexOf(": "); return k < 0 ? ["", d] : [d.slice(0, k), d.slice(k + 2)]; };
    const rest = detail.filter((d) => split(d)[0] !== "Status");
    const stop = (t) => (/^(stopped|none)\b/.test(t) ? (t.match(/\d{4}-\d{2}(-\d{2})?|\d{2}\.\d{2}\./) || [""])[0] : null);  // the date of a stop ("" without one)
    const parts = rest.map(split), del = parts.find(([c, t]) => c === "Delivery" && stop(t) !== null);
    if (!del) return rest.length ? rest : detail;
    // one line for a stopped AC: Delivery with the date of the stop, the other columns that only repeat it are dropped
    const date = stop(del[1]) || (parts.map(([, t]) => stop(t)).find((x) => x) || "");
    const out = parts.filter(([c, t]) => c !== "Delivery" && stop(t) === null).map(([c, t]) => `${c}: ${t}`);
    out.unshift(date && !stop(del[1]) ? `Delivery: none since ${date}` : `Delivery: ${del[1]}`);
    return out.length ? out : detail;
  }
  function rowHtml(a, extra) {
    const { row, info } = name(a.key);
    return `<tr><td>${esc(info[0])}</td><td>${esc(info[1])}</td><td><a href="${info[2]}"><b>${esc(row)}</b></a></td>` +
      `<td>${tidy(a.detail).map((d) => esc(d)).join("<br>")}</td>${extra}</tr>`;
  }
  const table = (cols, rows, empty) => rows.length
    ? `<div class="table-wrap"><table class="alert-table"><thead><tr>${cols.map((c) => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`
    : `<p class="note">${empty}</p>`;

  function timeline(snaps, all, last) {
    const end = day(last), weeks = TIMELINE_WEEKS, start = end - 7 * weeks;
    const items = all.filter((a) => (day(a.resolved || last) >= start) && (dur(a) >= MIN_DAYS || !a.resolved));
    const keys = [...new Set(items.map((a) => a.key))];
    if (!keys.length) return `<p class="note">No alerts in the last ${weeks} weeks.</p>`;
    const bin = (iso) => weeks - 1 - Math.floor((end - day(iso)) / 7);
    const grid = new Map(keys.map((k) => [k, new Array(weeks).fill(null)]));
    for (const s of snaps) {
      const b = bin(s.date);
      if (b < 0) continue;
      for (const k of Object.keys(s.bad)) if (grid.has(k)) grid.get(k)[b] = grid.get(k)[b] || s.date;
    }
    const lastBad = (k) => grid.get(k).reduce((m, v, i) => (v ? i : m), -1);
    keys.sort((a, b) => lastBad(b) - lastBad(a) || a.localeCompare(b));
    const wk = (i) => new Date((end - 7 * (weeks - 1 - i)) * 86400e3).toISOString().slice(5, 10);
    let h = `<div class="alert-tl" style="--weeks:${weeks}"><div class="tl-head"><span></span>` +
      `<span class="tl-axis"><span>${wk(0)}</span><span>${wk(Math.floor(weeks / 2))}</span><span>${wk(weeks - 1)}</span></span></div>`;
    for (const k of keys) {
      const n = name(k);
      h += `<div class="tl-row"><span class="tl-name" title="${esc(n.info[0] + " · " + n.info[1])}">${esc(n.row)} <small>${esc(n.info[0])}</small></span><span class="tl-cells">` +
        grid.get(k).map((d, i) => d ? `<i class="on" title="${esc(n.row)}: problem in the week to ${wk(i)} (seen ${d})">✕</i>` : `<i></i>`).join("") + `</span></div>`;
    }
    return h + `</div>`;
  }

  function draw(root) {
    const snaps = history.snapshots;
    if (!snaps.length) { root.innerHTML = `<p class="note">The alert history is empty.</p>`; return; }
    const last = snaps[snaps.length - 1].date, first = snaps[0].date;
    firstDate = first;
    const { done, cur } = streaks(snaps);
    const active = cur.filter((a) => dur(a) >= MIN_DAYS).sort((a, b) => a.from.localeCompare(b.from));
    const pending = cur.filter((a) => dur(a) < MIN_DAYS).sort((a, b) => a.from.localeCompare(b.from));
    const today = Date.now() / 86400e3;
    const resolved = done.filter((a) => dur(a) >= MIN_DAYS && today - day(a.resolved) <= RESOLVED_DAYS).sort((a, b) => b.resolved.localeCompare(a.resolved));
    const stale = today - day(last) > 3;
    root.innerHTML =
      `<section class="card"><div class="card-head"><h2>Alerts</h2><span class="note${stale ? " flag" : ""}">History ${esc(first)} to ${esc(last)}, ${snaps.length} snapshots` +
      `${stale ? " (! no snapshot for " + Math.round(today - day(last)) + " days)" : ""}</span></div>` +
      `<div class="tiles"><span class="tile st-bad"><span class="tile-n">${active.length}</span><span class="tile-l"><span class="st-icon">✕</span> active</span></span>` +
      `<span class="tile st-warn"><span class="tile-n">${pending.length}</span><span class="tile-l"><span class="st-icon">!</span> pending (new)</span></span>` +
      `<span class="tile"><span class="tile-n">${resolved.length}</span><span class="tile-l">resolved in ${RESOLVED_DAYS} days</span></span></div>` +
      `<p class="note">An alert is a row of a dashboard table (Analysis Center, station, session type) that has a problem
        <span class="nw">(<span class="st-icon">✕</span>)</span> cell and has had it in every snapshot for at least ${MIN_DAYS} days. Younger problems are listed as pending.
        Checks <span class="nw">(<span class="st-icon">!</span>)</span> and single sessions are not tracked. Snapshots are computed from the dashboard rules with the data as available at the
        time (the history before the first daily run is a backtest, with the publication lags of the products).</p></section>` +
      `<section class="card"><h2>Timeline, last ${TIMELINE_WEEKS} weeks</h2>${timeline(snaps, [...done, ...cur], last)}
        <p class="note">One column per week; ✕ = problem in at least one snapshot of that week. Rows: alerts of the period (lasting at least ${MIN_DAYS} days) and pending ones.</p></section>` +
      `<section class="card"><h2>New this week (pending)</h2>${table(["Page", "Kind", "Item", "Problem cells now", "First seen", "Days"],
        pending.map((a) => rowHtml(a, `<td>${dateText(a.from)}</td><td>${dur(a)}</td>`)), "No new problems.")}</section>` +
      `<section class="card"><h2>Active alerts</h2>${table(["Page", "Kind", "Item", "Problem cells now", "Since", "Days"],
        active.map((a) => rowHtml(a, `<td>${dateText(a.from)}</td><td>${dur(a)}</td>`)), "No alert is active.")}</section>` +
      `<section class="card"><h2>Resolved recently</h2>${table(["Page", "Kind", "Item", "Problem cells (last seen)", "Since", "Resolved", "Days"],
        resolved.map((a) => rowHtml(a, `<td>${dateText(a.from)}</td><td>${dateText(a.resolved)}</td><td>${dur(a)}</td>`)), `Nothing resolved in the last ${RESOLVED_DAYS} days.`)}</section>`;
  }

  function render() {
    const root = document.getElementById("alerts-root");
    if (!root) return;
    if (history) return draw(root);
    root.innerHTML = `<section class="card"><h2>Alerts</h2><p class="note">Loading …</p></section>`;
    if (!loading) {
      loading = fetch("data/alerts-history.json", { cache: "no-cache" })
        .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
        .then((h) => { history = h; })
        .catch(() => { history = { snapshots: [], missing: true }; });
    }
    loading.then(() => {
      if (history.missing) root.innerHTML = `<section class="card"><h2>Alerts</h2><p class="note">There is no alert history yet. The daily run writes
        <code>data/alerts-history.json</code> (a snapshot of the dashboard problems per day); an alert is a problem that has lasted for ${MIN_DAYS} days.
        Until then there is nothing to show here.</p></section>`;
      else draw(root);
    });
  }
  window.IvsAlerts = { render, streaks };
})();
