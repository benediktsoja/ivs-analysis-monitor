#!/usr/bin/env node
// Headless dashboard snapshot / backtest.
//
// The statuses (st-good / st-warn / st-bad) are computed in the browser by site/dash.js, so this driver
// loads the real site in headless chromium (Playwright), sets the clock to the chosen date, serves
// data/*.json truncated at that date (with realistic publication lags) and reads every status cell of the
// dashboard tables. No status rule is duplicated here.
//
//   node tools/backtest.js --today                       # snapshot of the data as they are
//   node tools/backtest.js --dates 2025-06-01,2025-09-01
//   node tools/backtest.js --from 2024-12-16 --to 2026-12-16 --step 7
//   options: --site site  --data site/data  --out out.json  --range 90  --port 0
//            --lag-c04 25 --lag-comb 21 --lag-sinex 14 --lag-reports 20 --lag-int 3 --lag-int-ref 3
//            --no-int (24h dashboard only)  --jobs 2 (parallel pages)
// Output: {"meta": {...}, "snapshots": {"YYYY-MM-DD": [{table,row,column,status,text}, ...]}}
"use strict";
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");

const TABLES = { // table id -> view
  "dash-acs": "dash", "dash-sta": "dash", "dash-types": "dash", "dash-ses": "dash",
  "idash-acs": "idash", "idash-sta": "idash", "idash-prog": "idash", "idash-ses": "idash",
};

function parseArgs(argv) {
  const o = { site: "site", range: "90", step: 7, port: 0, jobs: 1, int: true,
    lag: { c04: 25, comb: 21, sinex: 14, reports: 20, int: 3, intRef: 3 } };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], v = () => argv[++i];
    if (a === "--site") o.site = v(); else if (a === "--data") o.data = v(); else if (a === "--out") o.out = v();
    else if (a === "--today") o.today = true; else if (a === "--dates") o.dates = v().split(",");
    else if (a === "--from") o.from = v(); else if (a === "--to") o.to = v(); else if (a === "--step") o.step = +v();
    else if (a === "--range") o.range = v(); else if (a === "--port") o.port = +v(); else if (a === "--jobs") o.jobs = +v();
    else if (a === "--no-int") o.int = false;
    else if (a === "--lag-c04") o.lag.c04 = +v(); else if (a === "--lag-comb") o.lag.comb = +v();
    else if (a === "--lag-sinex") o.lag.sinex = +v(); else if (a === "--lag-reports") o.lag.reports = +v();
    else if (a === "--lag-int") o.lag.int = +v(); else if (a === "--lag-int-ref") o.lag.intRef = +v();
    else { console.error("unknown option " + a); process.exit(2); }
  }
  o.data = o.data || path.join(o.site, "data");
  return o;
}

const mjdOf = (iso) => Math.floor(Date.parse(iso + "T00:00:00Z") / 86400e3) + 40587;
const isoOf = (mjd) => new Date((mjd - 40587) * 86400e3).toISOString().slice(0, 10);

// ---- truncation ----------------------------------------------------------------------------
// Keep the session indices with mjd <= limit; arrays parallel to a session index list (`i`) are filtered and the
// indices remapped. `sess` is {code,type,mjd,...} (parallel arrays).
function cutSessions(S, limit) {
  const keep = [], map = new Map();
  S.mjd.forEach((m, k) => { if (m <= limit) { map.set(k, keep.length); keep.push(k); } });
  for (const key of Object.keys(S)) if (Array.isArray(S[key]) && S[key].length === S.mjd.length) S[key] = keep.map((k) => S[key][k]);
  return map;
}
function cutIndexed(o, map, ik = "i") { // o = {i:[...], other parallel arrays}
  const n = o[ik].length, sel = [];
  for (let k = 0; k < n; k++) if (map.has(o[ik][k])) sel.push(k);
  for (const key of Object.keys(o)) if (Array.isArray(o[key]) && o[key].length === n) o[key] = sel.map((k) => o[key][k]);
  o[ik] = o[ik].map((x) => map.get(x));
}
function cutMaster(M, limit) { // schedule entries up to `limit`
  const keep = []; M.mjd.forEach((m, k) => { if (m <= limit) keep.push(k); });
  for (const key of Object.keys(M)) if (Array.isArray(M[key]) && M[key].length === M.mjd.length) M[key] = keep.map((k) => M[key][k]);
}

