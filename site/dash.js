// IVS Analysis Monitor: Dashboard. Traffic-light status per AC and per station, comparing the
// recent window (last N days) with the same series in the two years before it, so a cell turns
// amber/red when something changed, not when an AC or station is simply less precise than others.
(function () {
  "use strict";
  const { summarize, median } = window.IvsStats;
  const $ = (id) => document.getElementById(id);

  const PRIOR_DAYS = 730;
  const MIN_RECENT = 3, MIN_PRIOR = 8;
  const RANK = { none: 0, good: 1, warn: 2, bad: 3 };
  const LABEL = { none: "no data", good: "OK", warn: "check", bad: "problem" };
  const ICON = { none: "–", good: "✓", warn: "!", bad: "✕" };
  const worst = (xs) => xs.reduce((p, q) => (RANK[q] > RANK[p] ? q : p), "none");
  const fmt = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–");

  // Thresholds, also listed in the note under the tables.
  // Thresholds, in units of the earlier WRMS of the same series. Chosen from a backtest over
  // 2022-2026 (every two weeks, all AC series) so that each rule alone flags about 3 % (check) and
  // 0.5-1 % (problem) of normal EOP series; also listed in the note under the tables.
  const SPREAD = [2, 3];   // robust spread of the recent residuals (1.4826 MAD)
  const SHIFT = [1.5, 2.5]; // |median recent residual|: offset change
  const LAST = [5, 8];      // |residual| of the latest session
  const grade = (x, t) => (x >= t[1] ? "bad" : x >= t[0] ? "warn" : "good");

  // Robust clean (5 robust standard deviations about the median), as in the Stations view.
  function clean(pts) {
    if (pts.length < 5) return pts;
    const med = median(pts.map((p) => p.v));
    const rsd = 1.4826 * median(pts.map((p) => Math.abs(p.v - med)));
    return rsd > 0 ? pts.filter((p) => Math.abs(p.v - med) <= 5 * rsd) : pts;
  }
  const summ = (pts) => summarize(pts.map((p) => p.v), pts.map((p) => p.e));

  // Compare recent points with earlier points of one series: residuals about the earlier offset
  // in units of the earlier WRMS (both after robust cleaning). Returns {status, ratio, text, why}.
  function assess(prior, recent, unit, d = 1) {
    const p = prior.length >= MIN_PRIOR ? summ(clean(prior)) : null;
    if (!p || !(p.wrms > 0)) {
      return { status: "none", text: recent.length ? `new · N ${recent.length}` : "–",
        why: [`${prior.length} earlier sessions: too few to define the normal level`] };
    }
    if (!recent.length) {
      const lastM = Math.max(...prior.map((x) => x.mjd));
      return { status: "none", stale: lastM, text: "–", why: [`no recent session (last one MJD ${Math.round(lastM)})`] };
    }
    const z = recent.map((x) => (x.v - p.offset) / p.wrms);
    const mz = median(z);
    const spread = 1.4826 * median(z.map((x) => Math.abs(x - mz)));
    const last = recent.reduce((a, b) => (b.mjd > a.mjd ? b : a));
    const zl = (last.v - p.offset) / p.wrms;
    // Spread and offset need a few sessions; with one or two only the latest session is judged.
    const few = recent.length < MIN_RECENT;
    const g = { spread: few ? "good" : grade(spread, SPREAD), shift: few ? "good" : grade(Math.abs(mz), SHIFT), last: grade(Math.abs(zl), LAST) };
    const status = worst(Object.values(g));
    const sgn = (x) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(1);
    // The cell shows the reason that triggered, else the spread ratio.
    const text = g.last === status && status !== "good" ? `latest ${sgn(zl)}×`
      : g.shift === status && status !== "good" ? `offset ${sgn(mz)}×`
      : few ? `latest ${sgn(zl)}×` : `×${spread.toFixed(2)}`;
    const r = summ(recent);
    const why = [
      `earlier: WRMS ${fmt(p.wrms, d)} ${unit}, offset ${fmt(p.offset, d)} ${unit} (N ${p.n})`,
      `recent: spread ${spread.toFixed(2)}× the earlier WRMS, offset change ${sgn(mz)}× (N ${recent.length}, WRMS ${fmt(r ? r.wrms : NaN, d)} ${unit})`,
      `latest ${last.code.toUpperCase()}: ${sgn(zl)}× the earlier WRMS`,
    ];
    if (few) why[1] = `recent: only ${recent.length} session(s), judged on the latest`;
    return { status, ratio: few ? NaN : spread, text, why };
  }

  // Assess legacy S/X and VGOS separately (their noise levels differ a lot); the worse one counts.
  // With `active` (systems observed by anyone in the recent window), a series that stopped while
  // others continued is flagged instead of left empty.
  function assessBySystem(pts, w, unit, d, h, active) {
    const parts = [];
    for (const sys of h.systems()) {
      const sel = pts.filter((p) => sys.has(p.type));
      if (!sel.length) continue;
      const a = assess(sel.filter((p) => p.mjd < w.from), sel.filter((p) => p.mjd >= w.from), unit, d);
      parts.push({ sys, a });
    }
    if (!parts.length) return { status: "none", text: "–", why: ["no sessions"] };
    if (active) for (const x of parts) {
      if (x.a.stale && active.has(x.sys.key)) {
        const day = h.mjdToDate(x.a.stale).toISOString().slice(0, 10);
        // Stopped within ~4 months before the window: flag; stopped long ago: just say so.
        x.a = x.a.stale >= w.from - 120
          ? { status: "warn", ratio: Infinity, text: `none since ${day.slice(8)}.${day.slice(5, 7)}.`,
              why: [`no recent ${x.sys.name} session, last one ${day}, while other ACs delivered`] }
          : { status: "none", text: `stopped ${day.slice(0, 7)}`, why: [`no ${x.sys.name} session since ${day}`] };
      }
    }
    const judged = parts.filter((x) => x.a.status !== "none");
    if (!judged.length) return { status: "none", text: parts.map((x) => x.a.text).find((t) => t !== "–") || "–", why: parts.flatMap((x) => [x.sys.name + ": " + x.a.why[0]]) };
    const top = judged.reduce((p, q) => (RANK[q.a.status] > RANK[p.a.status] || (q.a.status === p.a.status && (q.a.ratio || 0) > (p.a.ratio || 0)) ? q : p));
    return {
      status: top.a.status, ratio: top.a.ratio,
      text: top.a.text,
      why: parts.flatMap((x) => [`${x.sys.name}:`, ...x.a.why.map((l) => "  " + l)]),
    };
  }

  // ---- windows ---------------------------------------------------------------------------
  // Products arrive weeks after a session, so the recent window ends at the latest session with
  // results in each source (EOP, combination protocols, SINEX), not today.
  function windows(f, h, end, eopSessions) {
    const today = Math.floor(Date.now() / 86400e3 + 40587);
    const days = Number($("f-recent").value) || 90;
    const now = Number.isFinite(end) ? Math.floor(end) + 1 : today;
    const from = now - days, active = new Set();
    const S = eopSessions;
    for (let i = 0; i < S.mjd.length; i++) {
      if (S.mjd[i] < from || !f.types.includes(S.type[i])) continue;
      for (const sys of h.systems()) if (sys.has(S.type[i])) active.add(sys.key);
    }
    return { today, now, end, days, from, priorFrom: from - PRIOR_DAYS, active };
  }
  const latest = (S, f, ok = () => true) => {
    let m = -Infinity;
    for (let i = 0; i < S.mjd.length; i++) if (f.types.includes(S.type[i]) && ok(i)) m = Math.max(m, S.mjd[i]);
    return m;
  };

  // ---- per-AC rows -------------------------------------------------------------------------
  const EOP_COLS = ["xpol", "ypol", "ut1", "dx", "dy"];

  function eopCells(data, ac, w, f, h) {
    const S = data.sessions, types = new Set(f.types);
    // ACs are compared with the IVS combination; the combination itself with C04.
    const ref = ac.key === data.combined_ac ? "C04" : "IVS";
    return EOP_COLS.filter((p) => data.params[p]).map((p) => {
      const s = data.series.find((x) => x.ac === ac.key && x.ref === ref && x.param === p);
      const pts = [];
      if (s) for (let k = 0; k < s.i.length; k++) {
        const i = s.i[k];
        if (S.mjd[i] < w.priorFrom || !types.has(S.type[i]) || s.v[k] === null) continue;
        pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: s.v[k], e: s.e[k] });
      }
      const a = assessBySystem(pts, w, data.params[p].unit, 1, h, w.active);
      a.why.unshift(`${data.params[p].label}, ${ac.name} − ${ref === "C04" ? "IERS 20 C04" : "IVS combined"}`);
      a.link = `#eop?param=${p}&ref=${ref}&range=1095`;
      return a;
    });
  }

  function opsCells(ops, ac, w, f) {
    const S = ops.sessions, C = ops.cells, types = new Set(f.types);
    const a = ops.acs.findIndex((x) => x.key === ac.key);
    let noneText = "–";
    const none = (why) => ({ status: "none", text: noneText, why: [why] });
    if (a < 0) return [none("not in the combination protocols"), none(""), none(""), none("")];
    const prior = [], recent = [];
    for (let k = 0; k < C.i.length; k++) {
      if (C.a[k] !== a) continue;
      const i = C.i[k], m = S.mjd[i];
      if (!types.has(S.type[i]) || m < w.priorFrom) continue;
      const c = { i, m, code: S.code[i], type: S.type[i], st: C.st[k], lat: C.lat[k], vf: C.vf[k] };
      (m >= w.from ? recent : prior).push(c);
    }
    if (!recent.some((c) => c.st > 0)) noneText = "none";
    // Sessions that most regular ACs have already delivered: an AC that has not is behind.
    const delivered = (c) => c.st > 0;
    const usual = new Set(types);
    for (const t of types) {
      const p = prior.filter((c) => c.type === t);
      if (!p.length || p.filter(delivered).length / p.length < 0.5) usual.delete(t);
    }
    const out = [];
    // 1. delivery
    {
      const others = new Map();  // session -> delivered by how many ACs
      for (let k = 0; k < C.i.length; k++) if (C.st[k] > 0) others.set(C.i[k], (others.get(C.i[k]) || 0) + 1);
      const nAc = ops.acs.length;
      const due = recent.filter((c) => usual.has(c.type) && (others.get(c.i) || 0) >= Math.max(3, 0.4 * nAc))
        .sort((p, q) => q.m - p.m);
      let behind = 0;
      for (const c of due) { if (delivered(c)) break; behind++; }
      const missed = due.filter((c) => !delivered(c));
      const pRate = prior.filter((c) => usual.has(c.type));
      const rate0 = pRate.length ? pRate.filter(delivered).length / pRate.length : NaN;
      const rate1 = due.length ? (due.length - missed.length) / due.length : NaN;
      if (!usual.size) out.push(none("did not deliver most sessions of the selected types before"));
      else if (!due.length) out.push(none("no recent session delivered by most ACs yet"));
      else out.push({
        status: behind >= 3 || rate1 < rate0 - 0.3 ? "bad" : behind >= 1 || rate1 < rate0 - 0.15 ? "warn" : "good",
        text: behind ? `${behind} behind` : `${due.length - missed.length}/${due.length}`,
        why: [`${due.length - missed.length} of ${due.length} recent sessions delivered that most ACs delivered (${Math.round(100 * rate0)} % before)`,
          behind ? `latest ${behind} not delivered: ` + due.slice(0, behind).map((c) => c.code.toUpperCase()).join(", ") : "latest delivered",
          missed.length ? "missing: " + missed.map((c) => c.code.toUpperCase()).slice(0, 8).join(", ") : ""].filter(Boolean),
        link: "#ops?range=365",
      });
    }
    // 2. combined: share of delivered sessions that went into the combination
    {
      const d0 = prior.filter((c) => c.st === 1 || c.st === 3), d1 = recent.filter((c) => c.st === 1 || c.st === 3);
      const notcomb = recent.filter((c) => c.st === 3);
      if (d1.length < MIN_RECENT) out.push(none(`${d1.length} recent sessions arrived in time`));
      else {
        const s0 = d0.length ? d0.filter((c) => c.st === 1).length / d0.length : 1;
        const s1 = d1.filter((c) => c.st === 1).length / d1.length;
        out.push({
          status: notcomb.length >= 3 || s1 < s0 - 0.3 ? "bad" : notcomb.length >= 1 || s1 < s0 - 0.15 ? "warn" : "good",
          text: `${Math.round(100 * s1)} %`,
          why: [`${Math.round(100 * s1)} % of the recent solutions that arrived in time were combined (${Math.round(100 * s0)} % before)`,
            notcomb.length ? "in time, not combined: " + notcomb.map((c) => c.code.toUpperCase()).join(", ") : ""].filter(Boolean),
          link: "#ops?range=365",
        });
      }
    }
    // 3. latency (days after session start)
    {
      const l0 = median(prior.map((c) => c.lat ?? NaN)), l1 = median(recent.map((c) => c.lat ?? NaN));
      const n1 = recent.filter((c) => Number.isFinite(c.lat)).length;
      if (n1 < MIN_RECENT || !Number.isFinite(l0)) out.push(none(`${n1} recent latencies`));
      else out.push({
        status: l1 > 2 * l0 && l1 > l0 + 7 ? "bad" : l1 > 1.5 * l0 && l1 > l0 + 3 ? "warn" : "good",
        text: `${fmt(l1, 0)} d`,
        why: [`median latency ${fmt(l1, 1)} days (N ${n1}) vs ${fmt(l0, 1)} days before`], link: "#ops?range=365",
      });
    }
    // 4. variance factor in the combination
    {
      const v0 = median(prior.filter((c) => c.st === 1).map((c) => c.vf ?? NaN));
      const r1 = recent.filter((c) => c.st === 1 && Number.isFinite(c.vf));
      const v1 = median(r1.map((c) => c.vf));
      if (r1.length < MIN_RECENT || !Number.isFinite(v0)) out.push(none(`${r1.length} recent variance factors`));
      else {
        const q = Math.max(v1 / v0, v0 / v1);
        out.push({
          status: q >= 2 ? "bad" : q >= 1.5 ? "warn" : "good", text: fmt(v1, 2),
          why: [`median variance factor ${fmt(v1, 2)} (N ${r1.length}) vs ${fmt(v0, 2)} before`], link: "#ops?range=365",
        });
      }
    }
    return out;
  }

  // Station position / baseline series of trf.json as points {mjd, code, type, v, e}.
  function trfPts(trf, s, vKey, sKey, w, types) {
    const S = trf.sessions, pts = [];
    for (let k = 0; k < s.i.length; k++) {
      const i = s.i[k];
      if (S.mjd[i] < w.priorFrom || !types.has(S.type[i])) continue;
      pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: s[vKey][k], e: s[sKey][k] });
    }
    return pts;
  }

  // Median WRMS ratio over the AC's stations (Up) or baselines, with the flagged ones listed.
  function trfCell(list, label, link) {
    const judged = list.filter((x) => x.a.status !== "none");
    if (!judged.length) return { status: "none", text: list.length ? "no recent" : "no SINEX", why: [list.length ? `no ${label} with enough sessions` : "no session SINEX files of this AC"] };
    const ratio = median(judged.map((x) => x.a.ratio).filter(Number.isFinite));
    const bad = judged.filter((x) => x.a.status === "bad"), warn = judged.filter((x) => x.a.status === "warn");
    const share = bad.length / judged.length;
    const status = worst([grade(ratio, SPREAD), share > 0.3 ? "bad" : share > 0.15 ? "warn" : "good"]);
    return {
      status, ratio, text: Number.isFinite(ratio) ? `×${ratio.toFixed(2)}` : `${bad.length + warn.length}/${judged.length}`,
      why: [`median recent spread over ${judged.length} ${label}: ${ratio.toFixed(2)}× the earlier WRMS`,
        `${bad.length} problem, ${warn.length} check`,
        ...bad.slice(0, 8).map((x) => "✕ " + x.name)],
      link,
    };
  }

  // ---- rendering --------------------------------------------------------------------------
  function cell(td, a, onClick) {
    td.className = "st st-" + a.status;
    td.title = [LABEL[a.status].toUpperCase(), ...a.why].join("\n");
    const i = document.createElement("span");
    i.className = "st-icon"; i.textContent = ICON[a.status];
    i.setAttribute("aria-label", LABEL[a.status]);
    td.append(i);
    if (a.text && a.text !== ICON[a.status]) td.append(document.createTextNode(" " + a.text));
    if (onClick || a.link) {
      td.classList.add("link");
      td.addEventListener("click", onClick || (() => { location.hash = a.link; }));
    }
  }

  function table(id, head, rows) {
    const t = $(id);
    const tr = document.createElement("tr");
    for (const hd of head) {
      const th = document.createElement("th");
      th.textContent = hd[0]; if (hd[1]) th.title = hd[1];
      tr.append(th);
    }
    t.querySelector("thead").replaceChildren(tr);
    const tb = t.querySelector("tbody");
    tb.replaceChildren(...rows);
  }

  function tiles(id, counts, what) {
    const el = $(id);
    el.replaceChildren();
    for (const s of ["bad", "warn", "good"]) {
      const d = document.createElement("div");
      d.className = "tile st-" + s;
      d.innerHTML = `<span class="tile-n">${counts[s] || 0}</span><span class="tile-l"><span class="st-icon">${ICON[s]}</span> ${what} ${LABEL[s]}</span>`;
      el.append(d);
    }
  }

  function renderAcs(data, ops, trf, w, wO, wT, f, h) {
    const types = new Set(f.types);
    const acs = data.acs.filter((a) => f.acs.includes(a.key));
    for (const a of ops ? ops.acs : []) if (f.acs.includes(a.key) && !acs.some((x) => x.key === a.key)) acs.push(a);
    const counts = {}, idle = [];
    const rows = acs.map((ac) => {
      const comb = ac.key === data.combined_ac;
      // Delivery and combination columns do not apply to the combined solution itself.
      const opc = ops && !comb ? opsCells(ops, ac, wO, f) : [];
      const cells = [...opc, ...eopCells(data, ac, w, f, h)];
      if (trf) {
        const sta = trf.pos.filter((s) => s.ac === ac.key).map((s) => ({
          name: trf.stations[s.st] || s.st, a: assessBySystem(trfPts(trf, s, "u", "su", wT, types), wT, "mm", 1, h) }));
        const bl = trf.bl.filter((s) => s.ac === ac.key).map((s) => ({
          name: s.bl.split("-").map((c) => trf.stations[c] || c).join("–"), a: assessBySystem(trfPts(trf, s, "v", "s", wT, types), wT, "mm", 1, h) }));
        cells.push(trfCell(sta, "stations (Up)", "#sta?comp=u&range=1095"), trfCell(bl, "baselines", "#bl?range=1095"));
      } else cells.push({ status: "none", text: "…", why: ["loading station data"] }, { status: "none", text: "…", why: ["loading station data"] });
      const overall = worst(cells.map((c) => c.status));
      if (overall === "none" && trf) { idle.push(ac.name); return null; }
      counts[overall] = (counts[overall] || 0) + 1;
      const tr = document.createElement("tr");
      if (comb) tr.className = "combined";
      const name = document.createElement("td");
      name.textContent = ac.name;
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 2)) });
      tr.append(name, ov);
      if (ops && comb) {
        const td = document.createElement("td");
        td.colSpan = 4; td.className = "st-na"; td.textContent = "combined solution";
        tr.append(td);
      }
      for (const c of cells) { const td = document.createElement("td"); cell(td, c); tr.append(td); }
      return { tr, rank: RANK[overall], name: ac.name, comb };
    }).filter(Boolean);
    rows.sort((p, q) => (p.comb - q.comb) || (q.rank - p.rank) || p.name.localeCompare(q.name));
    const P = (k) => (data.params[k] ? data.params[k].label : k);
    table("dash-acs", [["AC"], ["Status"],
      ["Delivery", "Recent sessions that most ACs already delivered: delivered / due, or how many of the latest are missing"],
      ["Combined", "Share of the solutions that arrived in time that went into the combination"],
      ["Latency", "Median days from session start to arrival of the SINEX"],
      ["Var. factor", "Median variance factor in the combination"],
      ...EOP_COLS.filter((p) => data.params[p]).map((p) => [P(p), `${P(p)} vs IVS combined (IVS: vs C04): recent WRMS / earlier WRMS`]),
      ["Stations Up", "Median over stations of the recent / earlier WRMS of the Up component"],
      ["Baselines", "Median over baselines of the recent / earlier length WRMS"]], rows.map((r) => r.tr));
    tiles("dash-ac-tiles", counts, "ACs");
    $("dash-acs-idle").textContent = idle.length ? `No data in the recent window or the two years before: ${idle.join(", ")}.` : "";
  }

  function renderStations(trf, w, f, h) {
    const types = new Set(f.types), ivs = trf.combined_ac, S = trf.sessions;
    const counts = {};
    const items = [];
    const recentOther = [];
    for (const s of trf.pos.filter((x) => x.ac === ivs)) {
      const name = trf.stations[s.st] || s.st;
      let lastM = -Infinity, nRecent = 0;
      for (const i of s.i) {
        if (!types.has(S.type[i])) continue;
        lastM = Math.max(lastM, S.mjd[i]);
        if (S.mjd[i] >= w.from) nRecent++;
      }
      if (!Number.isFinite(lastM) || lastM < w.priorFrom) continue;
      if (!nRecent) { recentOther.push({ name, lastM }); continue; }
      const comps = [["u", "su"], ["n", "sn"], ["e", "se"]].map(([c, sc]) => {
        const a = assessBySystem(trfPts(trf, s, c, sc, w, types), w, "mm", 1, h);
        a.why.unshift(`${name} ${c.toUpperCase()}, IVS combined solution`);
        return a;
      });
      const bls = trf.bl.filter((b) => b.ac === ivs && b.bl.split("-").includes(s.st)).map((b) => ({
        name: b.bl.split("-").map((c) => trf.stations[c] || c).join("–"), a: assessBySystem(trfPts(trf, b, "v", "s", w, types), w, "mm", 1, h) }));
      const blCell = trfCell(bls, "baselines", null);
      // Same station in the AC solutions: if most ACs flag it, it is the station, not an AC.
      const acFlags = [];
      for (const p of trf.pos.filter((x) => x.st === s.st && x.ac !== ivs && f.acs.includes(x.ac))) {
        const a = assessBySystem(trfPts(trf, p, "u", "su", w, types), w, "mm", 1, h);
        if (a.status !== "none") acFlags.push({ ac: p.ac, st: a.status });
      }
      const nb = acFlags.filter((x) => x.st === "bad").length;
      const acCell = acFlags.length
        ? { status: nb > acFlags.length / 2 ? "bad" : nb >= Math.max(2, acFlags.length / 4) ? "warn" : "good", text: `${nb}/${acFlags.length}`,
            why: [`${nb} of ${acFlags.length} AC solutions flag the Up component as a problem`,
              ...acFlags.filter((x) => x.st !== "good").map((x) => `${ICON[x.st]} ${(trf.acs.find((a) => a.key === x.ac) || {}).name || x.ac}`)] }
        : { status: "none", text: "–", why: ["no AC series with enough sessions"] };
      const cells = [...comps, blCell, acCell];
      const overall = worst(cells.map((c) => c.status));
      counts[overall] = (counts[overall] || 0) + 1;
      const tr = document.createElement("tr");
      const td0 = document.createElement("td"); td0.textContent = name; td0.title = s.st;
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 2)) });
      const last = document.createElement("td");
      last.textContent = `${Math.round(w.today - lastM)} d ago`;
      const nr = document.createElement("td"); nr.textContent = String(nRecent);
      tr.append(td0, ov, last, nr);
      const pick = (comp) => () => { window.IvsTrf.pick("sta", ivs, s.st); location.hash = `#sta?comp=${comp}&range=1095`; };
      cells.forEach((c, k) => {
        const td = document.createElement("td");
        cell(td, c, k < 3 ? pick(["u", "n", "e"][k]) : k === 4 ? pick("u") : null);
        tr.append(td);
      });
      items.push({ tr, rank: RANK[overall], name, n: nRecent });
    }
    items.sort((p, q) => (q.rank - p.rank) || (q.n - p.n) || p.name.localeCompare(q.name));
    table("dash-sta", [["Station"], ["Status"], ["Last session"], ["Sessions", "Sessions in the recent window"],
      ["Up"], ["North"], ["East"],
      ["Baselines", "Median over the station's baselines of the recent / earlier length WRMS (IVS combined)"],
      ["ACs flagging Up", "AC solutions whose Up component is a problem for this station: many ACs means the station changed"]],
    items.map((x) => x.tr));
    tiles("dash-sta-tiles", counts, "stations");
    recentOther.sort((p, q) => q.lastM - p.lastM);
    $("dash-sta-idle").textContent = recentOther.length
      ? `Not observed in the recent window (last session): ` + recentOther.map((x) => `${x.name} (${Math.round(w.today - x.lastM)} d)`).join(", ") + "."
      : "";
  }

  function render(data, ops, trf, f, h) {
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);
    const eEnd = latest(data.sessions, f);
    const w = windows(f, h, eEnd, data.sessions);
    const delivered = new Set();
    if (ops) ops.cells.st.forEach((st, k) => { if (st > 0) delivered.add(ops.cells.i[k]); });
    const oEnd = ops ? latest(ops.sessions, f, (i) => delivered.has(i)) : NaN;
    const wO = ops ? windows(f, h, oEnd, data.sessions) : w;
    const wT = trf ? windows(f, h, latest(trf.sessions, f), data.sessions) : w;
    const age = (x) => (Number.isFinite(x.end) ? `${d(x.end)} (${Math.round(x.today - x.end)} d ago)` : "–");
    // Results normally lag 2-4 weeks; much older means the update or the data flow stalled.
    const stale = Number.isFinite(eEnd) && w.today - eEnd > 45;
    $("dash-window").textContent = `Recent: the last ${w.days} days of results, compared with the two years before · ` +
      `latest results: EOP ${age(w)}, protocols ${age(wO)}` + (trf ? `, SINEX ${age(wT)}` : "") +
      (stale ? " · ! no new EOP results for over 45 days" : "") + ` · ${f.types.join(", ")}`;
    $("dash-window").classList.toggle("flag", stale);
    renderAcs(data, ops, trf, w, wO, wT, f, h);
    if (trf) renderStations(trf, wT, f, h);
    else { $("dash-sta").querySelector("tbody").replaceChildren(); $("dash-sta-idle").textContent = "Loading station data…"; }
  }

  window.IvsDash = { render, _assess: assess };
})();
