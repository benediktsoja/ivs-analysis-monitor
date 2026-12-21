// IVS Analysis Monitor: Dashboard. Traffic-light status per AC and per station, comparing the
// recent window (last N days) with the same series in the two years before it, so a cell turns
// amber/red when something changed, not when an AC or station is simply less precise than others.
(function () {
  "use strict";
  const { summarize, median } = window.IvsStats;
  const $ = (id) => document.getElementById(id);

  const PRIOR_DAYS = 730;
  const MAX_STATUS_DAYS = 365;
  const MIN_RECENT = 3, MIN_PRIOR = 8;
  // Counts of flagged items (sessions not combined, sessions with an outlier, ...) are judged
  // against the earlier rate p: check when k or more out of n would happen in fewer than 2.5 %
  // of windows (binomial tail), problem below 0.5 %.
  function binomTail(k, n, p) {  // P(X >= k), X ~ Bin(n, p)
    if (k <= 0) return 1;
    let term = Math.pow(1 - p, n), cdf = 0;
    for (let j = 0; j < k; j++) { cdf += term; term *= ((n - j) / (j + 1)) * (p / (1 - p)); }
    return Math.max(0, 1 - cdf);
  }
  const countStatus = (k, n, p) => { const t = binomTail(k, n, Math.min(0.9, Math.max(p, 0.02))); return t < 0.005 ? "bad" : t < 0.025 ? "warn" : "good"; };
  const RANK = { none: 0, good: 1, warn: 2, bad: 3 };
  const LABEL = { none: "no data", good: "OK", warn: "check", bad: "problem" };
  const ICON = { none: "–", good: "✓", warn: "!", bad: "✕" };
  const worst = (xs) => xs.reduce((p, q) => (RANK[q] > RANK[p] ? q : p), "none");
  const fmt = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : "–");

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
      return { status: "none", text: recent.length ? (prior.length ? `new · N ${recent.length}` : `no earlier data · N ${recent.length}`) : "–",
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
    // The cell shows the number of the rule that triggered (signed: latest session or offset change), else the
    // spread ratio; which rule it is stays in the tooltip, so the columns keep narrow.
    const rule = g.last === status && status !== "good" ? "latest" : g.shift === status && status !== "good" ? "offset" : few ? "latest" : "spread";
    const text = rule === "latest" ? `${sgn(zl)}×` : rule === "offset" ? `${sgn(mz)}×` : `×${spread.toFixed(2)}`;
    const r = summ(recent);
    const dv = (x) => `${x >= 0 ? "+" : "−"}${fmt(Math.abs(x), d)} ${unit}`;  // signed difference in the unit
    const dLast = last.v - p.offset, dMed = mz * p.wrms;
    // each number once; short lines, so that the tooltip does not wrap
    const wr = `WRMS ${fmt(r ? r.wrms : NaN, d)} ${unit} (N ${recent.length})`, spr = `spread ×${spread.toFixed(2)}`;
    const offL = `recent: offset change ${sgn(mz)}× earlier WRMS (${dv(dMed)})`;
    const why = [
      rule === "latest" ? `shown: latest ${last.code.toUpperCase()}, ${sgn(zl)}× earlier WRMS (${dv(dLast)})`
        : rule === "offset" ? `shown: offset change ${sgn(mz)}× earlier WRMS (${dv(dMed)})`
        : `shown: recent spread ×${spread.toFixed(2)} earlier WRMS`,
      `earlier (2 y): offset ${fmt(p.offset, d)} ${unit}, WRMS ${fmt(p.wrms, d)} ${unit} (N ${p.n})`,
    ];
    if (few) why.push(`recent: only ${recent.length} session(s), judged on the latest`);
    else if (rule === "offset") why.push(`recent: ${spr}, ${wr}`);
    else if (rule === "spread") why.push(offL, `recent: ${wr}`);
    else why.push(offL, `recent: ${spr}, ${wr}`);
    if (rule !== "latest") why.push(`latest ${last.code.toUpperCase()}: ${sgn(zl)}× earlier WRMS (${dv(dLast)})`);
    if (rule !== "spread") why.push("(signed: + above, − below the earlier offset)");
    // The same reason in words, for the KPI tiles ("usual" = WRMS of this series in the two years
    // before the recent window): what the multiplier is and why the colour.
    const x2 = (v) => `${Math.abs(v).toFixed(1)}×`;
    const reason = g.last === status && status !== "good" ? `latest session off by ${x2(zl)} its usual scatter`
      : g.shift === status && status !== "good" ? `offset shifted by ${x2(mz)} its usual scatter`
      : few ? `latest session off by ${x2(zl)} its usual scatter` : `recent scatter ${spread.toFixed(2)}× its usual`;
    // numbers behind the verdict (the Report tab words them): z of every recent session in earlier WRMS
    const det = { spread, shift: mz, zl, g, few, n: recent.length, nPrior: p.n, lastCode: last.code, lastMjd: last.mjd,
      priorWrms: p.wrms, priorOffset: p.offset, recentWrms: r ? r.wrms : NaN, recentOffset: r ? r.offset : NaN,
      zs: recent.map((x, k) => ({ code: x.code, mjd: x.mjd, type: x.type, z: z[k], v: x.v })) };
    return { status, ratio: few ? NaN : spread, lastZ: Math.abs(zl), wrms: r ? r.wrms : NaN, text, why, reason, det };
  }

  // Assess legacy S/X and VGOS separately (their noise levels differ a lot); the worse one counts.
  // With `active` (systems observed by anyone in the recent window), a series that stopped while
  // others continued is flagged instead of left empty.
  function assessBySystem(pts, w, unit, d, h, active) {
    const parts = [];
    for (const sys of h.obsSystems()) {
      const sel = pts.filter((p) => sys.has(p.type));
      if (!sel.length) continue;
      const a = assess(sel.filter((p) => p.mjd < w.from), sel.filter((p) => p.mjd >= w.from), unit, d);
      parts.push({ sys, a });
    }
    if (!parts.length) return { status: "none", text: "–", why: ["no sessions"] };
    // active: observing systems with sessions in the window (Set), or, better, per system the
    // latest session any AC has results for with the same reference (Map from coverage()): a
    // series counts as stopped only when the others went on after its last point.
    const goneOn = (x) => (active instanceof Map ? (active.get(x.sys.key) ?? -Infinity) > x.a.stale + 3 : active.has(x.sys.key));
    if (active) for (const x of parts) {
      if (x.a.stale && goneOn(x)) {
        const day = h.mjdToDate(x.a.stale).toISOString().slice(0, 10);
        // Stopped within ~4 months before the window: flag; stopped long ago: just say so.
        x.a = x.a.stale >= w.from - 120
          ? { status: "warn", ratio: Infinity, since: x.a.stale, text: `none since ${day.slice(8)}.${day.slice(5, 7)}.`,
              why: [`no recent ${x.sys.name} session, last one ${day}, while other ACs delivered`] }
          : { status: "none", text: `stopped ${day.slice(0, 7)}`, why: [`no ${x.sys.name} session since ${day}`] };
      }
    }
    const judged = parts.filter((x) => x.a.status !== "none");
    if (!judged.length) return { status: "none", text: parts.map((x) => x.a.text).find((t) => t !== "–") || "–", why: parts.flatMap((x) => [x.sys.name + ": " + x.a.why[0]]) };
    const top = judged.reduce((p, q) => (RANK[q.a.status] > RANK[p.a.status] || (q.a.status === p.a.status && (q.a.ratio || 0) > (p.a.ratio || 0)) ? q : p));
    const short = (sys) => (sys.key === "vgos" ? "VGOS" : "S/X");
    return {
      status: top.a.status, ratio: top.a.ratio, since: top.a.since, lastZ: top.a.lastZ, wrms: top.a.wrms,
      text: top.a.text, parts, top: top.a,
      reason: top.a.reason ? `${parts.length > 1 ? short(top.sys) + ": " : ""}${top.a.reason}` : top.a.text,
      why: parts.flatMap((x) => [`${x.sys.name}:`, ...x.a.why.map((l) => "  " + l)]),
    };
  }

  // Per observing system: the latest session with a value for this reference and parameter in any
  // AC series (e.g. C04 ends weeks before the latest results). Cached per data object.
  let covCache = new WeakMap();
  function coverage(D, ref, param, h) {
    if (!covCache.has(D)) covCache.set(D, new Map());
    const c = covCache.get(D), key = ref + "|" + param;
    if (!c.has(key)) {
      const out = new Map(), sys = h.obsSystems();
      for (const s of D.series) {
        if (s.ref !== ref || s.param !== param) continue;
        for (let k = 0; k < s.i.length; k++) {
          if (s.v[k] === null) continue;
          const i = s.i[k], y = sys.find((x) => x.has(D.sessions.type[i]));
          if (y && !(out.get(y.key) >= D.sessions.mjd[i])) out.set(y.key, D.sessions.mjd[i]);
        }
      }
      c.set(key, out);
    }
    return c.get(key);
  }

  // ---- windows ---------------------------------------------------------------------------
  // Products arrive weeks after a session, so the recent window ends at the latest session with
  // results in each source (EOP, combination protocols, SINEX), not today.
  function windows(f, h, end, eopSessions) {
    const today = Math.floor(Date.now() / 86400e3 + 40587);
    // The ribbon's period is the recent window: "last N days" as such, "since ..." / custom from that date
    // (calendar), "Since 2020" from 2020-01-01; it ends with the latest result (or the custom end).
    const numeric = /^\d+$/.test(f.range), calendar = !numeric;
    let now = Number.isFinite(end) ? Math.floor(end) + 1 : today;
    if (Number.isFinite(f.to)) now = Math.min(now, f.to);
    const periodFrom = numeric ? now - Number(f.range) : Number.isFinite(f.from) ? f.from : 58849;  // 58849 = 2020-01-01
    // The statuses judge at most the last MAX_STATUS_DAYS against the two years before them; a longer period only
    // widens the plots (a "Since 2020" window would have no earlier data at all to compare with).
    const from = Math.max(periodFrom, now - MAX_STATUS_DAYS);
    const days = Math.max(1, Math.round(now - from)), active = new Set();
    const S = eopSessions;
    for (let i = 0; i < S.mjd.length; i++) {
      if (S.mjd[i] < from || !f.types.includes(S.type[i])) continue;
      for (const sys of h.obsSystems()) if (sys.has(S.type[i])) active.add(sys.key);
    }
    return { today, now, end, days, from, calendar, periodFrom, clamped: from > periodFrom, priorFrom: from - PRIOR_DAYS,
      lo: Math.min(from - PRIOR_DAYS, periodFrom), active };
  }
  // The reference series (C04 especially) are published weeks after the sessions: when the last residual is much
  // older than the latest session, say why the points stop.
  const endNote = (lastPt, w, d, refName) => (Number.isFinite(lastPt) && w.now - lastPt > 14
    ? ` The points end ${d(lastPt)}: ${refName} does not cover the later sessions yet (select "finals" for newer ones).` : "");
  // how the window is named in the card headers
  const winText = (w, d) => (w.clamped ? `the last ${w.days} days (the period is longer: the statuses judge the last year, the plots show the whole period since ${d(w.periodFrom)})`
    : w.calendar ? `since ${d(w.from)} (${w.days} days)` : `the last ${w.days} days`);
  const latest = (S, f, ok = () => true) => {
    let m = -Infinity;
    for (let i = 0; i < S.mjd.length; i++) if (f.types.includes(S.type[i]) && ok(i)) m = Math.max(m, S.mjd[i]);
    return m;
  };

  // ---- per-AC rows -------------------------------------------------------------------------
  const EOP_COLS = ["xpol", "ypol", "ut1", "dx", "dy"];

  function eopCells(data, ac, w, f, h) {
    const S = data.sessions, types = new Set(f.types);
    // ACs are compared with the IVS combination; the combination itself and ACo with C04 (f.combRef: finals2000A for the Report).
    const ref = ac.key === data.combined_ac || ac.key === data.check_ac ? (f.combRef || "C04") : "IVS";
    return EOP_COLS.filter((p) => data.params[p]).map((p) => {
      const s = data.series.find((x) => x.ac === ac.key && x.ref === ref && x.param === p);
      const pts = [];
      if (s) for (let k = 0; k < s.i.length; k++) {
        const i = s.i[k];
        if (S.mjd[i] < w.priorFrom || S.mjd[i] >= w.now || !types.has(S.type[i]) || s.v[k] === null) continue;
        pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: s.v[k], e: s.e[k] });
      }
      const a = assessBySystem(pts, w, data.params[p].unit, 1, h, coverage(data, ref, p, h));
      a.why.unshift(`${data.params[p].label}, ${ac.name} − ${{ C04: "IERS 20u24 C04", FINALS: "USNO finals2000A" }[ref] || "IVS combined"}`);
      a.link = `#eop?param=${p}&ref=${ref}`;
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
      if (!types.has(S.type[i]) || m < w.priorFrom || m >= w.now) continue;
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
        text: `${due.length - missed.length}/${due.length}`,
        why: [`${due.length - missed.length} of ${due.length} recent sessions delivered that most ACs delivered (${Math.round(100 * rate0)} % before)`,
          behind ? `latest ${behind} not delivered: ` + due.slice(0, behind).map((c) => c.code.toUpperCase()).join(", ") : "latest delivered",
          missed.length ? "missing: " + missed.map((c) => c.code.toUpperCase()).slice(0, 8).join(", ") : ""].filter(Boolean),
        link: "#ops?",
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
          status: countStatus(notcomb.length, d1.length, 1 - s0),
          text: `${Math.round(100 * s1)} %`,
          why: [`${Math.round(100 * s1)} % of the recent solutions that arrived in time were combined (${Math.round(100 * s0)} % before)`,
            notcomb.length ? "in time, not combined: " + notcomb.map((c) => c.code.toUpperCase()).join(", ") : ""].filter(Boolean),
          link: "#ops?",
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
        why: [`median latency ${fmt(l1, 1)} days (N ${n1}) vs ${fmt(l0, 1)} days before`], link: "#ops?",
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
          why: [`median variance factor ${fmt(v1, 2)} (N ${r1.length}) vs ${fmt(v0, 2)} before`], link: "#ops?",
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
      if (S.mjd[i] < w.priorFrom || S.mjd[i] >= w.now || !types.has(S.type[i])) continue;
      pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: s[vKey][k], e: s[sKey][k] });
    }
    return pts;
  }

  // Median WRMS ratio over the AC's stations (Up) or baselines, with the flagged ones listed.
  function trfCell(list, label, link) {
    const judged = list.filter((x) => x.a.status !== "none");
    if (!judged.length) return { status: "none", text: list.length ? "no recent" : "no SINEX", why: [list.length ? `no ${label} with enough sessions` : "no session SINEX files of this AC"] };
    const ratio = median(judged.map((x) => x.a.ratio).filter(Number.isFinite));
    // With only one or two recent sessions per series there is no spread: use the latest sessions.
    const lastZ = median(judged.map((x) => x.a.lastZ).filter(Number.isFinite));
    const useSpread = Number.isFinite(ratio);
    const bad = judged.filter((x) => x.a.status === "bad"), warn = judged.filter((x) => x.a.status === "warn");
    const share = bad.length / judged.length;
    const status = worst([useSpread ? grade(ratio, SPREAD) : grade(lastZ, LAST), share > 0.3 ? "bad" : share > 0.15 ? "warn" : "good"]);
    // The level in mm: median over the stations of their recent WRMS (in the system that was judged).
    const lvl = median(judged.map((x) => x.a.wrms).filter(Number.isFinite));
    const mm = Number.isFinite(lvl) ? `${lvl.toFixed(1)} mm ` : "";
    return {
      status, ratio, text: mm + (useSpread ? `×${ratio.toFixed(2)}` : `${fmt(lastZ, 1)}×`),
      why: [...(mm ? [`median recent WRMS over the ${label}: ${lvl.toFixed(1)} mm`] : []), useSpread ? `median recent spread over ${judged.length} ${label}: ${ratio.toFixed(2)}× the earlier WRMS`
        : `only one or two recent sessions per series: median |latest residual| over ${judged.length} ${label}: ${fmt(lastZ, 1)}× the earlier WRMS`,
        `${bad.length} problem, ${warn.length} check`,
        ...bad.slice(0, 8).map((x) => "✕ " + x.name)],
      link,
    };
  }

  // Baseline repeatability: the fitted curve √(a² + (b·L)²) over the baselines (stats.js fitRep)
  // at REP_L km, recent window vs the two years before, per observing system (the worse counts).
  // Per baseline the weighted RMS of the residuals about its trend (about zero: the recent window
  // has only a few sessions per baseline, an RMS about their own mean would be biased low).
  // Ratio of the worse observing system. Thresholds (recent / earlier) from the backtest 2024-26: AC 2.0 % check /
  // 0.9 % problem, station (IVS, its baselines) 2.5 % / 1.3 %.
  const REP_T = { ac: [1.5, 1.8], sta: [1.8, 2.6] };
  const { fitRep, repAt, REP_L } = window.IvsStats;
  function wrms0(v, e) {
    let sw = 0, sr = 0;
    for (let k = 0; k < v.length; k++) if (e[k] > 0 && Number.isFinite(v[k])) { const w = 1 / (e[k] * e[k]); sw += w; sr += w * v[k] * v[k]; }
    return sw ? Math.sqrt(sr / sw) : NaN;
  }
  function repOf(trf, series, a0, a1, types, sys, minN) {
    const S = trf.sessions, pts = [];
    for (const s of series) {
      const v = [], e = [];
      for (let k = 0; k < s.i.length; k++) {
        const i = s.i[k];
        if (S.mjd[i] >= a0 && S.mjd[i] < a1 && types.has(S.type[i]) && sys.has(S.type[i])) { v.push(s.v[k]); e.push(s.s[k]); }
      }
      if (v.length >= minN) pts.push({ L: trf.baselines[s.bl], w: wrms0(v, e) });
    }
    return { rep: pts.length >= 5 ? repAt(fitRep(pts)) : NaN, n: pts.length };
  }
  function blRep(trf, series, w, types, h, T, link) {
    if (!series.length) return { status: "none", text: "no SINEX", why: ["no baseline series"], link };
    // One value for the column: the repeatability of all selected session types (S/X and VGOS) in one fit. The
    // ratio and the status are those of the worse observing system (recent vs the two years before): a pooled
    // ratio also moves when the mix of S/X and VGOS baselines changes, without any system getting worse.
    const all = { has: () => true };
    const r1 = repOf(trf, series, w.from, w.now, types, all, MIN_RECENT), r0 = repOf(trf, series, w.priorFrom, w.from, types, all, 5);
    if (!Number.isFinite(r1.rep) && !Number.isFinite(r0.rep)) return { status: "none", text: "–", why: ["fewer than 5 baselines with enough sessions"], link };
    const parts = [];
    let top = null;
    for (const sys of h.obsSystems()) {
      const p1 = repOf(trf, series, w.from, w.now, types, sys, MIN_RECENT), p0 = repOf(trf, series, w.priorFrom, w.from, types, sys, 5);
      const q = p0.rep > 0 ? p1.rep / p0.rep : NaN;
      if (Number.isFinite(q) && !(top && top.q >= q)) top = { sys, q };
      if (Number.isFinite(p1.rep) || Number.isFinite(p0.rep))
        parts.push(`${sys.name}: ${fmt(p1.rep, 1)} mm (${p1.n} baselines) vs ${fmt(p0.rep, 1)} mm (${p0.n})` + (Number.isFinite(q) ? `, ×${q.toFixed(2)}` : ""));
    }
    const ratio = top ? top.q : NaN;
    return {
      status: Number.isFinite(ratio) ? grade(ratio, T) : "none", ratio,
      text: Number.isFinite(r1.rep) ? `${r1.rep.toFixed(1)} mm` + (Number.isFinite(ratio) ? ` ×${ratio.toFixed(2)}` : "") : "no recent",
      why: [`baseline repeatability at ${REP_L} km (fitted √(a² + (b·L)²)), all selected session types: ${fmt(r1.rep, 1)} mm (${r1.n} baselines) recent, ${fmt(r0.rep, 1)} mm (${r0.n}) in the two years before`,
        top ? `ratio recent / earlier of the worse system (${top.sys.name}): ×${ratio.toFixed(2)}; ! from ×${T[0]}, ✕ from ×${T[1]}` : "no system with both recent and earlier baselines",
        ...parts],
      link,
    };
  }

  // ---- rendering --------------------------------------------------------------------------
  let filtered = false;  // a session filter (correlator, first analysis, station) is active
  function cell(td, a, onClick) {
    td.className = "st st-" + a.status;
    const note = filtered && /^(none since|stopped)/.test(a.text || "") ? ["stopped within this selection only (a session filter is active)"] : [];
    td.title = [LABEL[a.status].toUpperCase(), ...a.why, ...note].join("\n");
    const i = document.createElement("span");
    i.className = "st-icon"; i.textContent = ICON[a.status];
    i.setAttribute("aria-label", LABEL[a.status]);
    td.append(i);
    if (a.text && a.text !== ICON[a.status]) td.append(document.createTextNode(" " + a.text));
    if (onClick || a.link) {
      td.classList.add("link");
      td.tabIndex = 0;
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

  // Per observing system: the latest session of any AC series (SINEX positions), so that a
  // series that stopped while others went on shows "none since".
  function trfCoverage(trf, h) {
    if (trf._cov) return trf._cov;
    const out = new Map(), sys = h.obsSystems(), S = trf.sessions;
    for (const s of trf.pos) for (const i of s.i) {
      const y = sys.find((x) => x.has(S.type[i]));
      if (y && !(out.get(y.key) >= S.mjd[i])) out.set(y.key, S.mjd[i]);
    }
    return (trf._cov = out);
  }

  // The status cells of one AC (delivery, combined, latency, variance factor, the EOP columns, Stations Up and
  // Baselines), shared by the dashboard table and the Report tab; `detail` keeps the pieces for the latter.
  function acCells(data, ops, trf, w, wO, wT, f, h, wI, ac) {
    const types = new Set(f.types);
    const comb = ac.key === data.combined_ac, chk = ac.key === data.check_ac;
    // Delivery and combination columns do not apply to the combined solution itself, nor to ACo (EOP level only).
    const opc = ops && !comb && !chk ? opsCells(ops, ac, wO, f) : [];
    const eop = eopCells(data, ac, w, f, h);
    const cells = [...opc, ...eop];
    const detail = { comb, chk, opc, eop, sta: [], wS: null };
    if (trf) {
      // the combined row on the window of the IVS combined SINEX, as its KPI tiles
      const wS = comb ? wI : wT, cov = trfCoverage(trf, h);
      detail.wS = wS;
      const sta = trf.pos.filter((s) => s.ac === ac.key).map((s) => ({
        name: trf.stations[s.st] || s.st, a: assessBySystem(trfPts(trf, s, "u", "su", wS, types), wS, "mm", 1, h) }));
      detail.sta = sta;
      const blSeries = trf.bl.filter((s) => s.ac === ac.key);
      detail.blSeries = blSeries;
      // AC-level: has the AC's SINEX series stopped while others went on?
      const lastAc = Math.max(-Infinity, ...trf.pos.filter((s) => s.ac === ac.key).map((s) => trf.sessions.mjd[s.i[s.i.length - 1]] ?? -Infinity));
      const lastAll = Math.max(-Infinity, ...cov.values());
      if (!comb && Number.isFinite(lastAc) && lastAc < wS.from && lastAll > lastAc + 3) {
        const day = h.mjdToDate(lastAc).toISOString().slice(0, 10);
        const st = lastAc >= wS.from - 120 ? "warn" : "none";
        const c = { status: st, since: lastAc, text: st === "warn" ? `none since ${day.slice(8)}.${day.slice(5, 7)}.` : `stopped ${day.slice(0, 7)}`, why: [`no SINEX solution since ${day}, while other ACs delivered`] };
        cells.push(c, { ...c });
        detail.stopped = day;
      } else cells.push(trfCell(sta, "stations (Up)", "#sta?comp=u"), blRep(trf, blSeries, wS, types, h, REP_T.ac, "#bl?"));
    } else cells.push({ status: "none", text: "…", why: ["loading station data"] }, { status: "none", text: "…", why: ["loading station data"] });
    // One "none since" date for the whole row: the AC's last delivery in any of its series (the columns differ by days only
    // because each series has its own last session)
    const late = cells.filter((c) => c.status === "warn" && Number.isFinite(c.since));
    if (late.length > 1) {
      const m = Math.max(...late.map((c) => c.since)), day = h.mjdToDate(m).toISOString().slice(0, 10);
      for (const c of late) { c.text = `none since ${day.slice(8)}.${day.slice(5, 7)}.`; c.since = m; }
    }
    return { cells, detail };
  }

  function renderAcs(data, ops, trf, w, wO, wT, f, h, wI = wT) {
    // no session of the selected types left (types / session filter empty): no AC to judge
    const tset = new Set(f.types), any = data.sessions.type.some((t) => tset.has(t));
    const acs = data.acs.filter((a) => any && f.acs.includes(a.key));
    for (const a of ops && any ? ops.acs : []) if (f.acs.includes(a.key) && !acs.some((x) => x.key === a.key)) acs.push(a);
    const counts = {}, idle = [];
    const rows = acs.map((ac) => {
      const comb = ac.key === data.combined_ac, chk = ac.key === data.check_ac;
      const { cells } = acCells(data, ops, trf, w, wO, wT, f, h, wI, ac);
      const overall = worst(cells.map((c) => c.status));
      if (overall === "none" && trf) { idle.push(ac.name); return null; }
      if (!chk) counts[overall] = (counts[overall] || 0) + 1;  // ACo is a check, not an AC to count
      const tr = document.createElement("tr");
      if (comb || chk) tr.className = "combined";
      const name = document.createElement("td");
      name.textContent = ac.name;
      window.IvsStats.withRole(name, ac.key);
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 2)) });
      tr.append(name, ov);
      if (ops && (comb || chk)) {
        const td = document.createElement("td");
        td.colSpan = 4; td.className = "st-na"; td.textContent = chk ? "ACo combination" : "IVS combination";
        tr.append(td);
      }
      // An AC that delivers nothing / stopped usually does so in several columns: adjacent cells with the same
      // "none" / "none since ..." / "stopped ..." text are written once over all of them.
      const gap = (c) => c.status !== "good" && /^(none|stopped)/.test(c.text);
      for (let k = 0; k < cells.length;) {
        let n = 1;
        while (gap(cells[k]) && k + n < cells.length && gap(cells[k + n]) && cells[k + n].text === cells[k].text) n++;
        const td = document.createElement("td");
        cell(td, cells[k]);
        if (n > 1) { td.colSpan = n; td.classList.add("span"); }
        tr.append(td);
        k += n;
      }
      return { tr, rank: RANK[overall], name: ac.name, comb: comb || chk };
    }).filter(Boolean);
    rows.sort((p, q) => (p.comb - q.comb) || window.IvsStats.acCompare(p.name, q.name));
    const P = (k) => (data.params[k] ? data.params[k].label : k);
    // Without ops.json there are no delivery/combination cells: leave their columns out too.
    const opsHead = ops ? [
      ["Delivery", "Recent sessions that most ACs already delivered: delivered / due (hover for the missing ones)"],
      ["Combined", "Share of the solutions that arrived in time that went into the combination"],
      ["Latency", "Median days from session start to arrival of the SINEX"],
      ["Var. factor", "Median variance factor in the combination"]] : [];
    table("dash-acs", [["AC"], ["Status"], ...opsHead,
      ...EOP_COLS.filter((p) => data.params[p]).map((p) => [P(p), `${P(p)} vs IVS combined (IVS: vs C04): robust spread of the recent residuals in units of the earlier WRMS, or the rule that triggered (offset change, latest session)`]),
      ["Stations Up", "Median over stations of the recent Up WRMS (mm) and of the robust spread of the recent Up residuals in units of the earlier WRMS"],
      ["Baselines", `Baseline repeatability at ${REP_L} km (fitted curve), recent and its ratio to the two years before`]], rows.map((r) => r.tr));
    tiles("dash-ac-tiles", counts, "ACs");
    $("dash-acs-idle").textContent = idle.length ? `No recent data (EOP, combination or SINEX): ${idle.join(", ")}.` : "";
  }

  // Data yield of a station from the official IVS analysis reports: share of its scheduled
  // observations used per session (0 when missed / not correlated / not used). Recent median
  // against the station's sessions before (lower is worse), and the sessions without usable data.
  function yieldIndex(ops, f) {
    const out = new Map();
    if (!ops || !ops.master || !ops.reports) return out;
    const M = ops.master, types = new Set(f.types);
    for (let i = 0; i < M.code.length; i++) {
      const rp = (ops.reports[M.code[i]] || {}).ivs;
      if (!rp || !rp.stations || !types.has(M.type[i])) continue;
      for (const [n, [sch, , used, flag]] of Object.entries(rp.stations)) {
        if (!sch) continue;
        if (!out.has(n)) out.set(n, []);
        out.get(n).push({ mjd: M.mjd[i], share: flag ? 0 : (100 * (used || 0)) / sch, flag, code: M.code[i] });
      }
    }
    return out;
  }
  function yieldCell(pts, w) {
    if (!pts || !pts.length) return { status: "none", text: "–", why: ["no IVS analysis report with this station"] };
    const rec = pts.filter((p) => p.mjd >= w.from), pri = pts.filter((p) => p.mjd < w.from && p.mjd >= w.priorFrom);
    if (!rec.length) return { status: "none", text: "–", why: ["no IVS analysis report in the recent window"] };
    const v1 = rec.map((p) => p.share), v0 = pri.map((p) => p.share);
    const m1 = median(v1), lost = rec.filter((p) => p.flag);
    const why = [`median ${fmt(m1, 0)} % of the scheduled observations used in ${rec.length} recent sessions (IVS analysis reports)`,
      ...lost.map((p) => `${p.code.toUpperCase()}: ${p.flag}`)];
    const text = `${fmt(m1, 0)} %` + (lost.length ? ` (${lost.length} lost)` : "");
    if (v0.length < MIN_TYPE) return { status: lost.length ? "warn" : "none", text, why: [...why, `only ${v0.length} earlier sessions to compare with`] };
    // Backtest (90-day windows 2024-26): 5 % of the station windows have a median yield of 0
    // (station down: problem); a ratio below 0.45 occurs in another ~4 % (check).
    const m0 = median(v0), ratio = m0 > 0 ? m1 / m0 : 1;
    const s0 = pri.filter((p) => p.flag).length / pri.length;
    const st = ratio < 0.25 ? "bad" : ratio < 0.45 ? "warn" : "good";
    const sl = countStatus(lost.length, rec.length, s0);
    why.push(`before: median ${fmt(m0, 0)} % (N ${v0.length}), recent ×${fmt(ratio, 2)}; ${Math.round(100 * s0)} % of the sessions before without usable data`);
    return { status: worst([st, sl]), text, why };
  }

  function renderStations(trf, ops, w, f, h) {
    const types = new Set(f.types), ivs = trf.combined_ac, S = trf.sessions;
    const yld = yieldIndex(ops, f);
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
      const blCell = blRep(trf, trf.bl.filter((b) => b.ac === ivs && b.bl.split("-").includes(s.st)), w, types, h, REP_T.sta, null);
      // Same station in the AC solutions: if most ACs flag it, it is the station, not an AC.
      const acFlags = [];
      for (const p of trf.pos.filter((x) => x.st === s.st && x.ac !== ivs && x.ac !== trf.check_ac && f.acs.includes(x.ac))) {
        const a = assessBySystem(trfPts(trf, p, "u", "su", w, types), w, "mm", 1, h);
        if (a.status !== "none") acFlags.push({ ac: p.ac, st: a.status });
      }
      const nb = acFlags.filter((x) => x.st === "bad").length;
      const acCell = acFlags.length
        ? { status: nb > acFlags.length / 2 ? "bad" : nb >= Math.max(2, acFlags.length / 4) ? "warn" : "good", text: `${nb}/${acFlags.length}`,
            why: [`${nb} of ${acFlags.length} AC solutions flag the Up component as a problem`,
              ...acFlags.filter((x) => x.st !== "good").map((x) => `${ICON[x.st]} ${(trf.acs.find((a) => a.key === x.ac) || {}).name || x.ac}`)] }
        : { status: "none", text: "–", why: ["no AC series with enough sessions"] };
      const yc = ops && ops.reports ? [yieldCell(yld.get(name), w)] : [];
      const cells = [...comps, blCell, acCell, ...yc];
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
      const pick = (comp) => () => { window.IvsTrf.pick("sta", ivs, s.st); location.hash = `#sta?comp=${comp}`; };
      cells.forEach((c, k) => {
        const td = document.createElement("td");
        cell(td, c, k < 3 ? pick(["u", "n", "e"][k]) : k === 4 ? pick("u") : k === 5 ? () => { location.hash = "#ops?"; } : null);
        tr.append(td);
      });
      items.push({ tr, rank: RANK[overall], name, n: nRecent });
    }
    items.sort((p, q) => (q.rank - p.rank) || (q.n - p.n) || p.name.localeCompare(q.name));
    table("dash-sta", [["Station"], ["Status"], ["Last session"], ["Sessions", "Sessions in the recent window"],
      ["Up"], ["North"], ["East"],
      ["Baselines", `Repeatability at ${REP_L} km of the station's baselines (fitted curve, IVS combined), recent and its ratio to the two years before`],
      ["ACs flagging Up", "AC solutions whose Up component is a problem for this station: many ACs means the station changed"],
      ...(ops && ops.reports ? [["Data yield", "Median share of the station's scheduled observations used in the official IVS analysis (recent sessions); lost = missed, not correlated or not used"]] : [])],
    items.map((x) => x.tr));
    tiles("dash-sta-tiles", counts, "stations");
    recentOther.sort((p, q) => q.lastM - p.lastM);
    $("dash-sta-idle").textContent = recentOther.length
      ? `Not observed in the recent window (last session): ` + recentOther.map((x) => `${x.name} (${Math.round(w.today - x.lastM)} d)`).join(", ") + "."
      : "";
  }


  // ---- sessions ---------------------------------------------------------------------------------
  // One row per recent session. Each metric is graded against the sessions of the same type (R1,
  // R4, VO, ...) in the two years before the window: check beyond their 97.5th percentile, problem
  // when worse than all of them. "Higher is worse" for every metric (counts are negated).
  function quant(a, q) {
    const x = a.filter(Number.isFinite).sort((p, r) => p - r);
    if (!x.length) return NaN;
    const pos = (x.length - 1) * q, lo = Math.floor(pos);
    return x[lo] + (x[Math.min(lo + 1, x.length - 1)] - x[lo]) * (pos - lo);
  }
  const MIN_TYPE = 10;

  // East–west extent: 360° minus the largest gap between the station longitudes; north–south:
  // latitude range; longest chord between two stations [km].
  function geometry(ll) {
    if (ll.length < 2) return null;
    const lon = ll.map((p) => ((p[1] % 360) + 360) % 360).sort((a, b) => a - b);
    let gap = 360 - lon[lon.length - 1] + lon[0];
    for (let k = 1; k < lon.length; k++) gap = Math.max(gap, lon[k] - lon[k - 1]);
    const lat = ll.map((p) => p[0]);
    const xyz = ll.map(([a, o]) => { const r = Math.PI / 180; return [Math.cos(a * r) * Math.cos(o * r), Math.cos(a * r) * Math.sin(o * r), Math.sin(a * r)]; });
    let maxBl = 0;
    for (let p = 0; p < xyz.length; p++) for (let q = p + 1; q < xyz.length; q++) maxBl = Math.max(maxBl, 6371 * Math.hypot(...xyz[p].map((v, k) => v - xyz[q][k])));
    return { ew: 360 - gap, ns: Math.max(...lat) - Math.min(...lat), maxBl };
  }

  function sessionMetrics(data, ops, trf, f, from, priorFrom, h, until = Infinity) {
    const ivs = data.combined_ac;
    const types = new Set(f.types);
    const rows = new Map();  // code -> {code, type, mjd, m: {...}}
    const row = (code, type, mjd) => {
      if (!rows.has(code)) rows.set(code, { code, type, mjd, m: {}, x: {} });
      return rows.get(code);
    };
    const inRange = (m, t) => m >= priorFrom && m < until && types.has(t);
    // Operations: ACs combined, days until the combination.
    if (ops) {
      const S = ops.sessions, C = ops.cells, comb = new Map(), deliv = new Map();
      for (let k = 0; k < C.i.length; k++) {
        if (C.st[k] > 0) deliv.set(C.i[k], (deliv.get(C.i[k]) || 0) + 1);
        if (C.st[k] === 1) comb.set(C.i[k], (comb.get(C.i[k]) || 0) + 1);
      }
      for (let i = 0; i < S.code.length; i++) {
        if (!inRange(S.mjd[i], S.type[i])) continue;
        const r = row(S.code[i], S.type[i], S.mjd[i]);
        if (S.protocol[i]) {
          r.m.acs = -(comb.get(i) || 0); r.x.acs = `${comb.get(i) || 0} of ${deliv.get(i) || 0} delivered ACs combined`;
          if (S.combined_after[i] !== null) { r.m.lat = S.combined_after[i]; r.x.lat = `combined ${S.combined_after[i]} days after the session`; }
        } else if (deliv.get(i)) r.x.acs = `${deliv.get(i)} ACs delivered, no combination protocol yet`;
      }
    }
    // Observation efficiency: share of the scheduled observations used in the official IVS
    // analysis (session analysis report), stored negated like the counts.
    if (ops && ops.master && ops.reports) {
      const M = ops.master;
      for (let i = 0; i < M.code.length; i++) {
        const rp = (ops.reports[M.code[i]] || {}).ivs;
        if (!rp || !rp.scheduled || rp.used == null || !inRange(M.mjd[i], M.type[i])) continue;
        const r = row(M.code[i], M.type[i], M.mjd[i]);
        r.m.used = -100 * rp.used / rp.scheduled;
        r.x.used = `${rp.used} of ${rp.scheduled} scheduled observations used (${rp.correlated ?? "–"} correlated, ${rp.recoverable ?? "–"} recoverable)` +
          (rp.problems ? `\n${rp.problems.slice(0, 200)}` : "");
      }
    }
    // EOP: IVS combined vs the ribbon's reference (C04 or finals; normalized per type), its formal errors, AC agreement.
    const S = data.sessions, params = EOP_COLS.filter((p) => data.params[p]);
    const byType = (vals) => {  // code -> value, normalized per type with prior median / robust scale
      const out = new Map(), groups = new Map();
      for (const [i, v] of vals) {
        const t = S.type[i];
        if (!groups.has(t)) groups.set(t, []);
        if (S.mjd[i] < from) groups.get(t).push(v);
      }
      const scale = new Map([...groups].map(([t, a]) => {
        const med = median(a);
        return [t, { med, rsd: 1.4826 * median(a.map((x) => Math.abs(x - med))) }];
      }));
      for (const [i, v] of vals) { const sc = scale.get(S.type[i]); if (sc && sc.rsd > 0) out.set(i, (v - sc.med) / sc.rsd); }
      return out;
    };
    const perParam = { c04: [], sig: [], agree: [] };
    for (const p of params) {
      const unit = data.params[p].unit, label = data.params[p].label;
      const c = data.series.find((x) => x.ac === ivs && x.ref === sesRef && x.param === p);
      // IVS formal errors (f) are the same in every reference series; take them from the
      // finals2000A series, which reaches newer sessions than C04 (VO: recovered from the three
      // ccivs residual sigmas, vgos.py). C04's own errors jump to mas on some days, so f, not e.
      const fs = data.series.find((x) => x.ac === ivs && x.ref === "FINALS" && x.param === p) || c;
      if (c) {
        const vals = [], sig = new Map(), sigVals = [];
        for (let k = 0; k < c.i.length; k++) {
          const i = c.i[k];
          if (!inRange(S.mjd[i], S.type[i]) || c.v[k] === null) continue;
          vals.push([i, c.v[k]]);
        }
        if (fs) for (let k = 0; k < fs.i.length; k++) {
          const i = fs.i[k];
          if (inRange(S.mjd[i], S.type[i]) && fs.f[k] > 0) sigVals.push([i, fs.f[k]]);
        }
        perParam.c04.push({ p, label, unit, z: byType(vals), raw: new Map(vals) });
        // Formal error relative to the type's median (a ratio, not a robust z: always > 0).
        const med = new Map();
        for (const t of types) med.set(t, median(sigVals.filter(([i]) => S.type[i] === t && S.mjd[i] < from).map(([, v]) => v)));
        for (const [i, v] of sigVals) sig.set(i, v / med.get(S.type[i]));
        perParam.sig.push({ p, label, unit, r: sig, raw: new Map(sigVals) });
      }
      // Spread of the AC solutions about their median (1.4826 MAD across ACs of AC − IVS).
      const acv = new Map();
      for (const s of data.series) {
        if (s.ref !== "IVS" || s.param !== p || s.ac === ivs || s.ac === data.check_ac || !f.acs.includes(s.ac)) continue;
        for (let k = 0; k < s.i.length; k++) {
          const i = s.i[k];
          if (!inRange(S.mjd[i], S.type[i]) || s.v[k] === null) continue;
          if (!acv.has(i)) acv.set(i, []);
          acv.get(i).push(s.v[k]);
        }
      }
      const spread = [];
      for (const [i, v] of acv) if (v.length >= 3) { const m = median(v); spread.push([i, 1.4826 * median(v.map((x) => Math.abs(x - m)))]); }
      const med = new Map();
      for (const t of types) med.set(t, median(spread.filter(([i]) => S.type[i] === t && S.mjd[i] < from).map(([, v]) => v)));
      perParam.agree.push({ p, label, unit, r: new Map(spread.map(([i, v]) => [i, v / med.get(S.type[i])])), raw: new Map(spread), n: new Map([...acv].map(([i, v]) => [i, v.length])) });
    }
    for (let i = 0; i < S.code.length; i++) {
      if (!inRange(S.mjd[i], S.type[i])) continue;
      const r = row(S.code[i], S.type[i], S.mjd[i]);
      const zs = perParam.c04.filter((q) => q.z.has(i)).map((q) => ({ q, z: q.z.get(i) }));
      if (zs.length) {
        const top = zs.reduce((a, b) => (Math.abs(b.z) > Math.abs(a.z) ? b : a));
        r.m.c04 = Math.abs(top.z);
        r.t = r.t || {};
        r.t.c04 = `${top.q.label} ${top.z >= 0 ? "+" : "−"}${Math.abs(top.z).toFixed(1)}`;
        r.x.c04 = zs.map(({ q, z }) => `${q.label}: ${fmt(q.raw.get(i), 0)} ${q.unit} (${z >= 0 ? "+" : "−"}${Math.abs(z).toFixed(1)} robust σ of the type)`).join("\n");
      }
      const sg = perParam.sig.filter((q) => Number.isFinite(q.r.get(i)));
      if (sg.length) { r.m.sig = median(sg.map((q) => q.r.get(i))); r.x.sig = sg.map((q) => `${q.label}: ${fmt(q.raw.get(i), 1)} ${q.unit} (×${q.r.get(i).toFixed(2)} the type median)`).join("\n"); }
      const ag = perParam.agree.filter((q) => Number.isFinite(q.r.get(i)));
      if (ag.length) { r.m.agree = median(ag.map((q) => q.r.get(i))); r.x.agree = ag.map((q) => `${q.label}: AC spread ${fmt(q.raw.get(i), 1)} ${q.unit}, ${q.n.get(i)} ACs (×${q.r.get(i).toFixed(2)} the type median)`).join("\n"); }
    }
    // Stations and baselines of the IVS combined solution.
    if (trf) {
      const T = trf.sessions, nSta = new Map(), outl = new Map(), blz = new Map(), staOf = new Map();
      // Median and robust scale of the series before the window (selected session types only);
      // values are judged about that median.
      const scaleOf = (s, vKey) => {
        const v = [];
        for (let k = 0; k < s.i.length; k++) {
          const i = s.i[k];
          if (T.mjd[i] < from && T.mjd[i] >= priorFrom && types.has(T.type[i])) v.push(s[vKey][k]);
        }
        if (v.length < MIN_PRIOR) return { m: NaN, sc: NaN };
        const m = median(v);
        return { m, sc: 1.4826 * median(v.map((x) => Math.abs(x - m))) };
      };
      for (const s of trf.pos) {
        if (s.ac !== ivs) continue;
        const { m, sc } = scaleOf(s, "u");
        for (let k = 0; k < s.i.length; k++) {
          const i = s.i[k];
          if (!inRange(T.mjd[i], T.type[i])) continue;
          nSta.set(i, (nSta.get(i) || 0) + 1);
          if (!staOf.has(i)) staOf.set(i, []);
          staOf.get(i).push(s.st);
          if (sc > 0 && Math.abs(s.u[k] - m) > 8 * sc) {
            if (!outl.has(i)) outl.set(i, []);
            outl.get(i).push(`${trf.stations[s.st] || s.st} Up ${s.u[k] >= 0 ? "+" : ""}${s.u[k].toFixed(0)} mm`);
          }
        }
      }
      // Baselines: the session's scatter as a repeatability curve over its baselines at REP_L km
      // (|residual| / 0.6745 estimates σ per baseline; the robust fit takes the median).
      for (const s of trf.bl) {
        if (s.ac !== ivs) continue;
        for (let k = 0; k < s.i.length; k++) {
          const i = s.i[k];
          if (!inRange(T.mjd[i], T.type[i])) continue;
          if (!blz.has(i)) blz.set(i, []);
          blz.get(i).push({ L: trf.baselines[s.bl], w: Math.abs(s.v[k]) / 0.6745 });
        }
      }
      // Network geometry: stations of the IVS combined solution, else the stations the master
      // schedule kept in the session (sessions not combined yet).
      const llh = trf.llh || {};
      const byName = new Map(Object.entries(llh).map(([c, v]) => [v[2], c]));
      const geo = (r, codes, src) => {
        const g = geometry(codes.map((c) => llh[c]).filter(Boolean));
        if (!g) return;
        r.m.net = -g.ew; r.t = r.t || {}; r.t.net = `${codes.length} · ${Math.round(g.ew)}°`;
        r.x.net = `${codes.length} stations (${src}): east–west extent ${Math.round(g.ew)}° of longitude, north–south ${Math.round(g.ns)}° of latitude, longest baseline ${fmt(g.maxBl / 1e3, 1)} thousand km`;
      };
      for (const [i, codes] of staOf) geo(row(T.code[i], T.type[i], T.mjd[i]), codes, "IVS combined solution");
      if (ops && ops.master && ops.station_names) {
        const M = ops.master, names = ops.station_names;
        for (let i = 0; i < M.code.length; i++) {
          if (!inRange(M.mjd[i], M.type[i]) || !(M.state[i] >= 1) || M.status[i] === "cancelled" || M.status[i] === "failed") continue;
          const r = row(M.code[i], M.type[i], M.mjd[i]);
          if (r.m.net !== undefined) continue;
          const codes = M.stations[i].split(" ").filter(Boolean).map((c) => byName.get(names[c.toLowerCase()])).filter(Boolean);
          if (codes.length >= 2) geo(r, codes, "master schedule");
        }
      }
      for (const [i, n] of nSta) {
        const r = row(T.code[i], T.type[i], T.mjd[i]);
        r.m.sta = -n; r.x.sta = `${n} stations in the IVS combined solution`;
        const o = outl.get(i) || [];
        r.m.out = o.length; r.x.out = o.length ? "beyond 8 robust σ of the station's series:\n" + o.join("\n") : "no station beyond 8 robust σ in Up";
        r.t = r.t || {}; r.t.out = o.length ? o.map((x) => x.split(" Up")[0]).join(", ") : "0";
        const b = blz.get(i);
        if (b && b.length >= 5) { r.m.bl = repAt(fitRep(b)); r.x.bl = `${b.length} baselines: scatter of the session's length residuals at ${REP_L} km ${r.m.bl.toFixed(1)} mm (fitted √(a² + (b·L)²) to |residual| / 0.6745)`; }
      }
    }
    return [...rows.values()];
  }

  // Counts (ACs, stations) are stored negated so that "higher is worse" holds for every metric;
  // their quantiles are labelled as quantiles of the counts.
  const NEG = new Set(["acs", "sta", "used", "net"]);
  const qLabel = (k, q) => `${NEG.has(k) ? +(100 - q).toFixed(1) : q} %`;
  const SES_COLS_BASE = [
    ["acs", "ACs", "ACs combined", (v) => fmt(-v, Number.isInteger(v) ? 0 : 1)],
    ["lat", "Combined after", "Days from the session to the combination", (v) => `${fmt(v, Number.isInteger(v) ? 0 : 1)} d`],
    ["sta", "Stations", "Stations in the IVS combined solution", (v) => fmt(-v, Number.isInteger(v) ? 0 : 1)],
    ["net", "Network", "Stations and east–west extent of the network (degrees of longitude covered); explains weak EOP, not counted in the status", (v) => `${Math.round(-v)}°`],
    ["used", "Obs used", "Share of the scheduled observations used in the official IVS analysis (session analysis report)", (v) => `${fmt(-v, 0)} %`],
    ["c04", "EOP vs C04", "IVS combined minus C04, largest parameter in robust σ of the session type", null],
    ["sig", "Formal errors", "IVS combined EOP formal errors, median over parameters relative to the type median", (v) => `×${v.toFixed(2)}`],
    ["agree", "AC agreement", "Robust spread of the AC EOP solutions about their median, relative to the type median", (v) => `×${v.toFixed(2)}`],
    ["bl", "Baselines", `Baseline repeatability of the session at ${REP_L} km [mm] (fitted curve over its baselines)`, (v) => `${v.toFixed(1)} mm`],
    ["out", "Station outliers", "Stations with an Up residual beyond 8 robust σ of their own series", null],
  ];
  // The EOP column follows the ribbon's EOP reference (C04 or finals), set by renderSessions.
  let sesRef = "C04";
  const sesCols = () => SES_COLS_BASE.map((c) => (c[0] === "c04" ? ["c04", `EOP vs ${sesRef === "C04" ? "C04" : "finals"}`,
    `IVS combined minus ${sesRef === "C04" ? "C04" : "USNO finals2000A"}, largest parameter in robust σ of the session type`, null] : c));

  function renderSessions(data, ops, trf, f, h, end, days, calFrom, until = Infinity) {
    const from = Number.isFinite(calFrom) ? calFrom : Math.floor(end) + 1 - days, priorFrom = from - PRIOR_DAYS;
    sesRef = refOf(f);
    const refName = sesRef === "C04" ? "C04" : "finals";
    const all = sessionMetrics(data, ops, trf, f, from, priorFrom, h, until);
    const c04End = new Map();  // per session type (VO C04 residuals come from ccivs and end earlier)
    for (const x of data.series) if (x.ac === data.combined_ac && x.ref === sesRef) for (const i of x.i) {
      const t = data.sessions.type[i];
      c04End.set(t, Math.max(c04End.get(t) ?? -Infinity, data.sessions.mjd[i]));
    }
    const prior = all.filter((r) => r.mjd < from), recent = all.filter((r) => r.mjd >= from).sort((p, q) => q.mjd - p.mjd);
    const ref = new Map();  // type|metric -> {q, max, med, n}
    for (const t of new Set(all.map((r) => r.type))) {
      for (const [k] of sesCols()) {
        const v = prior.filter((r) => r.type === t).map((r) => r.m[k]).filter(Number.isFinite);
        ref.set(t + "|" + k, { q: quant(v, 0.975), q90: quant(v, 0.9), max: Math.max(...v), med: median(v), n: v.length });
      }
    }
    const counts = new Map();
    const rowsAll = recent.map((r) => {
      const cells = sesCols().map(([k, , , show]) => {
        const v = r.m[k], g = ref.get(r.type + "|" + k);
        const text = r.t && r.t[k] !== undefined ? r.t[k] : Number.isFinite(v) && show ? show(v) : "–";
        if (!Number.isFinite(v)) {
          const t = k === "acs" && r.x.acs ? "pending" : k === "c04" && r.mjd > (c04End.get(r.type) ?? -Infinity) ? `no ${refName} yet` : "–";
          return { status: "none", text: t, why: [r.x[k] || (t === `no ${refName} yet` ? `${refName} does not cover this session yet` : k === "used" ? "no IVS analysis report (yet)" : "no data")] };
        }
        if (!g || g.n < MIN_TYPE) return { status: "none", text, why: [r.x[k], `only ${g ? g.n : 0} earlier ${r.type} sessions to compare with`] };
        // Network: weak (check) when smaller than 90 % of the earlier sessions of the type; it
        // explains other flags and does not count in the status.
        if (k === "net") {
          const weak = v > g.q90 && v > g.med;
          return { status: weak ? "warn" : "good", text, weak, info: true,
            why: [r.x[k], `${r.type} sessions before: median extent ${Math.round(-g.med)}°, ${Math.round(-g.q90)}° or less in 10 % (N ${g.n})`] };
        }
        // Ties at the extremes (e.g. zero outliers) never count as unusual.
        let status = v > g.max && v > g.med ? "bad" : v > g.q && v > g.med ? "warn" : "good";
        // A named outlier station is always worth a look.
        if (k === "out" && v > 0) status = worst([status, v >= 2 ? "bad" : "warn"]);
        const sh = (x) => (show ? show(x) : x.toFixed(1));
        return { status, text, why: [r.x[k], `${r.type} sessions before: median ${sh(g.med)}, ${qLabel(k, 97.5)} ${sh(g.q)}, worst ${sh(g.max)} (N ${g.n})`] };
      });
      const net = cells.find((c) => c.info);
      if (net && net.weak) for (const c of cells) if (!c.info && (c.status === "warn" || c.status === "bad")) c.why.push(`weak network: ${r.x.net}`);
      const overall = worst(cells.filter((c) => !c.info).map((c) => c.status));
      if (!counts.has(r.type)) counts.set(r.type, {});
      const ct = counts.get(r.type); ct[overall] = (ct[overall] || 0) + 1;
      const tr = document.createElement("tr");
      const td0 = document.createElement("td"); td0.textContent = r.code.toUpperCase();
      const td1 = document.createElement("td"); td1.textContent = r.type;
      const td2 = document.createElement("td"); td2.textContent = h.mjdToDate(r.mjd).toISOString().slice(0, 10);
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 1)) });
      tr.append(td0, td1, td2, ov);
      for (const c of cells) { const td = document.createElement("td"); cell(td, c); tr.append(td); }
      // "has results": a combination or an EOP / baseline result exists (the network extent and the obs-used share are known earlier)
      return { tr, overall, has: ["acs", "lat", "sta", "c04", "sig", "agree", "bl", "out"].some((k) => Number.isFinite(r.m[k])) };
    });
    // A long period would list hundreds of sessions, most of them fine or without results: show the latest ones and
    // every session flagged problem / check (newest first, at most SES_MAX rows); the cards below count all of them.
    // Sessions without any result yet (the newest ones) are not listed: the latest SES_LATEST sessions that have results
    // and every flagged one.
    const SES_LATEST = 25, SES_MAX = 80;
    let nWith = 0;
    const keep = rowsAll.filter((x) => {
      if (x.overall === "bad" || x.overall === "warn") return true;
      return x.has && nWith++ < SES_LATEST;
    });
    const shownRows = keep.length > SES_MAX ? keep.slice(0, SES_MAX) : keep;
    table("dash-ses", [["Session"], ["Type"], ["Date"], ["Status"], ...sesCols().map(([, a, b]) => [a, b])], shownRows.map((x) => x.tr));
    const sn = $("dash-ses-shown");
    if (sn) sn.textContent = shownRows.length < rowsAll.length
      ? `${shownRows.length} of ${rowsAll.length} sessions of the period are listed: the latest ${SES_LATEST} with results and those flagged ` +
        `problem or check` + (keep.length > SES_MAX ? ` (the newest ${SES_MAX})` : "") +
        `; ${rowsAll.filter((x) => !x.has).length} sessions have no combination or EOP result yet. The Session types card below counts all of them.`
      : "";
    renderTypes(prior, recent, counts, h);
  }

  // Session types card: per type, the median of each session metric in the recent window
  // against the same type before (! above the earlier 75th percentile, ✕ above the 90th), and
  // the sessions flagged in the Sessions card.
  function renderTypes(prior, recent, counts, h) {
    const types = [...new Set(recent.map((r) => r.type))].sort();
    const out = {};
    const rows = types.map((t) => {
      const rec = recent.filter((r) => r.type === t), pri = prior.filter((r) => r.type === t);
      const ct = counts.get(t) || {};
      const nBad = ct.bad || 0, nWarn = ct.warn || 0;
      // Backtest 2024-26: 10 % of the sessions are a problem and 28 % at least a check in some
      // column (many columns per session); more than that rate would give is flagged.
      const nData = rec.length - (ct.none || 0);  // sessions without any result yet do not count
      const sesStatus = worst([countStatus(nBad, nData, 0.10), countStatus(nBad + nWarn, nData, 0.28) === "bad" ? "warn" : countStatus(nBad + nWarn, nData, 0.28)]);
      const cells = [{ status: sesStatus, text: `${rec.length} (${nBad} problem, ${nWarn} check)`,
        why: [`${rec.length} sessions in the recent window: ${nBad} problem, ${nWarn} check (Sessions card)`] }];
      for (const [k, , title, show] of sesCols()) {
        const v1 = rec.map((r) => r.m[k]).filter(Number.isFinite), v0 = pri.map((r) => r.m[k]).filter(Number.isFinite);
        const sh = (x) => (show ? show(x) : x.toFixed(1));
        if (k === "out") {
          const s1 = v1.filter((x) => x > 0).length, s0 = v0.length ? v0.filter((x) => x > 0).length / v0.length : NaN;
          const share = v1.length ? s1 / v1.length : NaN;
          cells.push(!v1.length ? { status: "none", text: "–", why: ["no SINEX yet"] } : {
            status: !Number.isFinite(s0) || v0.length < MIN_TYPE ? "none" : countStatus(s1, v1.length, s0),
            text: `${s1} of ${v1.length}`,
            why: [`${s1} of ${v1.length} sessions with a station outlier (${Number.isFinite(s0) ? Math.round(100 * s0) : "–"} % of the sessions before)`],
          });
          continue;
        }
        if (v1.length < MIN_RECENT || v0.length < MIN_TYPE) {
          cells.push({ status: "none", text: v1.length ? sh(median(v1)) : "–", why: [`${v1.length} recent / ${v0.length} earlier sessions with ${title.toLowerCase()}`] });
          continue;
        }
        const m1 = median(v1), q75 = quant(v0, 0.75), q90 = quant(v0, 0.9), m0 = median(v0);
        if (k === "net") {  // context, not counted in the status
          cells.push({ status: m1 > q75 && m1 > m0 ? "warn" : "good", info: true, text: sh(m1),
            why: [`median east–west extent of ${v1.length} recent ${t} sessions: ${sh(m1)} (before: median ${sh(m0)}, 25 % at or below ${sh(q75)})`] });
          continue;
        }
        // Counts (ACs, stations) are stored negated: "higher is worse" for every metric.
        cells.push({
          status: m1 > q90 && m1 > m0 ? "bad" : m1 > q75 && m1 > m0 ? "warn" : "good",
          text: k === "c04" ? m1.toFixed(1) : sh(m1),
          why: [`median of ${v1.length} recent ${t} sessions: ${k === "c04" ? m1.toFixed(1) : sh(m1)}`,
            `${t} sessions before: median ${k === "c04" ? m0.toFixed(1) : sh(m0)}, ${qLabel(k, 75)} ${k === "c04" ? q75.toFixed(1) : sh(q75)}, ${qLabel(k, 90)} ${k === "c04" ? q90.toFixed(1) : sh(q90)} (N ${v0.length})`],
        });
      }
      const overall = worst(cells.filter((c) => !c.info).map((c) => c.status));
      out[overall] = (out[overall] || 0) + 1;
      const tr = document.createElement("tr");
      const td0 = document.createElement("td"); td0.textContent = t;
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 1)) });
      tr.append(td0, ov);
      for (const c of cells) { const td = document.createElement("td"); cell(td, c); tr.append(td); }
      return tr;
    });
    table("dash-types", [["Type"], ["Status"], ["Sessions", "Recent sessions: problem ✕ and check ! in the Sessions card"],
      ...sesCols().map(([, a, b]) => [a, b + (a === "Station outliers" ? "" : " (median of the recent sessions)")])], rows);
    tiles("dash-types-tiles", out, "types");
  }

  // The windows of the three sources (EOP, combination protocols, SINEX) and of the IVS combined SINEX.
  function allWindows(data, ops, trf, f, h) {
    const eEnd = latest(data.sessions, f);
    const w = windows(f, h, eEnd, data.sessions);
    const delivered = new Set();
    if (ops) ops.cells.st.forEach((st, k) => { if (st > 0) delivered.add(ops.cells.i[k]); });
    const oEnd = ops ? latest(ops.sessions, f, (i) => delivered.has(i)) : NaN;
    const wO = ops ? windows(f, h, oEnd, data.sessions) : w;
    const wT = trf ? windows(f, h, latest(trf.sessions, f), data.sessions) : w;
    // Cards built on the IVS combined SINEX: window anchored at its latest session (AC SINEX
    // files arrive earlier than the combination).
    let wI = wT;
    if (trf) {
      const ivsS = new Set(trf.pos.filter((s) => s.ac === data.combined_ac).flatMap((s) => s.i));
      const e = latest(trf.sessions, f, (i) => ivsS.has(i));
      if (Number.isFinite(e)) wI = windows(f, h, e, data.sessions);
    }
    return { w, wO, wT, wI, eEnd };
  }

  function render(data, ops, trf, f, h) {
    filtered = !!window.IvsSF && window.IvsSF.active(f);
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);
    const { w, wO, wT, wI, eEnd } = allWindows(data, ops, trf, f, h);
    const age = (x) => (Number.isFinite(x.end) ? `${d(x.end)} (${Math.round(x.today - x.end)} d ago)` : "–");
    // Results normally lag 2-4 weeks; much older means the update or the data flow stalled.
    const stale = Number.isFinite(eEnd) && w.today - eEnd > 45;
    $("dash-window").textContent = `Recent: ${winText(w, d)} of results, compared with the two years before · ` +
      `latest results: EOP ${age(w)}, protocols ${age(wO)}` + (trf ? `, SINEX ${age(wT)}` : "") +
      (stale ? " · ! no new EOP results for over 45 days" : "") + ` · ${f.types.join(", ")}`;
    const first24 = data.sessions.mjd.reduce((m, x) => Math.min(m, x), Infinity), have = Math.max(0, Math.round(w.from - first24));
    if (have < PRIOR_DAYS) $("dash-window").textContent += ` · ! only ${have} days of earlier data (the series begins ${d(first24)}): the statuses compare with the two years before and need them`;
    $("dash-window").classList.toggle("flag", stale);
    renderCombined(data, ops, trf, w, wO, wI, f, h);
    renderAcs(data, ops, trf, w, wO, wT, f, h, wI);
    renderSessions(data, ops, trf, f, h, Math.max(...[w.end, wO.end, wT.end].filter(Number.isFinite)), w.days, w.calendar ? w.from : NaN, Number.isFinite(f.to) ? f.to : Infinity);
    if (trf) renderStations(trf, ops, wI, f, h);
    else { $("dash-sta").querySelector("tbody").replaceChildren(); $("dash-sta-idle").textContent = "Loading station data…"; }
  }

  // ---- Combined product: band plot and KPI tiles -----------------------------------------------
  // Residuals in natural units; the shading uses the robust scatter of the sessions shown (pooled over the selected
  // systems, or the one system left) in the two years before the period.
  // green below 3 σ, yellow to 5 σ, red above; backtest of the IVS combined − C04 series 2024-26 (S/X, per
  // system): |z| > 3 for 3 % and > 5 for 1 % of the x/y pole sessions. The KPI tiles judge S/X and VGOS separately.
  const BAND = [3, 5];
  const YMAX = 7;

  function bandPlot(div, panels, w, h) {
    const x0 = w.periodFrom;  // the plots show the selected period (the earlier scatter only scales them)
    const box = typeof div === "string" ? document.getElementById(div) : div;
    box.querySelectorAll(".plot-empty").forEach((e) => e.remove());
    if (!Number.isFinite(w.now) || !Number.isFinite(x0) || panels.every((p) => !p.pts.some((q) => q.type !== "~" && q.mjd >= x0 && q.mjd <= w.now))) {  // no session in the selection
      Plotly.purge(div);
      box.insertAdjacentHTML("beforeend", '<p class="note plot-empty">No sessions in the selection.</p>');
      return;
    }
    const n = panels.length, traces = [], shapes = [], annotations = [], legend = new Set(), ranges = [];
    const good = h.css("--good"), warn = h.css("--warn"), bad = h.css("--bad");
    const rgba = (hex, a) => { const m = hex.match(/^#?(..)(..)(..)$/); return m ? `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})` : hex; };
    panels.forEach((p, k) => {
      const ax = k === 0 ? "" : String(k + 1);
      // One level and robust scatter per panel, from the data that are shown: the sessions of the selected types
      // (only VGOS when only VGOS is selected, all of them pooled when several systems are shown), taken from the
      // two years before the period; without earlier data from the period itself. Natural units: the y axis spans
      // median ± YMAX σ, the shading is green within BAND[0] σ, yellow to BAND[1] σ, red beyond.
      const scaleOf = (vals) => { const med = median(vals), rsd = 1.4826 * median(vals.map((x) => Math.abs(x - med))); return { med, rsd, n: vals.length }; };
      let basis = "earlier", ref = scaleOf(p.pts.filter((q) => q.mjd >= w.priorFrom && q.mjd < w.from).map((q) => q.v));
      if (!(ref.n >= MIN_PRIOR && ref.rsd > 0)) {
        basis = "this period";
        ref = scaleOf(p.pts.filter((q) => q.mjd >= x0 && q.mjd <= w.now).map((q) => q.v));
      }
      const usable = ref.n >= MIN_PRIOR && ref.rsd > 0;
      // Axis: the green and yellow bands plus a little red, widened to the bulk of the data (2-98 %), so that single
      // outliers neither flatten the rest nor leave the picture: they sit on the edge as triangles.
      let lo = -1, hi = 1;
      if (usable) {
        lo = ref.med - 5.5 * ref.rsd; hi = ref.med + 5.5 * ref.rsd;
        const vals = p.pts.filter((q) => q.mjd >= x0 && q.mjd <= w.now).map((q) => q.v);
        if (vals.length >= 5) { lo = Math.min(lo, window.IvsStats.quantile(vals, 0.02)); hi = Math.max(hi, window.IvsStats.quantile(vals, 0.98)); }
        // a few extreme sessions must not set the scale: the axis never goes beyond 12 σ (they sit on the edge as triangles)
        lo = Math.max(lo, ref.med - 12 * ref.rsd); hi = Math.min(hi, ref.med + 12 * ref.rsd);
        const margin = 0.06 * (hi - lo); lo -= margin; hi += margin;
      }
      ranges[k] = [lo, hi];
      const pad = 0.03 * (hi - lo), clampY = (v) => Math.max(lo + pad, Math.min(hi - pad, v));
      const shown = usable ? p.pts.filter((q) => q.mjd >= x0 && q.mjd <= w.now).map((q) => ({ ...q, z: (q.v - ref.med) / ref.rsd, sc: { ...ref, basis } })) : [];
      traces.push(...h.bySystem(shown, (q) => q.type, (pts, sys) => ({
        type: "scatter", mode: "markers", xaxis: "x", yaxis: "y" + ax,
        x: pts.map((q) => h.mjdToDate(q.mjd)), y: pts.map((q) => clampY(q.v)),
        marker: { color: sys.color, size: 7, line: { color: h.css("--surface"), width: 1 },
          symbol: pts.map((q) => (q.v > hi ? "triangle-up" : q.v < lo ? "triangle-down" : "circle")) },
        customdata: pts.map((q) => [q.code.toUpperCase(), q.type, q.v, q.z, q.sc.med, q.sc.rsd, q.sc.basis]),
        hovertemplate: `<b>%{customdata[1]} %{customdata[0]}</b> %{x|%Y-%m-%d}<br>${p.label}: %{customdata[2]:+.1f} ${p.unit}` +
          ` (%{customdata[3]:+.1f} σ)<br>%{customdata[6]}: median %{customdata[4]:+.1f}, σ %{customdata[5]:.1f} ${p.unit}<extra></extra>`,
      }), legend, p.groups));
      // background bands
      const yref = "y" + ax;
      if (usable) {
        const m = ref.med, r = ref.rsd;
        for (const [y0, y1, c, a] of [[m - BAND[0] * r, m + BAND[0] * r, good, 0.10], [m + BAND[0] * r, m + BAND[1] * r, warn, 0.16],
          [m - BAND[1] * r, m - BAND[0] * r, warn, 0.16], [m + BAND[1] * r, hi, bad, 0.14], [lo, m - BAND[1] * r, bad, 0.14]]) {
          shapes.push({ type: "rect", xref: "paper", x0: 0, x1: 1, yref, y0, y1, fillcolor: rgba(c, a), line: { width: 0 }, layer: "below" });
        }
      }
      const selfScaled = basis === "this period" && usable;
      const nRed = shown.filter((q) => Math.abs(q.z) > BAND[1] && q.mjd >= w.from).length;
      const nY = shown.filter((q) => Math.abs(q.z) > BAND[0] && Math.abs(q.z) <= BAND[1] && q.mjd >= w.from).length;
      annotations.push({
        text: `<b>${p.label}</b>` + (p.note ? `  ${p.note}` : "") + `  ·  recent: ${nRed} red, ${nY} yellow` +
          (selfScaled ? "  ·  no earlier data, scaled by this period" : ""),
        xref: "paper", yref: yref + " domain", x: 0, y: 1, xanchor: "left", yanchor: "bottom", showarrow: false,
        font: { size: 12, color: h.css("--ink") },
      });
    });
    if (!traces.length) {  // nothing to draw: too few sessions in the selection to scale the plot
      Plotly.purge(div);
      box.insertAdjacentHTML("beforeend", '<p class="note plot-empty">Too few sessions in the selection to draw this plot.</p>');
      return;
    }
    const layout = h.baseLayout({
      height: 70 + 120 * n, showlegend: true, legend: h.legendTop, shapes, annotations,
      grid: { rows: n, columns: 1, pattern: "coupled", ygap: 0.35 },
      margin: { l: 44, r: 16, t: 40, b: 30 },
      xaxis: { type: "date", range: [h.mjdToDate(x0), h.mjdToDate(w.now)], gridcolor: h.css("--grid") },
    });
    panels.forEach((_, k) => {
      layout["yaxis" + (k === 0 ? "" : k + 1)] = { range: ranges[k], gridcolor: h.css("--grid"),
        zerolinecolor: h.css("--axis"), title: k === Math.floor(n / 2) ? { text: panels[k].unit } : undefined };
    });
    Plotly.react(div, traces, layout, h.config);
  }

  // KPI tiles: label, value, comparison line; background by status.
  function kpis(id, items) {
    $(id).replaceChildren(...items.map((a) => {
      const d = document.createElement("div");
      d.className = "kpi st-" + a.status;
      d.title = [LABEL[a.status].toUpperCase(), ...(a.why || [])].join("\n");
      d.innerHTML = `<span class="kpi-l">${a.noIcon ? "" : `<span class="st-icon">${ICON[a.status]}</span> `}${a.label}</span>` +
        `<span class="kpi-v">${a.value}</span><span class="kpi-s">${a.sub || ""}</span>` +
        (a.sub2 ? `<span class="kpi-s kpi-why">${a.sub2}</span>` : "");
      if (a.link) { d.classList.add("link"); d.tabIndex = 0; d.addEventListener("click", () => { location.hash = a.link; }); }
      return d;
    }));
  }
  // The dashboards compare with C04 or USNO finals2000A (the ribbon's EOP reference; IVS / median: C04).
  const refOf = (f) => (f.ref === "FINALS" ? "FINALS" : "C04");

  // ---- 24h: IVS combined solution
  function renderCombined(data, ops, trf, w, wO, wT, f, h) {
    const ref = refOf(f), ivs = data.combined_ac, S = data.sessions, types = new Set(f.types);
    const refName = ref === "C04" ? "IERS 20u24 C04" : "USNO finals2000A";
    const panels = [], items = [];
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);
    for (const p of EOP_COLS.filter((k) => data.params[k])) {
      const sr = data.series.find((x) => x.ac === ivs && x.ref === ref && x.param === p);
      const pts = [];
      if (sr) for (let k = 0; k < sr.i.length; k++) {
        const i = sr.i[k];
        if (sr.v[k] === null || !types.has(S.type[i]) || S.mjd[i] < w.lo || S.mjd[i] >= w.now) continue;
        pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: sr.v[k], e: sr.e[k], f: sr.f[k] });
      }
      const unit = data.params[p].unit;
      const a = assessBySystem(pts, w, unit, 1, h, coverage(data, ref, p, h));
      const rec = (sys) => pts.filter((q) => q.mjd >= w.from && sys.has(q.type));
      const wr = h.obsSystems().map((sys) => { const st = summarize(rec(sys).map((q) => q.v), rec(sys).map((q) => q.e)); return st && st.n >= MIN_RECENT ? `${sys.key === "vgos" ? "VGOS" : "S/X"} ${fmt(st.wrms, 0)}` : null; }).filter(Boolean);
      items.push({ label: `${data.params[p].label} vs ${ref === "C04" ? "C04" : "finals"}`, status: a.status, value: wr[0] ? wr[0].split(" ")[1] + " " + unit : "–",
        sub: `WRMS ${wr.join(" · ")} ${unit}`, sub2: a.reason || a.text, why: a.why, link: `#eop?param=${p}&ref=${ref}` });
      panels.push({ label: data.params[p].label, unit, pts });
    }
    // formal errors of the combination: recent vs earlier median, per parameter and observing system
    {
      const ratios = [];
      for (const p of EOP_COLS.filter((k) => data.params[k])) {
        const sr = data.series.find((x) => x.ac === ivs && x.ref === "C04" && x.param === p);
        if (!sr) continue;
        for (const sys of h.obsSystems()) {
          const v1 = [], v0 = [];
          for (let k = 0; k < sr.i.length; k++) {
            const i = sr.i[k];
            if (!(sr.f[k] > 0) || !types.has(S.type[i]) || !sys.has(S.type[i]) || S.mjd[i] < w.priorFrom || S.mjd[i] >= w.now) continue;
            (S.mjd[i] >= w.from ? v1 : v0).push(sr.f[k]);
          }
          if (v1.length >= MIN_RECENT && v0.length >= MIN_PRIOR) ratios.push(median(v1) / median(v0));
        }
      }
      const q = median(ratios);
      items.push({ label: "Formal errors", status: Number.isFinite(q) ? (q >= 2 ? "bad" : q >= 1.5 ? "warn" : "good") : "none",
        value: Number.isFinite(q) ? `×${q.toFixed(2)}` : "–", sub: "recent formal errors / the two years before", sub2: "median over parameters; ! from ×1.5, ✕ from ×2",
        why: [`median over parameters and systems of the recent / earlier median formal error: ×${fmt(q, 2)}`] });
    }
    // combination: how fast, how many ACs
    if (ops) {
      const OS = ops.sessions, C = ops.cells, comb = new Map();
      for (let k = 0; k < C.i.length; k++) if (C.st[k] === 1) comb.set(C.i[k], (comb.get(C.i[k]) || 0) + 1);
      const sel = (a, b) => { const out = []; for (let i = 0; i < OS.code.length; i++) if (OS.protocol[i] && types.has(OS.type[i]) && OS.mjd[i] >= a && OS.mjd[i] < b) out.push(i); return out; };
      const r = sel(wO.from, wO.now), p = sel(wO.priorFrom, wO.from);
      const lat = (l) => median(l.map((i) => OS.combined_after[i] ?? NaN)), nac = (l) => median(l.map((i) => comb.get(i) || 0));
      const l1 = lat(r), l0 = lat(p), n1 = nac(r), n0 = nac(p);
      items.push({ label: "Combination", status: !Number.isFinite(l1) || !Number.isFinite(l0) ? "none" : l1 > 2 * l0 && l1 > l0 + 7 ? "bad" : l1 > 1.5 * l0 && l1 > l0 + 3 ? "warn" : "good",
        value: Number.isFinite(l1) ? `${fmt(l1, 0)} d` : "–", sub: `after the session (before ${fmt(l0, 0)} d) · ${r.length} sessions`,
        why: [`median ${fmt(l1, 0)} days from the session to the combination over ${r.length} recent sessions (${fmt(l0, 0)} d before)`], link: "#ops?" });
      items.push({ label: "ACs combined", status: !Number.isFinite(n1) || !Number.isFinite(n0) ? "none" : n1 <= n0 - 3 ? "bad" : n1 <= n0 - 2 ? "warn" : "good",
        value: Number.isFinite(n1) ? fmt(n1, 0) : "–", sub: `median per session (before ${fmt(n0, 0)})`,
        why: [`median ${fmt(n1, 0)} AC solutions per combination (${fmt(n0, 0)} before)`], link: "#ops?" });
    }
    // station and baseline repeatability of the combined solution
    if (trf) {
      const ty = new Set(f.types);
      const sta = trf.pos.filter((s) => s.ac === ivs).map((s) => ({ name: trf.stations[s.st] || s.st, a: assessBySystem(trfPts(trf, s, "u", "su", wT, ty), wT, "mm", 1, h) }));
      const c = trfCell(sta, "stations (Up)", "#sta?comp=u");
      items.push({ label: "Stations (Up)", status: c.status, value: c.text, sub: "median over the stations",
        sub2: Number.isFinite(c.ratio) ? `recent Up scatter ${c.ratio.toFixed(2)}× its usual` : "", why: c.why, link: c.link });
      const b = blRep(trf, trf.bl.filter((s) => s.ac === ivs), wT, ty, h, REP_T.ac, "#bl?");
      items.push({ label: `Baselines at ${REP_L} km`, status: b.status, value: b.text.split(" ×")[0],
        sub: Number.isFinite(b.ratio) ? `×${b.ratio.toFixed(2)} the two years before` : "repeatability, fitted curve", why: b.why, link: b.link });
    }
    // ACo (check combination of the AC series, combine.py) against the IVS combination: does the scatter of
    // ACo − IVS change, per parameter (EOP) and for the scale of the SINEX solutions
    if (data.check_ac && f.acs.includes(data.check_ac)) {
      const cells = [];
      for (const p of EOP_COLS.filter((k) => data.params[k])) {
        const sr = data.series.find((x) => x.ac === data.check_ac && x.ref === "IVS" && x.param === p);
        if (!sr) continue;
        const pts = [];
        for (let k = 0; k < sr.i.length; k++) {
          const i = sr.i[k];
          if (sr.v[k] === null || !types.has(S.type[i]) || S.mjd[i] < w.priorFrom || S.mjd[i] >= w.now) continue;
          pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: sr.v[k], e: sr.e[k] });
        }
        const a = assessBySystem(pts, w, data.params[p].unit, 1, h, coverage(data, "IVS", p, h));
        a.why.unshift(`${data.params[p].label}, ACo − IVS combined`);
        cells.push({ p, a, rec: pts.filter((q) => q.mjd >= w.from).map((q) => q.v) });
      }
      const judged = cells.filter((c) => c.a.status !== "none");
      if (judged.length) {
        const top = judged.reduce((x, y) => (RANK[y.a.status] > RANK[x.a.status] || (y.a.status === x.a.status && (y.a.ratio || 0) > (x.a.ratio || 0)) ? y : x));
        const rsd = (l) => { const m = median(l); return 1.4826 * median(l.map((x) => Math.abs(x - m))); };
        const x = cells.find((c) => c.p === "xpol" && c.rec.length >= MIN_RECENT);
        items.push({ label: "IVS vs ACo (EOP)", status: top.a.status,
          value: x ? `${fmt(rsd(x.rec), 0)} ${data.params.xpol.unit}` : "–",
          sub: `ACo − IVS, x pole robust scatter · worst: ${data.params[top.p].label} ${top.a.text}`,
          sub2: top.a.reason || top.a.text, why: judged.flatMap((c) => c.a.why.slice(0, 3)), link: `#eop?param=xpol&ref=IVS` });
      }
      // scale of the SINEX solutions: ACo − IVS (ppb)
      if (trf && trf.frame) {
        const fa = trf.frame.find((x) => x.ac === data.check_ac), fi = trf.frame.find((x) => x.ac === ivs);
        if (fa && fi) {
          const iv = new Map(fi.i.map((i, j) => [i, fi.sc[j]])), T = trf.sessions, pts = [];
          fa.i.forEach((i, j) => {
            const m = T.mjd[i];
            if (fa.sc[j] === null || !Number.isFinite(iv.get(i)) || iv.get(i) === null || !types.has(T.type[i]) || m < wT.priorFrom || m >= wT.now) return;
            pts.push({ mjd: m, code: T.code[i], type: T.type[i], v: fa.sc[j] - iv.get(i), e: 1 });
          });
          const a = assessBySystem(pts, wT, "ppb", 1, h);
          const rec = pts.filter((q) => q.mjd >= wT.from).map((q) => q.v);
          const m = median(rec), sd = 1.4826 * median(rec.map((x) => Math.abs(x - m)));
          items.push({ label: "IVS vs ACo (scale)", status: a.status, value: rec.length >= MIN_RECENT ? `${fmt(m, 1)} ppb` : "–",
            sub: `median ACo − IVS scale, ${rec.length} recent sessions${Number.isFinite(sd) ? `, scatter ${fmt(sd, 1)} ppb` : ""}`, sub2: a.reason || a.text,
            why: [`scale of the ACo combination minus the IVS combined SINEX, per session (${rec.length} recent)`, ...a.why], link: "#scale?" });
        }
      }
    }
    kpis("ivs-tiles", items);
    $("ivs-plot-note").textContent = `IVS combined minus ${refName} in µas / µs, each point one session. Shading from the robust scatter σ ` +
      `(1.4826·MAD) of the sessions shown (the selected session types, pooled; only VGOS when only VGOS is selected) in the two years before the ` +
      `period, around their median: green within ${BAND[0]} σ, yellow to ${BAND[1]} σ, red beyond (▲▼ off scale). The tiles above judge ` +
      `S/X and VGOS separately, so their colour can differ from this shading. Hover a point for the values.` +
      (ref === "C04" ? " C04 takes its celestial pole offsets largely from the IVS combination, so dX/dY vs C04 scatter by only a few µas and are not an independent check." : "") +
      endNote(Math.max(-Infinity, ...panels.flatMap((p) => p.pts.map((q) => q.mjd))), w, d, refName);
    bandPlot("c-ivs-bands", panels, w, h);
  }


  // ---- Intensives dashboard ------------------------------------------------------------------
  const intSystems = () => [
    { key: "legacy", name: "Legacy S/X", has: (t) => !/^VGOS/.test(t) },
    { key: "vgos", name: "VGOS", has: (t) => /^VGOS/.test(t) },
  ];
  const INT_REFS = [["C04", "UT1 vs C04", "IERS 20u24 C04"], ["FINALS", "UT1 vs finals2000A", "USNO finals2000A"], ["MED", "UT1 vs other ACs", "median of the other ACs"]];

  // Formal errors of the Intensive UT1 (median over the ACs per session): the latest FE_K sessions
  // of a station or programme against the usual level of their programmes (the two years before the
  // recent window); ! / ✕ from these ratios. Backtest 2024-26 on normal data (windows ending before
  // 26 Nov 2026): 3.2 % check / 1.2 % problem per station, 4.6 % / 0.7 % per programme.
  const FE = [2.0, 3.0], FE_K = 5, FE_MIN = 3;

  // Robust spread of the AC values of one session (two ACs: |a − b| / √2).
  const acSpread = (v) => {
    if (v.length < 2) return NaN;
    if (v.length === 2) return Math.abs(v[0] - v[1]) / Math.SQRT2;
    const m = median(v);
    return 1.4826 * median(v.map((x) => Math.abs(x - m)));
  };

  function renderInt(eopi, f, h0, data24, ops) {
    filtered = !!window.IvsSF && window.IvsSF.active(f);
    // full station names (IVS 8-character names) from the 24h master schedule; the codes are two letters
    const nm = (c) => (ops && ops.station_names && ops.station_names[c.toLowerCase()]) || c;
    const h = { ...h0, obsSystems: intSystems };
    const S = eopi.sessions, M = eopi.master, types = new Set(f.types);
    const live = (i) => M.status[i] !== "cancelled" && M.status[i] !== "failed";  // 'released' counts as held
    const d = (m) => h.mjdToDate(m).toISOString().slice(0, 10);
    const end = latest(S, f);
    const w = windows(f, h, end, S);
    const tset = new Set(f.types), any = eopi.sessions.type.some((t) => tset.has(t));
    const acs = eopi.acs.filter((a) => any && f.acs.includes(a.key) && a.key !== eopi.check_ac);  // ACo is a check, not an AC
    $("idash-window").textContent = `Recent: ${winText(w, d)} of results (latest ${Number.isFinite(end) ? d(end) : "–"}), ` +
      `compared with the two years before · ${f.types.join(", ") || "no session type selected"}`;
    const firstI = S.mjd.reduce((m, x) => Math.min(m, x), Infinity), haveI = Math.max(0, Math.round(w.from - firstI));
    if (haveI < PRIOR_DAYS) $("idash-window").textContent += ` · ! only ${haveI} days of earlier data (the series begins ${d(firstI)}): the statuses compare with the two years before and need them`;

    // Per session: which ACs delivered, AC values vs C04 (for spread and median).
    const byAc = new Map(acs.map((a) => [a.key, new Set()]));
    // session index -> [AC − C04], [AC − finals2000A], and for the newest sessions, which no reference
    // covers yet, [AC − median of the ACs] (same spread: it does not depend on the reference)
    const vals = new Map(), valsF = new Map(), valsR = new Map();
    const fAc = new Map();  // session index -> Map(AC -> its UT1 formal error)
    for (const s of eopi.series) {
      if (!byAc.has(s.ac)) continue;
      for (let k = 0; k < s.i.length; k++) {
        byAc.get(s.ac).add(s.i[k]);
        const into = s.ref === "C04" ? vals : s.ref === "FINALS" ? valsF : s.ref === "REL" ? valsR : null;
        if (into && s.v[k] !== null) { if (!into.has(s.i[k])) into.set(s.i[k], []); into.get(s.i[k]).push(s.v[k]); }
        if (s.f && s.f[k] !== null && s.f[k] > 0) {
          if (!fAc.has(s.i[k])) fAc.set(s.i[k], new Map());
          if (!fAc.get(s.i[k]).has(s.ac)) fAc.get(s.i[k]).set(s.ac, s.f[k]);
        }
      }
    }
    const spreadOf = (si) => {
      for (const m of [vals, valsF, valsR]) { const c = m.get(si) || []; if (c.length >= 2) return acSpread(c); }
      return NaN;
    };
    const nDel = new Map();
    for (const set of byAc.values()) for (const i of set) nDel.set(i, (nDel.get(i) || 0) + 1);
    // Sessions newer than the rapid references (C04, finals): only compared among the ACs.
    let refEnd = -Infinity;
    for (const si of new Set([...vals.keys(), ...valsF.keys()])) refEnd = Math.max(refEnd, S.mjd[si]);
    const newer = [...valsR.keys()].filter((si) => S.mjd[si] > refEnd && types.has(S.type[si])).length;
    if (newer) $("idash-window").textContent += ` · ${newer} sessions after ${d(refEnd)} (end of the rapid C04 / finals series) are compared among the ACs only`;

    // ---- Combined product: median of the AC solutions per session (no IVS Intensive combination)
    {
      const ref = refOf(f), src = ref === "C04" ? vals : valsF;
      const refName = ref === "C04" ? "IERS 20u24 C04" : "USNO finals2000A";
      const pts = [];
      for (let i = 0; i < S.code.length; i++) {
        if (!types.has(S.type[i]) || S.mjd[i] < w.lo || S.mjd[i] >= w.now) continue;
        const v = src.get(i) || [];
        if (v.length >= 2) pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: median(v), e: 1 });
      }
      // The official IVS UT1 product: the combination of the 24h sessions (there is no IVS
      // combination of Intensives at ccivs or the data centers).
      const pts24 = [];
      if (data24) {
        const s24 = data24.series.find((x) => x.ac === data24.combined_ac && x.ref === ref && x.param === "ut1"), S2 = data24.sessions;
        if (s24) for (let k = 0; k < s24.i.length; k++) {
          const i = s24.i[k];
          if (s24.v[k] === null || S2.mjd[i] < Math.min(w.priorFrom, f.from)) continue;  // the reference tile uses the period
          pts24.push({ mjd: S2.mjd[i], code: S2.code[i], type: S2.type[i], v: s24.v[k], e: s24.e[k] });
        }
      }
      const a = assessBySystem(pts, w, "µs", 1, h, coverage(eopi, ref, "ut1", h));
      const rec = pts.filter((q) => q.mjd >= w.from);
      const rsd = (l) => { const m = median(l.map((q) => q.v)); return 1.4826 * median(l.map((q) => Math.abs(q.v - m))); };
            const w24 = { ...w, active: new Set(["legacy", "vgos"]) };
      const a24 = assessBySystem(pts24.filter((q) => q.mjd >= w.priorFrom), w24, "µs", 1, h0, w24.active);
      const rec24 = pts24.filter((q) => q.mjd >= w.from);
      const items = [
        { label: `Median UT1 vs ${ref === "C04" ? "C04" : "finals"}`, status: a.status,
          value: rec.length >= MIN_RECENT ? `${fmt(rsd(rec), 1)} µs` : "–", sub: `median of the ACs, robust scatter · ${a.text}`, why: a.why, link: `#int?ref=${ref}` }];
      // ACo: the error-model weighted combination of the ACs (combine.py), judged like the median
      if (eopi.check_ac && f.acs.includes(eopi.check_ac)) {
        const sa = eopi.series.find((x) => x.ac === eopi.check_ac && x.ref === ref && x.param === "ut1");
        const pa = [];
        if (sa) for (let k = 0; k < sa.i.length; k++) {
          const i = sa.i[k];
          if (sa.v[k] === null || !types.has(S.type[i]) || S.mjd[i] < w.lo || S.mjd[i] >= w.now) continue;
          pa.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: sa.v[k], e: sa.e[k] });
        }
        const aa = assessBySystem(pa, w, "µs", 1, h, coverage(eopi, ref, "ut1", h));
        const ra = pa.filter((q) => q.mjd >= w.from);
        items.push({ label: `ACo UT1 vs ${ref === "C04" ? "C04" : "finals"}`, status: aa.status,
          value: ra.length >= MIN_RECENT ? `${fmt(rsd(ra), 1)} µs` : "–", sub: `error-weighted combination of the ACs, robust scatter · ${aa.text}`, why: aa.why, link: `#int?ref=${ref}` });
      }
      const sp1 = median(S.code.map((_, i) => i).filter((i) => types.has(S.type[i]) && S.mjd[i] >= w.from && S.mjd[i] < w.now).map(spreadOf).filter(Number.isFinite));
      const sp0 = median(S.code.map((_, i) => i).filter((i) => types.has(S.type[i]) && S.mjd[i] >= w.priorFrom && S.mjd[i] < w.from).map(spreadOf).filter(Number.isFinite));
      const q = sp1 / sp0;
      items.push({ label: "AC agreement", status: Number.isFinite(q) ? (q >= 2 ? "bad" : q >= 1.5 ? "warn" : "good") : "none",
        value: Number.isFinite(sp1) ? `${fmt(sp1, 1)} µs` : "–", sub: `median AC spread per session (before ${fmt(sp0, 1)})`,
        why: [`median robust spread of the AC values per session ${fmt(sp1, 1)} µs vs ${fmt(sp0, 1)} µs before: ×${fmt(q, 2)}`] });
      // coverage: correlated sessions (master) with at least two AC solutions
      const sIdx = new Map(S.code.map((c, i) => [c, i]));
      const cov = (a0, b0) => {
        let n = 0, k = 0;
        for (let i = 0; i < M.code.length; i++) {
          if (!types.has(M.type[i]) || M.mjd[i] < a0 || M.mjd[i] >= b0 || M.state[i] < 2 || !live(i)) continue;
          n++; if ((nDel.get(sIdx.get(M.code[i])) || 0) >= 2) k++;
        }
        return [k, n];
      };
      const [k1, n1] = cov(w.from, w.now), [k0, n0] = cov(w.priorFrom, w.from);
      const c1 = n1 ? k1 / n1 : NaN, c0 = n0 ? k0 / n0 : NaN;
      items.push({ label: "Coverage", status: !Number.isFinite(c1) ? "none" : c1 < c0 - 0.25 ? "bad" : c1 < c0 - 0.1 ? "warn" : "good",
        value: Number.isFinite(c1) ? `${Math.round(100 * c1)} %` : "–", sub: `${k1} of ${n1} correlated sessions with ≥ 2 AC solutions (before ${Number.isFinite(c0) ? Math.round(100 * c0) : "–"} %)`,
        why: [`${k1} of ${n1} correlated sessions of the selected session types have at least two AC solutions`], link: "#iops?" });
      // For reference only (no status): UT1 of the IVS combined solution from the 24h sessions.
      // Same selection and statistic as the IVS row of the EOP page (selected 24h types, the ribbon's period, WRMS),
      // so that the link leads to this number.
      const t24 = new Set(data24 ? data24.session_types : []);
      let p24 = pts24.filter((q) => t24.has(q.type) && q.mjd >= f.from && q.mjd < f.to && q.e > 0);
      if (f.clip && p24.length >= 5) {  // as the EOP page: 5 robust σ about the median
        const m24 = median(p24.map((q) => q.v)), r24 = 1.4826 * median(p24.map((q) => Math.abs(q.v - m24)));
        if (r24 > 0) p24 = p24.filter((q) => Math.abs(q.v - m24) <= 5 * r24);
      }
      const st24 = summarize(p24.map((q) => q.v), p24.map((q) => q.e));
      items.push({ label: "For reference: IVS combined UT1 (24h)", status: "none", noIcon: true,
        value: st24 ? `${fmt(st24.wrms, 1)} µs` : "–", sub: `WRMS vs ${ref === "C04" ? "C04" : "finals"} of all 24h types (${[...t24].join("/") || "none"}), ${p24.length} sessions of the period`,
        why: ["UT1 of the IVS combined solution of the 24h sessions over the selected period, for comparison; not judged here", ...a24.why],
        link: `#eop?param=ut1&ref=${ref}&range=${f.range}&types=${[...t24].join(",")}` + (f.range === "custom" ? `&from=${$("f-from").value}&to=${$("f-to").value}` : "") });
      kpis("int-tiles", items);
      $("int-plot-note").textContent = `Median of the AC UT1 solutions of each Intensive (at least two; there is no IVS combination of Intensives) ` +
        `minus ${refName}, in µs. Shading from the robust scatter σ (1.4826·MAD) of the sessions shown (the selected session types, pooled) in the ` +
        `two years before the period, around their median: green within ${BAND[0]} σ, yellow to ${BAND[1]} σ, red beyond. The tiles above ` +
        `judge each session type group separately, so their colour can differ from this shading. Hover a point for the values.` +
        endNote(pts.reduce((m, q) => Math.max(m, q.mjd), -Infinity), w, d, refName);
      bandPlot("c-int-bands", [{ label: "UT1−UTC (median of the ACs)", unit: "µs", pts, groups: h0.systemsFor(true) }], w, h);
    }

    // ---- ACs
    // Latency of the AC's Intensive SINEX at OPAR (only ACs that submit one): recent median vs
    // the median before; check when it doubled and grew by a day, problem at 3x and two days
    // (backtest 2024-26: the checks are the GSFC/USNO slowdown from ~20 h to ~50 h in 2024-25).
    const L = eopi.latency || { db: {}, sinex: {} }, hasLat = Object.keys(L.sinex || {}).length > 0;
    const mIdx = new Map(M.code.map((c, i) => [c, i]));
    function intLatency(ac, w) {
      const t = L.sinex[ac.key];
      if (!t) return { status: "none", text: "n/a", why: ["no per-session submission times (the AC submits no Intensive SINEX)"] };
      const v1 = [], v0 = [];
      for (const [c, tt] of Object.entries(t)) {
        const i = mIdx.get(c);
        if (i === undefined) continue;
        const e = M.mjd[i] + (M.hours[i] || 0) / 24;
        if (!types.has(M.type[i]) || e < w.priorFrom || e >= w.now) continue;
        (e >= w.from ? v1 : v0).push(24 * (tt - e));
      }
      if (!v1.length) return { status: "none", text: "–", why: ["no recent Intensive SINEX"] };
      const m1 = median(v1), m0 = median(v0);
      const why = [`Intensive SINEX at OPAR a median ${fmt(m1, 1)} h after the session (${v1.length} recent sessions), ${fmt(m0, 1)} h before (N ${v0.length})`];
      if (v0.length < MIN_PRIOR) return { status: "none", text: `${fmt(m1, 0)} h`, why, link: "#iops?" };
      return { status: m1 > Math.max(3 * m0, m0 + 48) ? "bad" : m1 > Math.max(2 * m0, m0 + 24) ? "warn" : "good",
        text: `${fmt(m1, 0)} h`, why, link: "#iops?" };
    }
    // Sessions missing from the eopi series that the AC did submit as Intensive SINEX.
    const snxHint = (ac, missed) => {
      const t = L.sinex[ac.key];
      const n = t ? missed.filter((i) => t[S.code[i]] !== undefined).length : 0;
      return n ? `${n} of the missing sessions were submitted as Intensive SINEX: the eopi series is not updated` : "";
    };
    const INT_GRACE = 7;
    const activeAcs = acs.filter((a) => [...byAc.get(a.key)].some((i) => S.mjd[i] >= w.from)).length;
    const minDue = Math.max(2, Math.ceil(0.4 * activeAcs));
    const counts = {};
    const acoAc = eopi.acs.find((a) => a.key === eopi.check_ac && f.acs.includes(a.key));
    const rows = [...acs, ...(acoAc ? [acoAc] : [])].map((ac) => {
      const chk = ac.key === eopi.check_ac;  // ACo: no deliveries, only the UT1 comparisons
      const cells = [];
      // Delivery: sessions of the AC's usual programmes that at least 40 % of the active ACs
      // (and at least two) delivered, older than a week before the latest results: ACs deliver
      // Intensives in batches, a few days late is normal.
      const mine = byAc.get(ac.key) || new Set();
      const due = [];
      for (let i = 0; i < S.code.length; i++) {
        if (S.mjd[i] < w.priorFrom || S.mjd[i] >= w.now - INT_GRACE || !types.has(S.type[i]) || (nDel.get(i) || 0) < minDue) continue;
        due.push(i);
      }
      const usual = new Set([...types].filter((t) => {
        const p = due.filter((i) => S.type[i] === t && S.mjd[i] < w.from);
        return p.length >= MIN_PRIOR && p.filter((i) => mine.has(i)).length / p.length >= 0.5;
      }));
      const rec = due.filter((i) => S.mjd[i] >= w.from && usual.has(S.type[i])).sort((p, q) => S.mjd[q] - S.mjd[p]);
      const pri = due.filter((i) => S.mjd[i] < w.from && usual.has(S.type[i]));
      if (chk) cells.push({ status: "none", na: true, span: hasLat ? 2 : 1, text: "ACo combination", why: ["a check combination of the AC solutions: nothing delivered, nothing counted"] });
      else if (!usual.size || !rec.length) cells.push({ status: "none", text: usual.size ? "–" : "n/a", why: [usual.size ? "no recent session of its session types" : "delivers less than half of the sessions of the selected session types"] });
      else {
        let behind = 0;
        for (const i of rec) { if (mine.has(i)) break; behind++; }
        const r1 = rec.filter((i) => mine.has(i)).length / rec.length, r0 = pri.length ? pri.filter((i) => mine.has(i)).length / pri.length : NaN;
        const missed = rec.filter((i) => !mine.has(i));
        const lastMine = Math.max(...[...mine].map((i) => S.mjd[i]));
        cells.push({
          status: behind >= 3 || r1 < r0 - 0.3 ? "bad" : behind >= 1 || r1 < r0 - 0.15 ? "warn" : "good",
          text: behind === rec.length && Number.isFinite(lastMine) ? `none since ${d(lastMine).slice(0, 7)}` : `${rec.length - missed.length}/${rec.length}`,
          why: [`${rec.length - missed.length} of ${rec.length} recent sessions of ${[...usual].join(", ")} that at least ${minDue} ACs delivered, older than ${INT_GRACE} days (${Math.round(100 * r0)} % before)`,
            behind ? "latest not delivered: " + rec.slice(0, Math.min(behind, 8)).map((i) => S.code[i].toUpperCase()).join(", ") + (behind > 8 ? ` … (${behind})` : "") : "latest delivered",
            missed.length ? "missing: " + missed.slice(0, 8).map((i) => S.code[i].toUpperCase()).join(", ") : "",
            snxHint(ac, missed)].filter(Boolean),
          link: "#iops?",
        });
      }
      if (hasLat && !chk) cells.push(intLatency(ac, w));
      for (const [ref, , name] of INT_REFS) {
        const s = eopi.series.find((x) => x.ac === ac.key && x.ref === ref && x.param === "ut1");
        const pts = [];
        if (s) for (let k = 0; k < s.i.length; k++) {
          const i = s.i[k];
          if (S.mjd[i] < w.priorFrom || S.mjd[i] >= w.now || !types.has(S.type[i]) || s.v[k] === null) continue;
          pts.push({ mjd: S.mjd[i], code: S.code[i], type: S.type[i], v: s.v[k], e: s.e[k] });
        }
        const a = assessBySystem(pts, w, "µs", 1, h, coverage(eopi, ref, "ut1", h));
        a.why.unshift(`UT1−UTC, ${ac.name} − ${name}`);
        a.link = `#int?ref=${ref}`;
        cells.push(a);
      }
      const overall = worst(cells.map((c) => c.status));
      if (overall === "none") return null;
      if (!chk) counts[overall] = (counts[overall] || 0) + 1;
      const tr = document.createElement("tr");
      if (chk) tr.className = "combined";
      const name = document.createElement("td"); name.textContent = ac.name; window.IvsStats.withRole(name, ac.key);
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 2)) });
      tr.append(name, ov);
      for (const c of cells) {
        const td = document.createElement("td");
        if (c.na) { td.colSpan = c.span; td.className = "st-na"; td.textContent = c.text; td.title = c.why[0]; } else cell(td, c);
        tr.append(td);
      }
      return { tr, rank: RANK[overall], name: ac.name };
    }).filter(Boolean).sort((p, q) => window.IvsStats.acCompare(p.name, q.name));
    table("idash-acs", [["AC"], ["Status"], ["Delivery", "Recent sessions of the AC's session types that enough ACs delivered (40 % of the active ACs, at least two)"],
      ...(hasLat ? [["Latency", "Median hours from the session end to the AC's Intensive SINEX at OPAR (BKG, DGFI, GSFC, USNO)"]] : []),
      ...INT_REFS.map(([, label, name]) => [label, `AC − ${name}: recent vs earlier residuals`])], rows.map((r) => r.tr));
    tiles("idash-ac-tiles", counts, "ACs");

    // ---- Programmes (master schedule)
    const code2s = new Map(S.code.map((c, i) => [c, i]));
    // ---- Formal errors: the AC-independent signal of a degraded station or session. It needs no
    // reference (so it covers the newest sessions) and is judged on the latest FE_K sessions against
    // the programme's usual level: a bad week would vanish in a median over the whole window.
    const sigOf = (si) => { const m = fAc.get(si); return m && m.size >= 2 ? median([...m.values()]) : NaN; };
    const sigM = (i) => { const si = code2s.get(M.code[i]); return si === undefined ? NaN : sigOf(si); };
    const progSig = new Map();
    for (const t of new Set(M.type)) {
      const v = [];
      for (let i = 0; i < M.code.length; i++) if (M.type[i] === t && M.mjd[i] >= w.priorFrom && M.mjd[i] < w.from) { const x = sigM(i); if (Number.isFinite(x)) v.push(x); }
      if (v.length >= MIN_PRIOR) progSig.set(t, median(v));
    }
    const feCell = (list, label) => {
      const rows = list.filter((i) => live(i) && progSig.has(M.type[i]) && Number.isFinite(sigM(i))).sort((a, b) => M.mjd[a] - M.mjd[b]).slice(-FE_K);
      if (rows.length < FE_MIN) return { status: "none", text: "–", why: [`fewer than ${FE_MIN} recent sessions with AC solutions to compare with the session type's usual level`] };
      const q = rows.map((i) => sigM(i) / progSig.get(M.type[i])), qm = median(q);
      return { status: qm >= FE[1] ? "bad" : qm >= FE[0] ? "warn" : "good", text: `×${qm.toFixed(2)}`,
        why: [`${label}: formal error of the latest ${rows.length} sessions ×${qm.toFixed(2)} the usual level of their session types (! from ×${FE[0]}, ✕ from ×${FE[1]})`,
          ...rows.map((i, j) => `${M.code[i].toUpperCase()} ${d(M.mjd[i])}: ${sigM(i).toFixed(1)} µs (×${q[j].toFixed(2)} of ${progSig.get(M.type[i]).toFixed(1)} µs)`).reverse()] };
    };
    const pcounts = {};
    const progRows = f.types.map((t) => {
      const idx = [];
      for (let i = 0; i < M.code.length; i++) if (M.type[i] === t && M.mjd[i] >= w.priorFrom && M.mjd[i] < w.now) idx.push(i);
      const rec = idx.filter((i) => M.mjd[i] >= w.from), pri = idx.filter((i) => M.mjd[i] < w.from);
      if (!rec.length) return null;
      const share = (list, ok) => { const l = list.filter(live); return l.length ? l.filter(ok).length / l.length : NaN; };
      const corr = (i) => M.state[i] >= 2;
      const sol = (i) => (nDel.get(code2s.get(M.code[i])) || 0) > 0;
      const nacs = (list) => median(list.filter(live).map((i) => nDel.get(code2s.get(M.code[i])) || 0).filter((n) => n > 0));
      const spr = (list) => median(list.map((i) => spreadOf(code2s.get(M.code[i]))).filter(Number.isFinite));
      const shareCell = (label, ok) => {
        const s1 = share(rec, ok), s0 = share(pri, ok);
        if (!Number.isFinite(s1)) return { status: "none", text: "–", why: ["no session held"] };
        const st = !Number.isFinite(s0) || pri.length < MIN_PRIOR ? "none" : s1 < s0 - 0.25 ? "bad" : s1 < s0 - 0.1 ? "warn" : "good";
        return { status: st, text: `${Math.round(100 * s1)} %`, why: [`${label}: ${Math.round(100 * s1)} % of the recent sessions held (${Number.isFinite(s0) ? Math.round(100 * s0) + " %" : "–"} before)`] };
      };
      const held = rec.filter(live).length, cancelled = rec.length - held;
      const cells = [
        { status: "none", text: `${held}` + (cancelled ? ` (+${cancelled} cancelled)` : ""), why: [`${rec.length} scheduled, ${cancelled} cancelled or failed`] },
        shareCell("correlated", corr), shareCell("with an AC solution", sol),
      ];
      const n1 = nacs(rec), n0 = nacs(pri);
      cells.push(Number.isFinite(n1) ? { status: Number.isFinite(n0) && pri.length >= MIN_PRIOR ? (n1 <= n0 - 2 ? "bad" : n1 <= n0 - 1 ? "warn" : "good") : "none", text: fmt(n1, 0),
        why: [`median ${fmt(n1, 0)} AC solutions per session (${fmt(n0, 0)} before)`] } : { status: "none", text: "–", why: ["no AC solution yet"] });
      const s1 = spr(rec), s0 = spr(pri), q = s1 / s0;
      cells.push(Number.isFinite(q) ? { status: pri.length < MIN_PRIOR ? "none" : q >= 2 ? "bad" : q >= 1.5 ? "warn" : "good", text: `×${q.toFixed(2)}`,
        why: [`median AC spread per session ${fmt(s1, 1)} µs vs ${fmt(s0, 1)} µs before`] } : { status: "none", text: "–", why: ["fewer than two AC solutions per session"] });
      cells.push(feCell(rec, t));
      const overall = worst(cells.map((c) => c.status));
      pcounts[overall] = (pcounts[overall] || 0) + 1;
      const tr = document.createElement("tr");
      const td0 = document.createElement("td"); td0.textContent = t;
      const ov = document.createElement("td");
      cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((c) => c.status === overall && overall !== "good").flatMap((c) => c.why.slice(0, 1)) });
      tr.append(td0, ov);
      for (const c of cells) { const td = document.createElement("td"); cell(td, c); tr.append(td); }
      return tr;
    }).filter(Boolean);
    table("idash-prog", [["Session type"], ["Status"], ["Sessions", "Held in the recent window (cancelled or failed in brackets)"],
      ["Correlated"], ["With solution"], ["ACs per session"], ["AC spread", "Median robust spread of the AC UT1 values per session, relative to before"],
      ["Formal error", `Median UT1 formal error of the latest ${FE_K} sessions relative to the usual level of the session type`]], progRows);
    tiles("idash-prog-tiles", pcounts, "session types");

    // ---- Stations (master schedule + AC values of their sessions)
    {
      const st = new Map();  // station -> {rec: [...], pri: [...], rmRec, rmPri, progs}
      const get = (c) => { if (!st.has(c)) st.set(c, { rec: [], pri: [], rmRec: 0, rmPri: 0, progs: new Set(), last: -Infinity }); return st.get(c); };
      for (let i = 0; i < M.code.length; i++) {
        if (!types.has(M.type[i]) || M.mjd[i] < w.priorFrom || M.mjd[i] > w.today) continue;
        const recent = M.mjd[i] >= w.from;
        if (!live(i)) continue;  // as the Operations page: removals from held sessions only
        for (const c of M.removed[i].split(" ").filter(Boolean)) get(c)[recent ? "rmRec" : "rmPri"]++;
        for (const c of M.stations[i].split(" ").filter(Boolean)) {
          const e = get(c);
          (recent ? e.rec : e.pri).push(i);
          if (recent) e.progs.add(M.type[i]);
          e.last = Math.max(e.last, M.mjd[i]);
        }
      }
      const offOf = (i) => { const v = vals.get(code2s.get(M.code[i])) || []; return v.length >= 2 ? Math.abs(median(v)) : NaN; };
      const sprOf = (i) => { const si = code2s.get(M.code[i]); return si === undefined ? NaN : spreadOf(si); };
      const ratioCell = (e, fn, label) => {
        const v1 = e.rec.map(fn).filter(Number.isFinite), v0 = e.pri.map(fn).filter(Number.isFinite);
        if (v1.length < MIN_RECENT || v0.length < MIN_PRIOR) return { status: "none", text: v1.length ? `${median(v1).toFixed(1)} µs` : "–", why: [`${v1.length} recent / ${v0.length} earlier sessions with ${label}`] };
        const q = median(v1) / median(v0);
        return { status: q >= 2 ? "bad" : q >= 1.5 ? "warn" : "good", text: `×${q.toFixed(2)}`,
          why: [`${label}: median ${median(v1).toFixed(1)} µs over ${v1.length} recent sessions vs ${median(v0).toFixed(1)} µs before`] };
      };
      const scounts = {}, idle = [];
      const srows = [...st].map(([c, e]) => {
        if (!e.rec.length) { if (e.pri.length) idle.push([c, e.last]); return null; }
        const share = (rm, n) => (rm + n ? rm / (rm + n) : 0);
        const r1 = share(e.rmRec, e.rec.length), r0 = share(e.rmPri, e.pri.length);
        const cells = [
          { status: e.rmRec >= 2 && r1 > r0 + 0.25 ? "bad" : e.rmRec >= 2 && r1 > r0 + 0.1 ? "warn" : "good",
            text: e.rmRec ? `${e.rmRec} (${Math.round(100 * r1)} %)` : "0",
            why: [`removed from ${e.rmRec} of ${e.rmRec + e.rec.length} scheduled sessions (${Math.round(100 * r0)} % before)`] },
          ratioCell(e, offOf, "|median of the ACs − C04|"),
          ratioCell(e, sprOf, "AC spread"),
          feCell(e.rec, nm(c)),
        ];
        const overall = worst(cells.map((x) => x.status));
        scounts[overall] = (scounts[overall] || 0) + 1;
        const tr = document.createElement("tr");
        const t = (x) => { const td = document.createElement("td"); td.textContent = x; return td; };
        const ov = document.createElement("td");
        cell(ov, { status: overall, text: LABEL[overall], why: cells.filter((x) => x.status === overall && overall !== "good").flatMap((x) => x.why.slice(0, 1)) });
        const nameCell = t(nm(c)); nameCell.title = `code ${c}`;
        tr.append(nameCell, ov, t(`${Math.round(w.today - e.last)} d ago`), t(String(e.rec.length)), t([...e.progs].join(", ")));
        for (const x of cells) { const td = document.createElement("td"); cell(td, x); tr.append(td); }
        return { tr, rank: RANK[overall], n: e.rec.length, c };
      }).filter(Boolean).sort((p, q) => (q.rank - p.rank) || (q.n - p.n) || nm(p.c).localeCompare(nm(q.c)));
      table("idash-sta", [["Station"], ["Status"], ["Last session"], ["Sessions", "Held in the recent window"], ["Session types"],
        ["Removed", "Removed from scheduled sessions in the recent window"],
        ["UT1 vs C04", "Median |median of the ACs − C04| of the station's sessions, recent vs before"],
        ["AC spread", "Median spread of the AC values of the station's sessions, recent vs before"],
        ["Formal error", `Median UT1 formal error of the station's latest ${FE_K} sessions relative to the usual level of their session types`]], srows.map((r) => r.tr));
      tiles("idash-sta-tiles", scounts, "stations");
      idle.sort((p, q) => q[1] - p[1]);
      $("idash-sta-idle").textContent = idle.length ? "Not in the recent window (last session): " + idle.map(([c, m]) => `${nm(c)} (${Math.round(w.today - m)} d)`).join(", ") + "." : "";
    }

    // ---- Sessions: flagged ones in the window, plus the latest few
    const today = w.today;
    // the median-vs-reference column follows the ribbon's EOP reference (C04 or finals)
    const refKey = refOf(f), refVals = refKey === "C04" ? vals : valsF, refLbl = refKey === "C04" ? "C04" : "finals";
    const pri = new Map(), cand = [];
    for (let i = 0; i < M.code.length; i++) {
      if (!types.has(M.type[i]) || M.mjd[i] < w.priorFrom || M.mjd[i] > today) continue;
      const si = code2s.get(M.code[i]);
      const v = si !== undefined ? refVals.get(si) || [] : [];
      const m = { spread: si !== undefined ? spreadOf(si) : NaN, off: v.length >= 2 ? Math.abs(median(v)) : NaN, sig: si !== undefined ? sigOf(si) : NaN };
      if (M.mjd[i] < w.from) {
        if (!pri.has(M.type[i])) pri.set(M.type[i], { spread: [], off: [], sig: [] });
        if (Number.isFinite(m.sig)) pri.get(M.type[i]).sig.push(m.sig);
        if (Number.isFinite(m.spread)) pri.get(M.type[i]).spread.push(m.spread);
        if (Number.isFinite(m.off)) pri.get(M.type[i]).off.push(m.off);
      } else cand.push({ i, si, v, m });
    }
    const pgrade = (x, ref) => (!ref || ref.length < MIN_TYPE || !Number.isFinite(x) ? "none" : x > Math.max(...ref) ? "bad" : x > quant(ref, 0.975) ? "warn" : "good");
    const sessRows = cand.map(({ i, si, v, m }) => {
      const p = pri.get(M.type[i]);
      const age = today - M.mjd[i];
      const step = ["scheduled", "observed", "correlated", "analysed"][M.state[i]];
      const proc = M.status[i] === "failed" ? { status: "bad", text: "failed", why: ["failed (master schedule)"] }
        : M.status[i] === "cancelled" ? { status: "none", text: "cancelled", why: ["cancelled (master schedule)"] }
        : { status: M.state[i] < 2 && age > 21 ? "warn" : "good", text: step, why: [`${step}, ${Math.round(age)} days after the session` + (M.state[i] < 2 && age > 21 ? ": not correlated after three weeks" : "")] };
      const n = si !== undefined ? nDel.get(si) || 0 : 0;
      const nCell = !live(i) ? { status: "none", text: "–", why: [""] }
        : n ? { status: "good", text: String(n), why: [`${n} AC solutions`] }
        : { status: age > 30 && M.state[i] >= 2 ? "warn" : "none", text: age > 30 && M.state[i] >= 2 ? "0" : "pending", why: ["no AC solution yet"] };
      const sp = { status: pgrade(m.spread, p && p.spread), text: Number.isFinite(m.spread) ? `${m.spread.toFixed(1)} µs` : "–",
        why: [Number.isFinite(m.spread) ? `robust spread of the AC values; ${M.type[i]} before: median ${fmt(median(p ? p.spread : []), 1)}, 97.5 % ${fmt(quant(p ? p.spread : [], 0.975), 1)} µs` : "fewer than two AC solutions"] };
      const off = { status: pgrade(m.off, p && p.off), text: Number.isFinite(m.off) ? `${median(v) >= 0 ? "+" : "−"}${m.off.toFixed(1)} µs` : "–",
        why: [Number.isFinite(m.off) ? `median of the ACs minus ${refLbl}; ${M.type[i]} before: median |·| ${fmt(median(p ? p.off : []), 1)}, 97.5 % ${fmt(quant(p ? p.off : [], 0.975), 1)} µs` : "no C04 yet or fewer than two AC solutions"] };
      if (!Number.isFinite(m.off) && n >= 2) off.text = `no ${refLbl} yet`;
      const sg = { status: pgrade(m.sig, p && p.sig), text: Number.isFinite(m.sig) ? `${m.sig.toFixed(1)} µs` : "–",
        why: [Number.isFinite(m.sig) ? `median UT1 formal error of the ACs; ${M.type[i]} before: median ${fmt(median(p ? p.sig : []), 1)}, 97.5 % ${fmt(quant(p ? p.sig : [], 0.975), 1)} µs` : "fewer than two AC solutions"] };
      const cells = [proc, nCell, sp, sg, off];
      const overall = worst(cells.map((c) => c.status));
      return { i, cells, overall, has: n > 0 || Number.isFinite(m.spread) || Number.isFinite(m.off) || Number.isFinite(m.sig) };
    }).sort((p, q) => M.mjd[q.i] - M.mjd[p.i]);
    const flagged = sessRows.filter((r) => RANK[r.overall] >= RANK.warn);
    // The latest sessions that already have AC solutions (the newest ones are mostly still empty) and every flagged one.
    const SES_LATEST = 25, SES_MAX = 80;
    let nWith = 0;
    const keep = sessRows.filter((r) => RANK[r.overall] >= RANK.warn || (r.has && nWith++ < SES_LATEST));
    const show = keep.length > SES_MAX ? keep.slice(0, SES_MAX) : keep;
    table("idash-ses", [["Session"], ["Session type"], ["Date"], ["Stations"], ["Status"], ["Processing", "Furthest step in the master schedule"],
      ["ACs", "AC solutions"], ["AC spread", "Spread of the AC UT1 values"], ["Formal error", "Median UT1 formal error of the ACs"], [`Median vs ${refLbl}`, `Median of the AC values minus ${refKey === "C04" ? "C04" : "USNO finals2000A"}`]],
    show.map((r) => {
      const i = r.i, tr = document.createElement("tr");
      const t = (x) => { const td = document.createElement("td"); td.textContent = x; return td; };
      tr.append(t(M.code[i].toUpperCase()), t(M.type[i]), t(d(M.mjd[i])), t(M.stations[i].split(" ").filter(Boolean).map(nm).join(" ") + (M.removed[i] ? ` (−${M.removed[i].split(" ").filter(Boolean).map(nm).join(" ")})` : "")));
      const ov = document.createElement("td");
      cell(ov, { status: r.overall, text: LABEL[r.overall], why: r.cells.filter((c) => c.status === r.overall && r.overall !== "good").flatMap((c) => c.why.slice(0, 1)) });
      tr.append(ov);
      for (const c of r.cells) { const td = document.createElement("td"); cell(td, c); tr.append(td); }
      return tr;
    }));
    $("idash-ses-note").textContent = `${show.length} of ${sessRows.length} sessions in the window are listed: the latest ${SES_LATEST} with AC solutions and the ${flagged.length} flagged` +
      (keep.length > SES_MAX ? ` (the newest ${SES_MAX})` : "") + `; ${sessRows.filter((r) => !r.has).length} have no AC solution yet. ` +
      `AC spread, formal error and median vs ${refLbl} are compared with the same session type in the two years before: ! beyond its 97.5th percentile, ✕ beyond all; ` +
      `processing ! when not correlated three weeks after the session; ACs ! when no AC solution 30 days after a correlated session; stations in brackets were removed from the schedule.`;
  }

  // ---- inputs of the Report tab (site/report.js): the same windows and status cells as the dashboard ---------------
  function reportInputs(data, ops, trf, f, h, ac) {
    const W = allWindows(data, ops, trf, f, h);
    const { cells, detail } = acCells(data, ops, trf, W.w, W.wO, W.wT, f, h, W.wI, ac);
    const types = new Set(f.types);
    // baseline repeatability recent vs earlier per observing system (the numbers behind the Baselines cell)
    const bl = [];
    if (trf && detail.blSeries && detail.blSeries.length && detail.wS) {
      const wS = detail.wS;
      for (const sys of h.obsSystems()) {
        const p1 = repOf(trf, detail.blSeries, wS.from, wS.now, types, sys, MIN_RECENT), p0 = repOf(trf, detail.blSeries, wS.priorFrom, wS.from, types, sys, 5);
        if (Number.isFinite(p1.rep) || Number.isFinite(p0.rep)) bl.push({ sys, recent: p1.rep, nRecent: p1.n, prior: p0.rep, nPrior: p0.n, ratio: p0.rep > 0 ? p1.rep / p0.rep : NaN });
      }
    }
    const nOps = detail.opc.length, nEop = detail.eop.length;
    return { ...W, cells, ...detail, bl, REP_L, thresholds: { SPREAD, SHIFT, LAST, REP: REP_T.ac },
      delivery: detail.opc[0], combined: detail.opc[1], latency: detail.opc[2], varf: detail.opc[3],
      staCell: cells[nOps + nEop], blCell: cells[nOps + nEop + 1], overall: worst(cells.map((c) => c.status)),
      EOP_COLS, labels: { LABEL, ICON }, cellEl: cell };
  }

  window.IvsDash = { resetCache() { covCache = new WeakMap(); }, render, renderInt, reportInputs, _assess: assess };
})();