function truncate(files, D, lag, clockIso) {
  const out = {}, L = lag;
  const eop = structuredClone(files["eop.json"]);
  {
    const map = cutSessions(eop.sessions, D - Math.min(L.comb, L.c04));
    const lim = (ref) => D - (ref === "C04" || ref === "FINALS" ? L.c04 : L.comb);
    const old = files["eop.json"].sessions.mjd;
    // series indices refer to the full list: filter by reference lag first, then remap to the kept sessions
    const full = files["eop.json"];
    eop.series = full.series.map((s) => {
      const c = structuredClone(s), keepOld = new Map(); // old index -> new index (sessions within this ref's lag)
      for (const [o, n] of map) if (old[o] <= lim(s.ref)) keepOld.set(o, n);
      cutIndexed(c, keepOld); return c;
    });
    // the session list itself was cut with the shortest lag; cutSessions mutated eop.sessions (a clone)
    eop.fetched = { time: clockIso, failed: [] };
  }
  out["eop.json"] = eop;

  if (files["ops.json"]) {
    const ops = structuredClone(files["ops.json"]);
    const map = cutSessions(ops.sessions, D - L.comb);
    const n = ops.cells.i.length, sel = [];
    for (let k = 0; k < n; k++) if (map.has(ops.cells.i[k])) sel.push(k);
    for (const key of Object.keys(ops.cells)) if (ops.cells[key].length === n) ops.cells[key] = sel.map((k) => ops.cells[key][k]);
    ops.cells.i = ops.cells.i.map((x) => map.get(x));
    const codes = new Set(); // the reports exist for sessions older than the report lag
    const M = ops.master;
    M.mjd.forEach((m, k) => { if (m <= D - L.reports) codes.add(M.code[k]); });
    for (const c of Object.keys(ops.reports)) if (!codes.has(c)) delete ops.reports[c];
    cutMaster(M, D);
    out["ops.json"] = ops;
  }

  if (files["eopi.json"]) {
    const e = structuredClone(files["eopi.json"]);
    const old = files["eopi.json"].sessions.mjd, full = files["eopi.json"];
    const map = cutSessions(e.sessions, D - Math.min(L.int, L.intRef));
    e.series = full.series.map((s) => {
      const c = structuredClone(s), lim = D - (s.ref === "C04" || s.ref === "FINALS" ? L.intRef : L.int), keepOld = new Map();
      for (const [o, n] of map) if (old[o] <= lim) keepOld.set(o, n);
      cutIndexed(c, keepOld); return c;
    });
    cutMaster(e.master, D);
    if (e.latency) { // arrival times (mjd) of the databases / SINEX files: only what had arrived
      for (const [k, v] of Object.entries(e.latency.db || {})) if (v > D) delete e.latency.db[k];
      for (const ac of Object.values(e.latency.sinex || {})) for (const [k, v] of Object.entries(ac)) if (v > D) delete ac[k];
    }
    out["eopi.json"] = e;
  }

  for (const name of Object.keys(files)) {
    if (!/^trf.*\.json$/.test(name)) continue;
    const t = structuredClone(files[name]);
    const map = cutSessions(t.sessions, D - L.sinex);
    for (const key of ["pos", "frame", "bl"]) if (t[key]) t[key].forEach((o) => cutIndexed(o, map));
    out[name] = t;
  }
  return out;
}

// ---- page ------------------------------------------------------------------------------------
function readTablesScript(ids) {
  return (ids) => {
    const res = [];
    const text = (el) => {
      const c = el.cloneNode(true);
      c.querySelectorAll(".st-icon, .sr-only, script, style").forEach((x) => x.remove());
      return c.textContent.replace(/\s+/g, " ").trim();
    };
    for (const id of ids) {
      const t = document.getElementById(id);
      if (!t) continue;
      // header grid: leaf label per column, prefixed with the spanning group header (if any)
      const heads = [], rows = [...t.tHead.rows];
      rows.forEach((tr, r) => {
        let c = 0;
        for (const th of tr.cells) {
          while (heads[r] && heads[r][c] !== undefined) c++;
          for (let rr = 0; rr < (th.rowSpan || 1); rr++) for (let cc = 0; cc < (th.colSpan || 1); cc++) {
            (heads[r + rr] = heads[r + rr] || [])[c + cc] = { text: text(th), top: rr > 0 ? false : true, r };
          }
          c += th.colSpan || 1;
        }
      });
      const ncol = Math.max(0, ...heads.map((h) => h.length));
      const label = [];
      for (let c = 0; c < ncol; c++) {
        const parts = [];
        for (let r = 0; r < heads.length; r++) { const h = heads[r] && heads[r][c]; if (h && h.text && h.r === r && !parts.includes(h.text)) parts.push(h.text); }
        label[c] = parts.join(" / ");
      }
      for (const tr of t.tBodies[0] ? t.tBodies[0].rows : []) {
        let c = 0, row = null;
        for (const td of tr.cells) {
          if (row === null) row = text(td);
          const m = /\bst-(good|warn|bad|none|na)\b/.exec(td.className);
          if (m && c > 0) res.push({ table: id, row, column: label[c] || "col" + c, status: m[1], text: text(td) });
          c += td.colSpan || 1;
        }
      }
    }
    return res;
  };
}

