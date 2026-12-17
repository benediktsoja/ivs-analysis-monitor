// IVS Analysis Monitor: Report tab. A one-page report on one analysis centre (the IVS Analysis Coordinator sends it to
// the AC): a text summary built from templates out of the numbers of the Dashboard (IvsDash.reportInputs: same windows,
// same status rules, nothing is recomputed here), the EOP residual series of the AC, and the station, baseline,
// delivery and flagged-session tables. The text is deterministic (no model call): every sentence is a template filled
// with the values behind the dashboard cells. The AC is kept in the URL hash (#report?ac=bkg); the period is the
// site's one shared period.
(function () {
  "use strict";
  const { median, acCompare } = window.IvsStats;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const fmt = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–");
  const sgn = (x, d = 1) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(d);
  const RANK = { none: 0, good: 1, warn: 2, bad: 3 };
  const LABEL = { none: "no data", good: "OK", warn: "check", bad: "problem" };
  const ICON = { none: "–", good: "✓", warn: "!", bad: "✕" };
  const PLOT_PARAMS = ["xpol", "ypol", "ut1", "dx", "dy"];

  let acKey = null, built = false;
  const plotDivs = [], plotImgs = [];

  // ---- helpers ------------------------------------------------------------------------------------------
  const stCell = (a, extra = "") => `<td class="st st-${a.status}${extra}" title="${esc(LABEL[a.status])}"><span class="st-icon" aria-label="${LABEL[a.status]}">${ICON[a.status]}</span> ${esc(a.text || "")}</td>`;
  const stWord = (s) => `<span class="rep-st st-${s}"><span class="st-icon">${ICON[s]}</span> ${LABEL[s]}</span>`;
  const list = (xs) => (xs.length <= 1 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);
  const plural = (n, w, ws) => `${n} ${n === 1 ? w : ws || w + "s"}`;

  function acList(data, ops) {
    const out = [...data.acs];
    for (const a of ops ? ops.acs : []) if (!out.some((x) => x.key === a.key)) out.push(a);
    return out.sort((p, q) => acCompare(p.name, q.name));
  }

  // The EOP cell of a parameter: per observing system the numbers behind the verdict.
  function eopParts(cell) {
    return (cell.parts || []).filter((x) => x.a.det || x.a.stale || x.a.status === "warn" || x.a.status === "bad");
  }

  // ---- the text -----------------------------------------------------------------------------------------
  function buildText(R, ctx) {
    const { data, ac, d, th } = ctx;
    const refName = R.comb || R.chk ? "USNO finals2000A" : "the IVS combined solution";
    const P = (p) => (data.params[p] ? data.params[p].label : p);
    const U = (p) => (data.params[p] ? data.params[p].unit : "");
    const names = R.EOP_COLS.filter((p) => data.params[p]);
    const sysShort = (sys) => (sys.key === "vgos" ? "VGOS" : "S/X");
    const flagged = [], fine = [], changes = [], nodata = [], stale = [];

    // EOP
    const eopFine = [];
    R.eop.forEach((c, k) => {
      const p = names[k];
      if (c.status === "none") { nodata.push(`${P(p)}: ${c.why.filter((x) => !x.startsWith(P(p) + ",")).slice(0, 1).join(" ") || "no residuals in the period"}.`); return; }
      const multi = (c.parts || []).length > 1;
      let anyBad = false;
      for (const { sys, a } of c.parts || []) {
        const where = multi ? ` (${sysShort(sys)})` : "";
        if ((a.status === "warn" || a.status === "bad") && !a.det) {
          anyBad = true;
          const key = a.why[0].replace(/^no recent [^,]*/, "");  // same stop date: one line for all parameters
          let g = stale.find((x) => x.key === key && x.sys === where);
          if (!g) stale.push(g = { key, sys: where, s: a.status, ps: [], why: a.why[0] });
          g.ps.push(P(p)); continue;
        }
        const q = a.det; if (!q) continue;
        if (a.status === "warn" || a.status === "bad") {
          anyBad = true;
          const parts = [];
          if (q.g.last !== "good") parts.push(`the latest session (${q.lastCode.toUpperCase()}, ${d(q.lastMjd)}) is ${fmt(Math.abs(q.zl))}× the earlier WRMS off the reference (${sgn(q.zl)}×; check from ${th.LAST[0]}×, problem from ${th.LAST[1]}×)`);
          if (q.g.shift !== "good") parts.push(`the offset has moved by ${sgn(q.shift)}× the earlier WRMS (check from ${th.SHIFT[0]}×, problem from ${th.SHIFT[1]}×; median of the ${q.n} recent sessions)`);
          if (q.g.spread !== "good") parts.push(`the scatter of the recent sessions is ${fmt(q.spread, 2)}× the earlier WRMS (recent WRMS ${fmt(q.recentWrms)} ${U(p)} against ${fmt(q.priorWrms)} ${U(p)} before; check from ${th.SPREAD[0]}×, problem from ${th.SPREAD[1]}×)`);
          flagged.push({ s: a.status, t: `${P(p)}${where} against ${refName}: ${parts.join("; ")}.` });
        }
      }
      // what changed: scatter of the worse system against its earlier value
      const top = c.top;
      if (top && top.det && !top.det.few) {
        const q = top.det, r = q.recentWrms / q.priorWrms;
        if (Number.isFinite(r) && Math.abs(Math.log(r)) > Math.log(1.2)) changes.push(`${P(p)}: WRMS ${r > 1 ? "rose" : "fell"} from ${fmt(q.priorWrms)} to ${fmt(q.recentWrms)} ${U(p)} (×${fmt(r, 2)})`);
      }
      if (!anyBad) eopFine.push(P(p));
    });
    for (const g of stale) flagged.push({ s: g.s, t: `${list(g.ps)} against ${refName}${g.sys}: ${g.why}.` });
    if (eopFine.length) {
      const sp = R.eop.filter((c, k) => eopFine.includes(P(names[k]))).map((c) => (c.top && c.top.det && !c.top.det.few ? c.top.det.spread : NaN)).filter(Number.isFinite);
      fine.push(`EOP against ${refName}: ${list(eopFine)} ${eopFine.length === 1 ? "is" : "are"} within the usual range` + (sp.length ? ` (scatter ×${fmt(Math.min(...sp), 2)} to ×${fmt(Math.max(...sp), 2)} of the earlier WRMS)` : "") + ".");
    }

    // stations
    const sc = R.staCell;
    if (!sc || sc.status === "none") {
      nodata.push(R.stopped ? `Stations and baselines: ${R.stopped ? `no SINEX solution since ${R.stopped}` : ""}, while other ACs delivered.`
        : `Stations and baselines: ${sc && sc.why ? sc.why[0] : "no station data"}.`);
    } else {
      const judged = R.sta.filter((x) => x.a.status !== "none"), bad = judged.filter((x) => x.a.status === "bad"), warn = judged.filter((x) => x.a.status === "warn");
      const worst = [...bad, ...warn].sort((p, q) => (q.a.ratio || 0) - (p.a.ratio || 0));
      const lvl = sc.why.find((x) => x.startsWith("median recent WRMS"));
      if (R.stopped) {
        flagged.push({ s: sc.status, t: `Stations and baselines: no SINEX solution since ${R.stopped}, while other ACs delivered.` });
      } else if (sc.status !== "good" || bad.length) {
        flagged.push({ s: sc.status === "good" ? "warn" : sc.status, t: `Station Up repeatability: ${sc.why.find((x) => /median recent|only one or two/.test(x)) ? sc.why.filter((x) => /median recent/.test(x)).join("; ") : ""}. ${plural(bad.length, "station")} with a problem and ${plural(warn.length, "station")} to check out of ${judged.length}` +
          (worst.length ? ": " + list(worst.slice(0, 6).map((x) => `${x.name} (${fmt(x.a.top ? x.a.top.det && x.a.top.det.recentWrms : NaN)} mm, ×${fmt(x.a.ratio, 2)})`)) : "") + "." });
      } else {
        fine.push(`Station Up repeatability is as usual: ${lvl ? lvl.replace(/^median recent WRMS over the stations \(Up\)?/, "median recent WRMS").replace(/^median recent WRMS over the /, "median recent WRMS over the ") : ""}; ${plural(judged.length - warn.length - bad.length, "station")} of ${judged.length} unremarkable.`.replace("  ", " "));
      }
      const rs = judged.map((x) => (x.a.top && x.a.top.det && !x.a.top.det.few ? x.a.top.det.spread : NaN)).filter(Number.isFinite);
      if (rs.length) {
        const mr = median(rs);
        if (Math.abs(Math.log(mr)) > Math.log(1.2)) changes.push(`Station Up scatter: median ×${fmt(mr, 2)} of the earlier WRMS over ${rs.length} stations`);
      }
    }

    // baselines
    const bc = R.blCell;
    if (!bc || bc.status === "none") {
      if (!R.stopped) nodata.push(`Baselines: ${bc && bc.why ? bc.why[0] : "no baseline data"}.`);
    } else {
      const parts = R.bl.map((b) => `${b.sys.name} ${fmt(b.recent)} mm (${b.nRecent} baselines) against ${fmt(b.prior)} mm (${b.nPrior}) before` + (Number.isFinite(b.ratio) ? `, ×${fmt(b.ratio, 2)}` : ""));
      const body = `baseline length repeatability at ${R.REP_L} km: ${list(parts)}`;
      if (R.stopped) { /* said with the stations */ } else if (bc.status !== "good") flagged.push({ s: bc.status, t: `Baselines: ${body}; check from ×${th.REP[0]}, problem from ×${th.REP[1]} (the worse system counts).` });
      else if (!R.stopped) fine.push(`Baselines are as usual: ${body}.`);
      for (const b of R.bl) if (Number.isFinite(b.ratio) && Math.abs(Math.log(b.ratio)) > Math.log(1.2)) changes.push(`Baseline repeatability ${b.sys.name}: ${b.ratio > 1 ? "rose" : "fell"} from ${fmt(b.prior)} to ${fmt(b.recent)} mm (×${fmt(b.ratio, 2)})`);
    }

    // operations
    if (R.comb || R.chk) {
      nodata.push(R.chk ? "Delivery, combination, latency and variance factor: not applicable, ACo is a check combination computed on this site (EOP level, no deliveries)."
        : "Delivery, combination, latency and variance factor: not applicable to the combined solution itself.");
    } else if (!R.opc.length || R.opc.every((c) => c.status === "none" && /not in the combination/.test((c.why || [""])[0]))) {
      nodata.push("Delivery, combination, latency and variance factor: this AC does not appear in the combination protocols, so there is no operations data.");
    } else {
      const names4 = ["Delivery", "Combination", "Latency", "Variance factor"];
      R.opc.forEach((c, k) => {
        if (c.status === "none") { nodata.push(`${names4[k]}: ${(c.why || []).filter(Boolean)[0] || "no data"}${/none/.test(c.text) ? "" : ""}.`); return; }
        const line = `${names4[k]}: ${c.why.filter(Boolean).join("; ")}.`;
        if (c.status === "good") fine.push(line); else flagged.push({ s: c.status, t: `${names4[k]}: ${c.why[0]}` + (c.why[1] && c.why[1].length < 90 ? `; ${c.why[1]}` : "") + "." });
      });
    }
    flagged.sort((p, q) => RANK[q.s] - RANK[p.s]);
    return { flagged, fine, changes, nodata };
  }

  // ---- tables -------------------------------------------------------------------------------------------
  function eopTable(R, ctx) {
    const { data, d } = ctx;
    const rows = [];
    R.eop.forEach((c, k) => {
      const p = R.EOP_COLS.filter((x) => data.params[x])[k], u = data.params[p].unit;
      const parts = (c.parts || []).filter((x) => x.a.det);
      if (!parts.length) { rows.push(`<tr><th scope="row">${esc(data.params[p].label)}</th><td></td>${stCell(c)}<td colspan="5" class="rep-na">${esc((c.why || []).slice(1, 2).join(" ") || "no residuals in the period")}</td></tr>`); return; }
      for (const { sys, a } of parts) {
        const q = a.det;
        rows.push(`<tr><th scope="row">${esc(data.params[p].label)}</th><td>${sys.key === "vgos" ? "VGOS" : "S/X"}</td>${stCell(a, "")}` +
          `<td>${fmt(q.priorWrms)}</td><td>${q.few ? "–" : fmt(q.recentWrms)}</td><td>${q.few ? "–" : "×" + fmt(q.spread, 2)}</td><td>${q.few ? "–" : sgn(q.shift) + "×"}</td>` +
          `<td title="${esc(q.lastCode.toUpperCase() + " " + d(q.lastMjd))}">${sgn(q.zl)}×</td></tr>`);
      }
    });
    return `<div class="table-wrap"><table class="compact rep-table"><thead><tr><th>Parameter</th><th>System</th><th>Status</th><th title="WRMS of the AC − reference residuals in the two years before the recent window">Earlier WRMS</th>` +
      `<th title="WRMS of the recent residuals">Recent WRMS</th><th title="Robust spread of the recent residuals in units of the earlier WRMS">Spread</th>` +
      `<th title="Median recent residual in units of the earlier WRMS">Offset change</th><th title="Residual of the latest session in units of the earlier WRMS">Latest session</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  }

  function stationTable(R) {
    const judged = R.sta.filter((x) => x.a.status !== "none" && x.a.top && x.a.top.det);
    if (!judged.length) return "";
    judged.sort((p, q) => (RANK[q.a.status] - RANK[p.a.status]) || ((q.a.ratio || 0) - (p.a.ratio || 0)) || (q.a.top.det.recentWrms - p.a.top.det.recentWrms));
    const rows = judged.slice(0, 8).map((x) => {
      const q = x.a.top.det;
      return `<tr><th scope="row">${esc(x.name)}</th>${stCell({ status: x.a.status, text: "" })}<td>${fmt(q.priorWrms)}</td><td>${q.few ? "–" : fmt(q.recentWrms)}</td>` +
        `<td>${q.few ? "–" : "×" + fmt(q.spread, 2)}</td><td>${q.few ? "–" : sgn(q.shift) + "×"}</td><td>${sgn(q.zl)}×</td><td>${q.n}</td></tr>`;
    });
    return `<div class="table-wrap"><table class="compact rep-table"><thead><tr><th>Station</th><th>Status</th><th>Earlier WRMS [mm]</th><th>Recent WRMS [mm]</th>` +
      `<th title="Robust spread of the recent Up residuals in units of the earlier WRMS">Spread</th><th>Offset change</th><th>Latest session</th><th>Sessions</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` +
      `<p class="note">The ${Math.min(8, judged.length)} stations with the worst Up status of ${judged.length} judged (earlier: the two years before the recent window; Up component of the AC's session solutions on the selected ITRF).</p>`;
  }

  function baselineTable(R) {
    if (!R.bl.length) return "";
    const rows = R.bl.map((b) => `<tr><th scope="row">${b.sys.key === "vgos" ? "VGOS" : "Legacy S/X"}</th><td>${fmt(b.recent)}</td><td>${b.nRecent}</td><td>${fmt(b.prior)}</td><td>${b.nPrior}</td>` +
      `<td>${Number.isFinite(b.ratio) ? "×" + fmt(b.ratio, 2) : "–"}</td></tr>`);
    return `<div class="table-wrap"><table class="compact rep-table"><thead><tr><th>System</th><th>Recent [mm]</th><th>Baselines</th><th>Earlier [mm]</th><th>Baselines</th><th>Ratio</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` +
      `<p class="note">Baseline length repeatability at ${R.REP_L} km (fitted √(a² + (b·L)²) over the baselines with at least ${3} recent sessions), recent window against the two years before.</p>`;
  }

  // The AC's latest sessions in the combination protocols.
  function deliveryTable(ops, ac, R, f, d) {
    const a = ops.acs.findIndex((x) => x.key === ac.key);
    if (a < 0) return "";
    const S = ops.sessions, C = ops.cells, types = new Set(f.types), nAc = ops.acs.length, wO = R.wO;
    // per session: how many ACs delivered, and this AC's cell
    const cnt = new Map(), mine = new Map();
    for (let k = 0; k < C.i.length; k++) { if (C.st[k] > 0) cnt.set(C.i[k], (cnt.get(C.i[k]) || 0) + 1); if (C.a[k] === a) mine.set(C.i[k], k); }
    // the same definitions as the dashboard cells (dash.js opsCells): delivery against the sessions that most ACs delivered,
    // for the session types this AC usually delivers; combined = share of the solutions that arrived in time
    const recs = (lo, hi) => { const o = []; for (const [i, k] of mine) if (types.has(S.type[i]) && S.mjd[i] >= lo && S.mjd[i] < hi) o.push({ i, st: C.st[k], lat: C.lat[k], vf: C.vf[k], w: C.w[k], type: S.type[i] }); return o; };
    const prior = recs(wO.priorFrom, wO.from), recent = recs(wO.from, wO.now);
    const usual = new Set(types);
    for (const t of types) { const q = prior.filter((c) => c.type === t); if (!q.length || q.filter((c) => c.st > 0).length / q.length < 0.5) usual.delete(t); }
    const fin = (v) => (v !== null && v !== undefined && Number.isFinite(v));
    const q = (v, pp) => { if (!v.length) return NaN; const t = [...v].sort((x, y) => x - y); return t[Math.min(t.length - 1, Math.floor(pp * (t.length - 1) + 0.5))]; };
    const stats = (cs, isRecent) => {
      const due = isRecent ? cs.filter((c) => usual.has(c.type) && (cnt.get(c.i) || 0) >= Math.max(3, 0.4 * nAc)) : cs.filter((c) => usual.has(c.type));
      const inTime = cs.filter((c) => c.st === 1 || c.st === 3), comb = cs.filter((c) => c.st === 1);
      const lat = cs.map((c) => c.lat).filter(fin), vf = comb.map((c) => c.vf).filter(fin), wf = comb.map((c) => c.w).filter(fin);
      return { due: due.length, deliv: due.filter((c) => c.st > 0).length, inTime: inTime.length, comb: comb.length, lat: q(lat, 0.5), lat90: q(lat, 0.9),
        vf: q(vf, 0.5), vf10: q(vf, 0.1), vf90: q(vf, 0.9), wf: q(wf, 0.5) };
    };
    const r = stats(recent, true), e = stats(prior, false);
    if (!r.due && !r.inTime && !e.due && !e.inTime) return "";
    const pc = (x, y) => (y ? `${x} of ${y} (${fmt((100 * x) / y, 0)} %)` : "–");
    const row = (name, tip, f1, f2) => `<tr><th scope="row" title="${esc(tip)}">${esc(name)}</th><td>${f1}</td><td>${f2}</td></tr>`;
    const num = (v, dd) => (Number.isFinite(v) ? fmt(v, dd) : "–");
    const range = (o) => (Number.isFinite(o.vf) ? `${fmt(o.vf, 2)} (${fmt(o.vf10, 2)} – ${fmt(o.vf90, 2)})` : "–");
    return `<div class="table-wrap"><table class="compact rep-table rep-left"><thead><tr><th>Combination, ${esc(ac.name)}</th><th>Recent (${d(wO.from)} – ${d(wO.now - 1)})</th><th>The two years before</th></tr></thead><tbody>` +
      row("Delivered", "Recent: sessions that most ACs already delivered and this AC did too; before: all sessions of the usual types", pc(r.deliv, r.due), pc(e.deliv, e.due)) +
      row("Combined", "Solutions that arrived in time and went into the combination", pc(r.comb, r.inTime), pc(e.comb, e.inTime)) +
      row("Latency [d]", "Median (90th percentile) days from session start to arrival of the SINEX", `${num(r.lat, 1)} (${num(r.lat90, 1)})`, `${num(e.lat, 1)} (${num(e.lat90, 1)})`) +
      row("Variance factor", "Median (10th – 90th percentile) of the variance factor in the combination", range(r), range(e)) +
      row("Weighting factor", "Median weighting factor in the combination", num(r.wf, 2), num(e.wf, 2)) +
      `</tbody></table></div>`;
  }

  // Sessions to look at: large EOP residuals (check level of the latest-session rule) and deliveries that were missing or not combined.
  function flaggedSessions(R, ops, ac, f, d, th) {
    const bySes = new Map();
    const add = (code, mjd, type, text) => { const k = code + "|" + type; if (!bySes.has(k)) bySes.set(k, { code, mjd, type, items: [] }); bySes.get(k).items.push(text); };
    const names = ctxData.params;
    R.eop.forEach((c, k) => {
      const p = R.EOP_COLS.filter((x) => names[x])[k];
      for (const { a } of c.parts || []) if (a.det) for (const z of a.det.zs) if (Math.abs(z.z) >= th.LAST[0]) add(z.code, z.mjd, z.type, `${names[p].label} ${sgn(z.z)}× the earlier WRMS`);
    });
    if (ops && !R.comb && !R.chk) {
      const ai = ops.acs.findIndex((x) => x.key === ac.key);
      if (ai >= 0) {
        const S = ops.sessions, C = ops.cells, types = new Set(f.types), nAc = ops.acs.length;
        const cnt = new Map(), mine = new Map();
        for (let k = 0; k < C.i.length; k++) { if (C.st[k] > 0) cnt.set(C.i[k], (cnt.get(C.i[k]) || 0) + 1); if (C.a[k] === ai) mine.set(C.i[k], C.st[k]); }
        for (let i = 0; i < S.mjd.length; i++) {
          if (!types.has(S.type[i]) || S.mjd[i] < R.wO.from || S.mjd[i] >= R.wO.now || (cnt.get(i) || 0) < Math.max(3, 0.4 * nAc)) continue;
          const st = mine.has(i) ? mine.get(i) : 0;
          if (st === 0 || st === 3) add(S.code[i], S.mjd[i], S.type[i], st === 0 ? "not delivered (" + (cnt.get(i) || 0) + " ACs did)" : (ops.status[st] || "not combined"));
        }
      }
    }
    return [...bySes.values()].sort((p, q) => q.mjd - p.mjd);
  }
  let ctxData = null;

  // ---- plots --------------------------------------------------------------------------------------------
  function plots(R, ctx, h) {
    const { data, f } = ctx;
    const S = data.sessions, types = new Set(f.types);
    const ref = R.comb || R.chk ? "FINALS" : "IVS";
    const sysList = h.obsSystems();
    const lo = R.w.periodFrom, hi = R.w.now;
    PLOT_PARAMS.filter((p) => data.params[p]).forEach((p, k) => {
      const div = plotDivs[k];
      const s = data.series.find((x) => x.ac === ctx.ac.key && x.ref === ref && x.param === p);
      const cell = R.eop[R.EOP_COLS.filter((x) => data.params[x]).indexOf(p)];
      const flagged = new Set();
      for (const { a } of (cell && cell.parts) || []) if (a.det) for (const z of a.det.zs) if (Math.abs(z.z) >= R.thresholds.LAST[0]) flagged.add(z.code + "|" + z.type);
      const traces = [], shapes = [];
      const unit = data.params[p].unit;
      if (k === 0) {
        const lg = $("rep-legend");
        lg.innerHTML = sysList.map((sys) => `<span class="rep-lg"><i class="rep-dot" style="background:${sys.color}"></i>${esc(sys.name)}</span>`).join("") +
          sysList.map((sys) => `<span class="rep-lg"><i class="rep-band" style="background:${sys.soft};border-color:${sys.color}"></i>earlier offset ± WRMS (${esc(sys.name)})</span>`).join("") +
          `<span class="rep-lg"><i class="rep-dot rep-ring"></i>≥ ${R.thresholds.LAST[0]}× the earlier WRMS off</span>`;
      }
      for (const sys of sysList) {
        const x = [], y = [], e = [], t = [], big = [];
        if (s) for (let j = 0; j < s.i.length; j++) {
          const i = s.i[j];
          if (s.v[j] === null || !types.has(S.type[i]) || S.mjd[i] < lo || S.mjd[i] >= hi || !sys.has(S.type[i])) continue;
          x.push(h.mjdToDate(S.mjd[i])); y.push(s.v[j]); e.push(s.e[j]);
          t.push(`${S.code[i].toUpperCase()} (${S.type[i]})`); big.push(flagged.has(S.code[i] + "|" + S.type[i]));
        }
        if (!x.length) continue;
        traces.push({ type: "scatter", mode: "markers", x, y, text: t, name: sys.name, showlegend: false,
          marker: { color: sys.color, size: x.map((_, j) => (big[j] ? 9 : 5)), line: { color: h.css("--critical"), width: x.map((_, j) => (big[j] ? 2 : 0)) } },
          hovertemplate: `%{text}<br>%{x|%Y-%m-%d}<br>%{y:.1f} ${unit}<extra></extra>` });
        const part = ((cell && cell.parts) || []).find((q) => q.sys.key === sys.key);
        const q = part && part.a.det;
        if (q) shapes.push({ type: "rect", xref: "paper", x0: 0, x1: 1, yref: "y", y0: q.priorOffset - q.priorWrms, y1: q.priorOffset + q.priorWrms, fillcolor: sys.soft, line: { width: 0 }, layer: "below" });
      }
      plotImgs[k].classList.remove("ready"); div.classList.remove("has-img");
      if (!traces.length) { div.textContent = `${data.params[p].label}: no residuals of ${ctx.ac.name} in this period.`; div.classList.add("rep-empty"); return; }
      div.classList.remove("rep-empty");
      const layout = h.baseLayout({
        height: 190, margin: { l: 48, r: 8, t: 26, b: 28 }, shapes,
        title: { text: `${data.params[p].label} [${unit}]`, font: { size: 12 }, x: 0.01, xanchor: "left", y: 0.97 },
        xaxis: { range: [h.mjdToDate(lo), h.mjdToDate(hi)], gridcolor: h.css("--grid"), linecolor: h.css("--axis"), zerolinecolor: h.css("--axis"), tickformat: "%b %Y" },
        yaxis: { gridcolor: h.css("--grid"), linecolor: h.css("--axis"), zerolinecolor: h.css("--axis"), zerolinewidth: 1.5 },
      });
      Plotly.react(div, traces, layout, h.config).then(() => printImage(div, plotImgs[k])).catch(() => {});
    });
  }

  // A static copy of each plot at the print size (Plotly sizes its SVG to the screen width, which breaks in a PDF):
  // hidden on screen, shown instead of the live plot when printing. Light colours whatever the theme.
  function printImage(div, img) {
    if (!div.data || !div.layout || !window.Plotly) return;
    const L = JSON.parse(JSON.stringify(div.layout)), ink = "#222", ax = (a) => ({ ...(a || {}), gridcolor: "#e2e2e2", linecolor: "#888", zerolinecolor: "#888", color: ink });
    delete L.width; delete L.autosize;
    const layout = { ...L, width: 380, height: 230, paper_bgcolor: "#fff", plot_bgcolor: "#fff", font: { ...(L.font || {}), color: ink, size: 11 },
      margin: { l: 52, r: 10, t: 28, b: 30 }, xaxis: ax(L.xaxis), yaxis: ax(L.yaxis) };
    if (layout.title && layout.title.font) layout.title.font = { ...layout.title.font, color: ink, size: 12 };
    Plotly.toImage({ data: JSON.parse(JSON.stringify(div.data)), layout }, { format: "png", width: 380, height: 230, scale: 2 }).then((url) => {
      img.src = url; img.classList.add("ready"); div.classList.add("has-img");
    }).catch(() => {});
  }

  // ---- page ---------------------------------------------------------------------------------------------
  function build(root, h) {
    root.innerHTML = `
      <div class="rep-toolbar card">
        <label>Analysis centre <select id="rep-ac"></select></label>
        <button type="button" id="rep-print" class="rep-btn" title="Print the report or save it as PDF">Print / save as PDF</button>
        <span class="note">One page per analysis centre for the IVS Analysis Coordinator. Fixed: the last 90 days, all session types, the default ITRF; EOP compared with the IVS combination (IVS and ACo: with USNO finals2000A).</span>
      </div>
      <article class="rep-page" id="rep-page">
        <header class="rep-head">
          <h2 id="rep-title"></h2>
          <p class="rep-meta" id="rep-meta"></p>
        </header>
        <section class="card rep-sec"><h3>Summary</h3><div id="rep-tiles" class="rep-areas"></div><div id="rep-text"></div></section>
        <section class="card rep-sec rep-eop"><h3 id="rep-plots-title">EOP residuals</h3><div class="rep-legend" id="rep-legend"></div><div class="rep-plots" id="rep-plots"></div><p class="note" id="rep-plots-note"></p><div id="rep-eop-table"></div></section>
        <div class="rep-two">
          <section class="card rep-sec"><h3>Stations</h3><div id="rep-sta"></div></section>
          <section class="card rep-sec"><h3>Baselines</h3><div id="rep-bl"></div></section>
        </div>
        <section class="card rep-sec"><h3>Delivery and combination</h3><div id="rep-del"></div></section>
        <section class="card rep-sec"><h3>Sessions to look at</h3><div id="rep-ses"></div></section>
        <p class="note rep-foot" id="rep-foot"></p>
      </article>`;
    const grid = $("rep-plots");
    for (let k = 0; k < PLOT_PARAMS.length; k++) { const div = document.createElement("div"); div.className = "rep-plot"; grid.append(div); plotDivs[k] = div;
      const img = document.createElement("img"); img.className = "rep-pimg"; img.alt = ""; grid.append(img); plotImgs[k] = img; }
    $("rep-ac").addEventListener("change", () => { acKey = $("rep-ac").value; h.rerender(); });
    $("rep-print").addEventListener("click", () => window.print());
    // print in the light theme whatever the screen uses (restored afterwards)
    let theme0 = null;
    window.addEventListener("beforeprint", () => { const r = document.documentElement; theme0 = r.getAttribute("data-theme"); r.setAttribute("data-theme", "light"); });
    window.addEventListener("afterprint", () => { const r = document.documentElement; if (theme0 === null) r.removeAttribute("data-theme"); else r.setAttribute("data-theme", theme0); });
    built = true;
  }

  function render(data, ops, trf, f, h) {
    const root = $("report-root");
    if (!built) build(root, h);
    ctxData = data;
    const acs = acList(data, ops);
    if (!acs.some((a) => a.key === acKey)) acKey = acs.length ? acs[0].key : null;
    const sel = $("rep-ac");
    if (sel.options.length !== acs.length) sel.replaceChildren(...acs.map((a) => Object.assign(document.createElement("option"), { value: a.key, textContent: a.name })));
    sel.value = acKey;
    const ac = acs.find((a) => a.key === acKey);
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);
    const R = window.IvsDash.reportInputs(data, ops, trf, f, h, ac);
    const ctx = { data, ac, f, d, th: R.thresholds };
    const kind = R.comb ? "IVS combined solution" : R.chk ? "ACo check combination" : "analysis centre";
    $("rep-title").textContent = `IVS ${R.comb || R.chk ? "product" : "analysis centre"} report: ${ac.name}`;
    const w = R.w;
    $("rep-meta").innerHTML = `${esc(kind)} · session types ${esc(f.types.join(", "))} · recent window ${d(w.from)} to ${d(w.now - 1)} (${w.days} days), compared with the two years before` +
      (w.clamped ? ` (the period chosen is longer: statuses judge the last year, the plots show the whole period since ${d(w.periodFrom)})` : "") +
      ` · latest results: EOP ${Number.isFinite(w.end) ? d(w.end) : "–"}${ops ? ", protocols " + (Number.isFinite(R.wO.end) ? d(R.wO.end) : "–") : ""}${trf ? ", SINEX " + (Number.isFinite(R.wT.end) ? d(R.wT.end) : "–") : ""}` +
      ` · generated ${new Date().toISOString().slice(0, 10)} from the IVS Analysis Monitor`;

    // summary
    const T = buildText(R, ctx);
    const area = (label, s) => `<span class="rep-area st-${s}"><span class="st-icon">${ICON[s]}</span> ${esc(label)}</span>`;
    const stOf = (cs) => cs.reduce((p, c) => (RANK[c.status] > RANK[p] ? c.status : p), "none");
    const areas = [];
    if (R.opc.length) areas.push(area("Delivery & combination", stOf(R.opc)));
    areas.push(area("EOP", stOf(R.eop)), area("Stations (Up)", R.staCell ? R.staCell.status : "none"), area("Baselines", R.blCell ? R.blCell.status : "none"));
    $("rep-tiles").innerHTML = `<span class="rep-overall st-${R.overall}"><span class="st-icon">${ICON[R.overall]}</span> Overall: ${LABEL[R.overall]}</span>` + areas.join("");
    const nF = T.flagged.length;
    let html = `<p><b>Overall status: ${stWord(R.overall)}</b>. ` + (R.overall === "none" ? `${esc(ac.name)} has no results in the recent window (EOP, combination protocols or SINEX).`
      : nF ? `${plural(nF, "item")} flagged by the dashboard rules (the same rules and thresholds as the Dashboard tab).`
      : `Nothing is flagged by the dashboard rules.`) + `</p>`;
    if (T.flagged.length) html += `<h4>Flagged</h4><ul>${T.flagged.map((x) => `<li class="st-line">${stWord(x.s)} ${esc(x.t)}</li>`).join("")}</ul>`;
    if (T.fine.length) html += `<h4>In order</h4><ul>${T.fine.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
    if (T.changes.length) html += `<h4>Changed against the earlier window</h4><ul>${T.changes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
    else if (R.overall !== "none") html += `<h4>Changed against the earlier window</h4><p>No parameter, station level or baseline repeatability changed by more than 20 % in scatter.</p>`;
    if (T.nodata.length) html += `<h4>No data</h4><ul>${T.nodata.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
    $("rep-text").innerHTML = html;

    // plots and tables
    const ref = R.comb || R.chk ? "USNO finals2000A" : "the IVS combined solution";
    $("rep-plots-title").textContent = `EOP residuals: ${ac.name} − ${R.comb || R.chk ? "finals" : "IVS"}`;
    plots(R, ctx, h);
    $("rep-plots-note").textContent = `${ac.name} minus ${ref} per session in the period (colours: S/X and VGOS); the shaded band is the earlier WRMS about the earlier offset; ringed points are sessions at least ${R.thresholds.LAST[0]}× the earlier WRMS off.`;
    $("rep-eop-table").innerHTML = eopTable(R, ctx);
    $("rep-sta").innerHTML = stationTable(R) || `<p class="note">${esc(R.staCell && R.staCell.why ? R.staCell.why[0] : "No station data.")}</p>`;
    $("rep-bl").innerHTML = baselineTable(R) || `<p class="note">${esc(R.blCell && R.blCell.why ? R.blCell.why[0] : "No baseline data.")}</p>`;
    $("rep-del").innerHTML = deliveryTable(ops, ac, R, f, d) || `<p class="note">${R.comb || R.chk ? "Not applicable: this is not a contributing analysis centre." : "No delivery data for this AC in the combination protocols."}</p>`;
    const fs = flaggedSessions(R, ops, ac, f, d, R.thresholds);
    $("rep-ses").innerHTML = fs.length
      ? `<div class="table-wrap"><table class="compact rep-table rep-left"><thead><tr><th>Session</th><th>Type</th><th>Date</th><th>Why</th></tr></thead><tbody>${fs.slice(0, 15).map((x) =>
        `<tr><th scope="row">${esc(x.code.toUpperCase())}</th><td>${esc(x.type)}</td><td>${d(x.mjd)}</td><td class="wrap">${esc(x.items.join("; "))}</td></tr>`).join("")}</tbody></table></div>` +
        (fs.length > 15 ? `<p class="note">${fs.length - 15} older sessions not shown.</p>` : "")
      : `<p class="note">No session in the recent window with a large EOP residual or a missing delivery.</p>`;
    $("rep-foot").textContent = `Status rules as on the Dashboard tab: each cell compares the recent window with the AC's own two years before (spread check/problem from ${R.thresholds.SPREAD[0]}×/${R.thresholds.SPREAD[1]}×, offset change ${R.thresholds.SHIFT[0]}×/${R.thresholds.SHIFT[1]}×, latest session ${R.thresholds.LAST[0]}×/${R.thresholds.LAST[1]}× the earlier WRMS). ` +
      `Text generated from these numbers by fixed templates. IVS Analysis Monitor, a private monitoring tool, not an official IVS product.`;
  }

  window.IvsReport = { render, setAc(k) { if (k) acKey = k; }, ac: () => acKey };
})();