async function snapshot(browser, base, state, dateIso, opts, files) {
  const D = mjdOf(dateIso);
  const clock = dateIso === "today" ? new Date() : new Date(dateIso + "T12:00:00Z");
  // "today": the data as they are (the real lags apply); a past date: data cut with the realistic lags
  state.cur = dateIso === "today" ? files : truncate(files, D, opts.lag, clock.toISOString());
  state.str = {};
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  await page.clock.setFixedTime(clock);
  await page.route("**/data/*.json", (route) => {
    const name = path.basename(new URL(route.request().url()).pathname);
    if (state.cur[name]) {
      state.str[name] = state.str[name] || JSON.stringify(state.cur[name]);
      return route.fulfill({ status: 200, contentType: "application/json", body: state.str[name] });
    }
    const f = path.join(opts.data, name);  // itrf.json, evolution*.json: unchanged
    if (fs.existsSync(f)) return route.fulfill({ status: 200, contentType: "application/json", body: fs.readFileSync(f) });
    return route.fulfill({ status: 404, body: "" });
  });
  const cells = [];
  try {
    await page.goto(`${base}/#dash?range=${opts.range}`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector("#dash-sta tbody tr") || /No station|no data/i.test(document.getElementById("dash-sta-idle").textContent), null, { timeout: 120000 }).catch(() => errs.push("timeout: dash-sta"));
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    const ids24 = Object.keys(TABLES).filter((k) => TABLES[k] === "dash");
    cells.push(...(await page.evaluate(readTablesScript(), ids24)));
    if (opts.int) {
      await page.evaluate((r) => { location.hash = "#idash?types=INT1,INT2&range=" + r; }, opts.range);
      await page.waitForFunction(() => document.querySelector("#idash-acs tbody tr"), null, { timeout: 60000 }).catch(() => errs.push("timeout: idash-acs"));
      await page.waitForTimeout(500);
      cells.push(...(await page.evaluate(readTablesScript(), Object.keys(TABLES).filter((k) => TABLES[k] === "idash"))));
    }
  } finally { await ctx.close(); }
  return { cells, errs };
}

function startServer(site, state) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml" };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (p === "/") p = "/index.html";
    const f = path.join(site, path.normalize(p));
    if (!f.startsWith(path.resolve(site)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv)));
}

(async () => {
  const opts = parseArgs(process.argv.slice(2));
  let dates = [];
  if (opts.today) dates.push("today");
  if (opts.dates) dates.push(...opts.dates);
  if (opts.from) {
    const to = mjdOf(opts.to || isoOf(Math.floor(Date.now() / 86400e3) + 40587));
    for (let m = mjdOf(opts.from); m <= to; m += opts.step) dates.push(isoOf(m));
  }
  if (!dates.length) { console.error("give --today, --dates or --from/--to"); process.exit(2); }
  const site = path.resolve(opts.site);
  const files = {};
  for (const n of fs.readdirSync(opts.data)) if (/^(eop|ops|eopi|trf.*)\.json$/.test(n)) files[n] = JSON.parse(fs.readFileSync(path.join(opts.data, n)));
  if (!files["eop.json"]) { console.error("no eop.json in " + opts.data); process.exit(1); }
  // the page loads data/*.json relative to the site; the route handler replaces them, the files only have to exist
  const state = { cur: null, str: {} };
  const srv = await startServer(site, state);
  const base = "http://127.0.0.1:" + srv.address().port;
  const browser = await chromium.launch();
  const result = { meta: { lags: opts.lag, range: opts.range, generated: new Date().toISOString() }, snapshots: {} };
  const todayIso = new Date().toISOString().slice(0, 10);
  for (const d of dates) {
    const t0 = Date.now();
    const { cells, errs } = await snapshot(browser, base, state, d, opts, files);
    const key = d === "today" ? todayIso : d;
    result.snapshots[key] = cells;
    const cnt = { good: 0, warn: 0, bad: 0 };
    for (const c of cells) if (cnt[c.status] !== undefined) cnt[c.status]++;
    console.error(`${key}: ${cells.length} cells, ${cnt.warn} check, ${cnt.bad} problem, ${((Date.now() - t0) / 1000).toFixed(1)} s` + (errs.length ? " ERRORS: " + errs.join("; ") : ""));
    if (opts.out) fs.writeFileSync(opts.out, JSON.stringify(result));  // keep partial results of a long run
  }
  await browser.close(); srv.close();
  if (opts.out) fs.writeFileSync(opts.out, JSON.stringify(result)); else process.stdout.write(JSON.stringify(result) + "\n");
})().catch((e) => { console.error(e); process.exit(1); });
