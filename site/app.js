// IVS Analysis Monitor. Loads data/eop.json and data/ops.json; shared filters drive the Dashboard
// (dash.js), EOP and Operations (ops.js) views. The view and all filters are kept in the URL hash.
(function () {
  "use strict";
  const { summarize, median, errorScale } = window.IvsStats;
  const MJD_UNIX0 = 40587; // MJD of 1970-01-01
  const mjdToDate = (m) => new Date((m - MJD_UNIX0) * 86400e3);
  const dateToMjd = (d) => d.getTime() / 86400e3 + MJD_UNIX0;
  const $ = (id) => document.getElementById(id);

  // Views write "No data …" messages into a plot div; drawing into it later must remove them
  // (Plotly.react leaves foreign children in place).
  if (window.Plotly && !Plotly.react.cleans) {
    const react = Plotly.react;
    Plotly.react = function (div, ...rest) {
      const el = typeof div === "string" ? document.getElementById(div) : div;
      if (el) for (const n of [...el.childNodes]) if (n.nodeType === 3 || (n.nodeType === 1 && !n.classList.contains("plot-container") && !n.classList.contains("svg-container"))) n.remove();
      return react.call(this, el || div, ...rest);
    };
    Plotly.react.cleans = true;
  }

  // Keyboard: Enter or Space on a sortable header (tabindex set by IvsStats.sortable) or on a
  // clickable dashboard cell acts as a click.
  document.addEventListener("keydown", (e) => {
    const t = e.target;
    if ((e.key === "Enter" || e.key === " ") && t instanceof HTMLElement && t.tabIndex >= 0 &&
        (t.matches("th[aria-sort]") || t.matches("td.link, .kpi.link, .tile.link"))) {
      e.preventDefault();
      t.click();
    }
  });

  // Per ITRF solution (data/itrf.json): the Stations / Baselines data (trf*.json) and the long-term evolution
  // (evolution*.json), each loaded the first time it is needed. `trf` / `evo` are the ones of the selected ITRF.
  const SF = window.IvsSF;
  const trfBy = {}, evoBy = {}, trfLoadingBy = {}, evoLoadingBy = {};
  let itrfs = { default: "u2024", solutions: [{ id: "u2024", label: "ITRF2020-u2024", trf: "trf.json", evolution: "evolution.json" }] };
  let evo = null, trf = null;
  let data, ops = null, eopi = null, view = "dash", sort = { k: "name", asc: true };

  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // ---- URL state -----------------------------------------------------------
  function readHash() {
    const m = location.hash.match(/^#(dash|eop|ops|sta|scale|frame|bl|int|idash|iops|src|report|alerts|help)(?:\?(.*))?$/);
    if (m) view = m[1] === "frame" ? "scale" : m[1];  // "frame" was the old name of the Scale tab
    const st = Object.fromEntries(new URLSearchParams(m ? m[2] || "" : "").entries());
    if (st.ac && window.IvsReport) window.IvsReport.setAc(st.ac);  // Report tab: the AC is part of the link
    return st;
  }
  function writeHash(state) {
    try {  // embedded viewers may refuse history changes; the page works without them
      if (view === "report" && window.IvsReport) state = { ...state, ac: window.IvsReport.ac() };
      history.replaceState(null, "", `#${view}?` + new URLSearchParams(state).toString());
    } catch (e) { /* ignore */ }
  }
  function showView() {
    document.querySelectorAll("[data-view]:not(.rb)").forEach((el) => (el.hidden = !el.dataset.view.split(" ").includes(view)));
    // Filter ribbon: the same controls on every page of an area (24h / Intensives); those a page does not use are
    // greyed out (the two outlier switches share one place: data-show says on which pages each appears).
    const area = INT_VIEWS.has(view) ? "int" : "24h";
    document.querySelectorAll(".rb").forEach((el) => {
      const on = el.dataset.view.split(" ").includes(view);
      el.hidden = view === "report" || !el.dataset.area.split(" ").includes(area) || (el.dataset.show !== undefined && !el.dataset.show.split(" ").includes(view));
      el.classList.toggle("off", !on);
      el.querySelectorAll("select, input").forEach((c) => (c.disabled = !on));
      if (el.dataset.title0 === undefined) el.dataset.title0 = el.title || "";
      el.title = on ? el.dataset.title0 : (el.dataset.title0 ? el.dataset.title0 + " — " : "") + "not used on this page";
    });
    const legend = document.querySelector("#f-types legend");
    if (legend) legend.textContent = "Sessions";
    // the many programme chips of the Intensives flow through the filter row; the few 24h types stay together
    $("f-types").classList.toggle("flow", area === "int");
    document.querySelectorAll(".tabs a").forEach((a) => {
      const on = a.getAttribute("href") === "#" + view;
      a.classList.toggle("active", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    $("f-acs").hidden = $("f-types").hidden = view === "report";  // the Report tab has its own AC selector and fixed filters
    $("f-corr").hidden = $("f-hand").hidden = view === "report" || !SF.corr.length;  // no master schedule: nothing to choose
    $("f-sta").hidden = view === "report" || !SF.sta.length;
    document.body.classList.toggle("is-report", view === "report");
    document.body.classList.toggle("is-alerts", view === "alerts" || view === "help");
    fitSticky();
  }
  // The pinned header only stays pinned while it leaves room for the page (the Intensives ribbon with many
  // programme chips can be tall).
  function fitSticky() {
    const bar = document.querySelector(".sticky-top");
    if (bar) bar.classList.toggle("nosticky", bar.offsetHeight > innerHeight * 0.4);
  }
  window.addEventListener("resize", fitSticky);

  // ---- filter controls -------------------------------------------------------
  // References per view: the 24h EOP view compares with the IVS combination, C04 and USNO finals2000A; the
  // Intensives view (no IVS combination) with C04, USNO finals2000A and the median of the other ACs.
  const REFS = {
    eop: [["C04", "C04", "IERS 20u24 C04"], ["FINALS", "finals", "USNO finals2000A"], ["IVS", "IVS", "IVS combined solution"], ["ACo", "ACo", "ACo check combination of the AC series"]],
    int: [["C04", "C04", "IERS 20u24 C04"], ["FINALS", "finals", "USNO finals2000A"], ["MED", "AC median", "Median of the other ACs"], ["ACo", "ACo", "ACo check combination of the AC series"]],
  };
  // what the dashboards can compare with (IVS combined / AC median are not available there)
  const DASH_REFS = new Set(["C04", "FINALS"]);
  const REF_TITLE = { IVS: "IVS combined", ACo: "ACo", C04: "IERS 20u24 C04", FINALS: "USNO finals2000A", MED: "median of the other ACs" };
  let wantRef = null;
  const refMemory = { eop: null, int: null };  // the EOP reference chosen in each area, kept while a dashboard shows C04/finals
  // One period for all pages, dashboards included (default: the 90 days the dashboard thresholds were calibrated for):
  // switching between tabs never changes it, only the period selector (or a link that carries range=) does.
  const YEAR = new Date().getFullYear();
  const ranges = { all: "90" };
  let rangeKind = null;
  const kindOf = () => "all";
  function ensureRangeOption(value) {  // "Since <year>" is the current year; an older link keeps its own year
    const sel = $("f-range");
    if (/^y\d{4}$/.test(value) && ![...sel.options].some((o) => o.value === value)) {
      sel.insertBefore(Object.assign(document.createElement("option"), { value, textContent: "Since " + value.slice(1) }), sel.querySelector('[value="365"]'));
    }
    return [...sel.options].some((o) => o.value === value);
  }
  function syncRange() {
    const kind = kindOf(view);
    if (rangeKind !== kind) { if (rangeKind) ranges[rangeKind] = $("f-range").value; rangeKind = kind; }
    $("f-range").value = ranges[kind];
  }
  function setRefOptions(v, want, dash) {
    const sel = $("f-ref"), list = REFS[v] || REFS.eop;
    let cur = want || refMemory[v] || sel.value;
    if (sel.dataset.set !== v) {
      sel.replaceChildren(...list.map(([k, label, title]) => Object.assign(document.createElement("option"), { value: k, textContent: label, title })));
      sel.dataset.set = v;
    }
    // on a dashboard the options it cannot use are greyed out (and a selected one falls back to C04)
    for (const o of sel.options) o.disabled = !!dash && !DASH_REFS.has(o.value);
    if (dash && !DASH_REFS.has(cur)) cur = "C04";
    sel.value = list.some(([k]) => k === cur) ? cur : list[0][0];
    if (want || !dash) refMemory[v] = sel.value;  // a dashboard's fallback to C04 does not overwrite the choice
  }

  function chip(container, value, label, checked, cls, views) {
    const lab = document.createElement("label");
    lab.className = "chip" + (cls ? " " + cls : "");
    if (views) lab.dataset.view = views;
    const inp = document.createElement("input");
    inp.type = "checkbox"; inp.value = value; inp.checked = checked;
    inp.addEventListener("change", render);
    const txt = document.createTextNode(label);
    lab.append(inp, txt);
    if (container.id === "f-acs") {
      window.IvsStats.withRole(lab, value);  // operational ACs are underlined
      const role = window.IvsStats.roleOf(value);
      if (role) inp.setAttribute("aria-label", `${label}, ${role} IVS Analysis Center`);
    }
    if (container.id === "f-acs" && value === (data && data.combined_ac)) {
      lab.classList.add("chip-ivs");
      lab.title = "IVS combination: the official combined solution of the Analysis Centers, produced by the IVS Combination Center";
    }
    if (container.id === "f-acs" && value === (data && data.check_ac))
      lab.title = "ACo: independent check combination of the Analysis Center solutions, computed on this site (not an IVS product)";
    container.append(lab);
  }

  function buildControls(state) {
    const fp = $("f-param");
    for (const [k, p] of Object.entries(data.params)) {
      const o = document.createElement("option");
      o.value = k; o.textContent = p.label;
      fp.append(o);
    }
    if (state.param && data.params[state.param]) fp.value = state.param;
    setRefOptions(INT_VIEWS.has(view) ? "int" : "eop", state.ref);
    // "Since <year>" is the current year (the page may be older than the year); old links carried the window as "recent"
    const yo = $("f-range").querySelector('option[value^="y"]');
    yo.value = "y" + YEAR; yo.textContent = "Since " + YEAR;
    const wantRange = state.range || state.recent || "";
    if (wantRange && ensureRangeOption(wantRange)) { ranges.all = wantRange; }
    syncRange();
    if (state.from) $("f-from").value = state.from;
    if (state.to) $("f-to").value = state.to;
    $("f-clip").checked = state.clip === "1";
    $("f-robust").checked = state.robust !== "0";

    // Session-type chips: 24h types on the 24h views and the dashboard, programmes on Intensives.
    const V24 = "dash eop ops sta scale bl src report", VINT = "idash int iops";
    const allTypes = [...new Set([...data.session_types, ...(ops ? ops.session_types : [])])];
    const intTypes = eopi ? eopi.session_types : [];
    // A list names the types of the group(s) it mentions (24h types, or Intensive programmes); the other group
    // starts as without a list (all 24h types; all Intensive programmes).
    const types = state.types ? state.types.split(",") : [];
    const named24 = types.some((t) => allTypes.includes(t)), namedInt = types.some((t) => intTypes.includes(t));
    for (const t of allTypes) chip($("f-types"), t, t, named24 ? types.includes(t) : true, "small", V24);
    for (const t of intTypes) chip($("f-types"), t, t, namedInt ? types.includes(t) : true, "small", VINT);

    for (const src of [data, ops, eopi]) if (src) window.IvsStats.setRoles(src.acs);
    const allAcs = [...data.acs];
    // ACs alphabetical, the IVS combined solution last (in the chips, tables and plots): the order of the series
    // lists; ops.acs is indexed by the cells and stays as it is
    const byName = (a, b) => window.IvsStats.acCompare(a.name, b.name);
    data.acs.sort(byName); if (eopi) eopi.acs.sort(byName);
    for (const a of ops ? ops.acs : []) if (!allAcs.some((x) => x.key === a.key)) allAcs.splice(-1, 0, a);
    for (const a of eopi ? eopi.acs : []) if (!allAcs.some((x) => x.key === a.key)) allAcs.splice(-1, 0, a);
    // ops.json lists every configured AC; count only those with a 24h contribution.
    const opsActive = ops ? ops.acs.filter((a, k) => ops.cells.a.some((x, j) => x === k && ops.cells.st[j] > 0)) : [];
    allAcs.sort(byName);
    const in24 = new Set([...data.acs, ...opsActive].map((a) => a.key));
    const inInt = new Set((eopi ? eopi.acs : []).map((a) => a.key));
    const acs = state.acs ? state.acs.split(",") : allAcs.map((a) => a.key);
    for (const a of allAcs) {
      let views = [in24.has(a.key) ? V24 : "", inInt.has(a.key) ? VINT : ""].join(" ").trim();
      if (a.key === data.combined_ac) views = views.replace(/\b(ops|src)\b/g, "").replace(/\s+/g, " ").trim();  // no operations cells for the combination
      // ACo exists on the EOP pages and dashboards of the 24h sessions and the Intensives (no operations pages)
      chip($("f-acs"), a.key, a.name, acs.includes(a.key), a.key === data.check_ac ? "chip-chk" : "", a.key === data.check_ac ? ["dash eop sta bl scale src", inInt.has(a.key) ? "idash int" : ""].join(" ").trim() : views);
    }
    // "all / none" toggles the chips visible in the current view only.
    const allNone = (container) => {
      const all = document.createElement("button");
      all.type = "button"; all.className = "chip small"; all.textContent = "all / none";
      all.addEventListener("click", () => {
        const boxes = [...container.querySelectorAll("label")].filter((l) => !l.hidden && !l.classList.contains("nil")).map((l) => l.querySelector("input"));
        const on = !boxes.every((b) => b.checked);
        boxes.forEach((b) => (b.checked = on));
        render();
      });
      container.append(all);
    };
    // Session filter: correlator and first-analysis AC from the master schedule (sfilter.js)
    SF.init([ops && ops.master, eopi && eopi.master], [data && data.sessions, eopi && eopi.sessions]);
    const pick = (s) => (s ? s.split(",") : null);
    // links name the values that are switched off (xcorr, xhand), so a value that is new since the link was made stays on;
    // older links with the selected values (corr, hand) still work
    const wantC = pick(state.corr), wantH = pick(state.hand), offC = pick(state.xcorr) || [], offH = pick(state.xhand) || [];
    // a chip only appears on the pages whose sessions have that correlator / first-analysis AC
    const SFV24 = "dash eop ops sta scale bl src", SFVI = "idash int iops";
    const sfViews = (kind, v) => [SF.area["24h"][kind].has(v) ? SFV24 : "", SF.area.int[kind].has(v) ? SFVI : ""].join(" ").trim();
    for (const c of SF.corr) chip($("f-corr"), c, c === SF.UNK ? "unknown" : c, wantC ? wantC.includes(c) : !offC.includes(c), "small", sfViews("corr", c));
    for (const a of SF.hand) chip($("f-hand"), a, a === SF.UNK ? "unknown" : a, wantH ? wantH.includes(a) : !offH.includes(a), "small", sfViews("hand", a));
    // Station: one selected station, all sessions it took part in (names from ops.json)
    const staNames = (ops && ops.station_names) || {};
    const sel1 = $("f-sta-sel");
    for (const c of SF.sta.map((x) => [x, (staNames[x] || x.toUpperCase())]).sort((p, q) => (p[1] < q[1] ? -1 : 1)))
      sel1.append(Object.assign(document.createElement("option"), { value: c[0], textContent: c[1] }));
    if (state.sta && SF.sta.includes(state.sta)) sel1.value = state.sta;
    sel1.addEventListener("change", render);
    allNone($("f-acs"));
    allNone($("f-types"));
    allNone($("f-corr"));
    allNone($("f-hand"));

    const sel = $("f-itrf");
    sel.replaceChildren(...itrfs.solutions.map((x) => Object.assign(document.createElement("option"), { value: x.id, textContent: x.label })));
    sel.value = itrfs.solutions.some((x) => x.id === state.itrf) ? state.itrf : itrfs.default;
    sel.addEventListener("change", render);
    if (state.comp) $("f-comp").value = state.comp;
    $("f-range").addEventListener("change", () => { ranges.all = $("f-range").value; });
    $("f-ref").addEventListener("change", () => { refMemory[INT_VIEWS.has(view) ? "int" : "eop"] = $("f-ref").value; });
    // the two outlier switches are one setting for the user: a change in one is followed by the other
    $("f-clip").addEventListener("change", () => { $("f-robust").checked = $("f-clip").checked; });
    $("f-robust").addEventListener("change", () => { $("f-clip").checked = $("f-robust").checked; });
    for (const id of ["f-param", "f-ref", "f-range", "f-from", "f-to", "f-clip", "f-robust", "f-comp"]) {
      $(id).addEventListener("change", render);
    }
    document.querySelectorAll("#stats th").forEach((th) =>
      th.addEventListener("click", () => {
        sort = { k: th.dataset.k, asc: sort.k === th.dataset.k ? !sort.asc : true };
        render();
      }));
  }

  // Apply filter values from a link opened while the page is already loaded. A bare tab link
  // (#ops) carries no values and keeps the current filters.
  function applyState(state) {
    if (!Object.keys(state).length) return;
    const set = (id, v) => { if (v !== undefined && v !== "") $(id).value = v; };
    if (state.param && data.params[state.param]) $("f-param").value = state.param;
    // The reference options differ per view: keep the wanted one until they are rebuilt.
    if (state.ref) wantRef = state.ref;
    // The period is one setting for the whole site: a hash change within the page (tab, tile link, browser
    // Back/Forward to an older hash) never changes it; only a URL opened from outside sets it (buildControls).
    set("f-from", state.from);
    set("f-to", state.to); set("f-comp", state.comp);
    if (itrfs.solutions.some((x) => x.id === state.itrf)) $("f-itrf").value = state.itrf;
    if (state.clip !== undefined) $("f-clip").checked = state.clip === "1";
    if (state.robust !== undefined) $("f-robust").checked = state.robust !== "0";
    if (state.types) {
      // a list names the types of the group(s) it mentions (24h types, or Intensive programmes); the other group keeps its state
      const t = state.types.split(","), area = (i) => ((i.closest("label") || {}).dataset || {}).view || "";
      const groups = new Set([...$("f-types").querySelectorAll("input")].filter((i) => t.includes(i.value)).map((i) => INT_VIEWS.has(area(i).split(" ")[0]) ? "int" : "24h"));
      $("f-types").querySelectorAll("input").forEach((i) => {
        if (groups.has(INT_VIEWS.has(area(i).split(" ")[0]) ? "int" : "24h") || !groups.size) i.checked = t.includes(i.value);
      });
    }
    for (const [key, id] of [["corr", "f-corr"], ["hand", "f-hand"]]) {
      if (state["x" + key] !== undefined) { const v = state["x" + key].split(","); $(id).querySelectorAll("input").forEach((i) => (i.checked = !v.includes(i.value))); }
      else if (state[key] !== undefined) { const v = state[key].split(","); $(id).querySelectorAll("input").forEach((i) => (i.checked = v.includes(i.value))); }
    }
    if (state.sta !== undefined && [...$("f-sta-sel").options].some((o) => o.value === state.sta)) $("f-sta-sel").value = state.sta;
    if (state.acs) {
      const a = state.acs.split(",");
      $("f-acs").querySelectorAll("input").forEach((i) => (i.checked = a.includes(i.value)));
    }
  }

  function currentFilters() {
    const checked = (id) => [...$(id).querySelectorAll("input:checked")].map((i) => i.value);
    // Chips hidden in this view (e.g. an AC with Intensives only on the 24h views) keep their state for the
    // other views but must not enter the selection here, else "none" still leaves them selected.
    const shown = (id) => [...$(id).querySelectorAll("label:not([hidden]) input:checked")].map((i) => i.value);
    // Links with a period that no longer exists fall back to the default.
    if (!$("f-range").value) { ranges.all = "90"; $("f-range").value = ranges.all; }
    const range = $("f-range").value;
    $("custom-range").hidden = range !== "custom";
    // Relative periods count back from today, as on ccivs.bkg.bund.de.
    const lastMjd = Math.floor(dateToMjd(new Date()));
    let from = -Infinity, to = Infinity;
    if (range === "custom") {
      if ($("f-from").value) from = dateToMjd(new Date($("f-from").value));
      if ($("f-to").value) to = dateToMjd(new Date($("f-to").value)) + 1;
    } else if (range.startsWith("y")) {
      from = dateToMjd(new Date(`${range.slice(1)}-01-01T00:00:00Z`));
    } else if (range !== "all") {
      from = lastMjd - Number(range);
    }
    const f = {
      param: $("f-param").value, ref: $("f-ref").value, range,
      types: shown("f-types"), acs: shown("f-acs"), corr: checked("f-corr"), hand: checked("f-hand"), sta: $("f-sta-sel").value, area: INT_VIEWS.has(view) ? "int" : "24h", clip: $("f-clip").checked, robust: $("f-robust").checked, from, to,
      comp: $("f-comp").value, itrf: $("f-itrf").value,
    };
    const hs = {
      param: f.param, ref: f.ref, range, types: checked("f-types").join(","), acs: checked("f-acs").join(","),
      clip: f.clip ? "1" : "0", robust: f.robust ? "1" : "0", from: $("f-from").value, to: $("f-to").value, comp: f.comp,
      itrf: f.itrf,
    };
    // the session filter is only in the link while it is active
    const off = (id) => [...$(id).querySelectorAll("input:not(:checked)")].map((i) => i.value).join(",");
    if (SF.activeChips(f)) { hs.xcorr = off("f-corr"); hs.xhand = off("f-hand"); }
    if (f.sta) hs.sta = f.sta;
    writeHash(hs);
    return f;
  }

  // ---- data selection ----------------------------------------------------------
  function select(data, f) {
    const S = data.sessions;
    const types = new Set(f.types);
    const out = [];
    for (const a of data.acs) {
      if (!f.acs.includes(a.key)) continue;
      const s = data.series.find((x) => x.ac === a.key && x.ref === f.ref && x.param === f.param);
      if (!s) continue;
      const pts = [];
      for (let k = 0; k < s.i.length; k++) {
        const i = s.i[k], m = S.mjd[i];
        if (m < f.from || m >= f.to || !types.has(S.type[i])) continue;
        if (s.v[k] === null || !(s.e[k] > 0)) continue;  // without a sigma a point is not in the statistics
        pts.push({ mjd: m, code: S.code[i], type: S.type[i], v: s.v[k], e: s.e[k], f: s.f[k] });
      }
      let st = summarize(pts.map((p) => p.v), pts.map((p) => p.e));
      let kept = pts;
      if (f.clip && st && st.n >= 5) {
        // 5 robust standard deviations (1.4826 MAD) about the median: a cut at k·WRMS would grow
        // with the very outliers it should remove (e.g. ms-level failed Intensive solutions).
        const med = median(pts.map((p) => p.v));
        const rsd = 1.4826 * median(pts.map((p) => Math.abs(p.v - med)));
        if (rsd > 0) kept = pts.filter((p) => Math.abs(p.v - med) <= 5 * rsd);
        st = summarize(kept.map((p) => p.v), kept.map((p) => p.e));
      }
      out.push({ ac: a, pts: kept, dropped: pts.length - kept.length, st });
    }
    return out;
  }

  // ---- rendering -----------------------------------------------------------------
  const fmt = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "–");
  const signed = (x) => (Number.isFinite(x) ? (x >= 0 ? "+" : "") + x.toFixed(2) : "–");

  // Formal-error scale factor per AC and parameter (stats.js errorScale), and one factor per AC:
  // the median over the EOP parameters with the same reference, sessions and period.
  // The reference's own scatter is not removed (C04 errors are too pessimistic for that, e.g. for
  // dX/dY, which C04 takes from the IVS combination); it is common to all ACs, so the factors
  // compare the ACs, and are upper bounds of the true scale.
  const kOf = (r) => errorScale(r.pts.map((p) => p.v), r.pts.map((p) => p.f));
  function acScales(data, f) {
    const per = new Map();
    for (const p of Object.keys(data.params)) {
      for (const r of select(data, { ...f, param: p })) {
        const k = kOf(r);
        if (!Number.isFinite(k)) continue;
        if (!per.has(r.ac.key)) per.set(r.ac.key, []);
        per.get(r.ac.key).push(k);
      }
    }
    return new Map([...per].map(([a, ks]) => [a, { k: median(ks), n: ks.length }]));
  }

  function renderTable(data, rows, unit, f) {
    const sc = acScales(data, f);
    const items = rows.filter((r) => r.st).map((r) => {
      const medsig = median(r.pts.map((p) => p.f));
      const ac = sc.get(r.ac.key) || { k: NaN, n: 0 };
      return { ...r.st, name: r.ac.name, key: r.ac.key, medsig, ratio: r.st.wrms / medsig, dropped: r.dropped,
        k: kOf(r), kac: ac.k, nk: ac.n, scaled: medsig * ac.k };
    });
    items.sort((a, b) => {
      let x = a[sort.k], y = b[sort.k];
      if (sort.k === "name") { x = window.IvsStats.acKey(x); y = window.IvsStats.acKey(y); }  // IVS last
      // missing values (NaN) always last
      if (typeof x !== "string" && (!Number.isFinite(x) || !Number.isFinite(y))) return Number.isFinite(x) ? -1 : Number.isFinite(y) ? 1 : 0;
      const c = typeof x === "string" ? x.localeCompare(y) : x - y;
      return sort.asc ? c : -c;
    });
    document.querySelectorAll("#stats th").forEach((th) => {
      th.classList.toggle("sorted", th.dataset.k === sort.k);
      th.classList.toggle("asc", th.dataset.k === sort.k && sort.asc);
      window.IvsStats.sortable(th, th.dataset.k === sort.k, sort.asc);
    });
    const tb = document.querySelector("#stats tbody");
    tb.replaceChildren();
    for (const it of items) {
      const tr = document.createElement("tr");
      if (it.key === data.combined_ac || it.key === data.check_ac) tr.className = "combined";
      const cells = [it.name, String(it.n) + (it.dropped ? ` (−${it.dropped})` : ""), signed(it.offset),
        fmt(it.sigma), fmt(it.rms), fmt(it.wrms), fmt(it.medsig), fmt(it.ratio), fmt(it.k), fmt(it.kac), fmt(it.scaled)];
      const tips = { 9: `${it.nk} parameters`, 10: `median formal error × AC scale factor (${fmt(it.kac)})` };
      cells.forEach((c, k) => {
        const td = document.createElement("td");
        td.textContent = c;
        if (k === 0) window.IvsStats.withRole(td, it.key);
        if (tips[k]) td.title = tips[k];
        if (k === 2 && Math.abs(it.offset) > 3 * it.sigma) {
          td.classList.add("flag");
          td.title = "Offset exceeds 3σ";
        }
        tr.append(td);
      });
      tb.append(tr);
    }
    const p = data.params[f.param];
    const d = (m) => (Number.isFinite(m) ? mjdToDate(m).toISOString().slice(0, 10) : "");
    const shown = rows.flatMap((r) => r.pts.map((q) => q.mjd));
    const span = shown.length ? `${d(Math.min(...shown))} – ${d(Math.max(...shown))}` : "no sessions";
    const refText = `AC − ${REF_TITLE[f.ref] || f.ref} [${unit}]`;
    $("t-title").textContent = `${view === "int" ? "Intensives " : ""}${p.label}: ${refText} · ${span}`;
    // the session types / programmes are a text under the title (there can be many programmes)
    $("t-types").textContent = `${view === "int" ? "Session types" : "Sessions"}: ${f.types.filter((t) => data.session_types.includes(t)).join(", ") || "none selected"}`;
    $("offset-title").textContent = `Offset ± σ by AC · ${refText}`;
    $("wrms-title").textContent = `WRMS by AC · ${refText}`;
    // ccivs has separate pages for the rapid (R1/R4) and VGOS series and for the C04 comparison.
    const series = f.types.length === 1 && f.types[0] === "VO" ? "vgos" : "rapid";
    $("ccivs-link").hidden = view === "int" || !(f.ref === "IVS" || f.ref === "C04");
    $("ccivs-link").href = data.ccivs_url.replace("{series}", series)
      .replace("{page}", f.ref === "C04" ? "c04" : "residuals").replace("{param}", p.ccivs || f.param);
    return items;
  }

  function baseLayout(extra) {
    // Narrow screens: the top legend would wrap onto the first panel's title; put it at the top
    // of the figure, left-aligned, above a taller top margin.
    if (extra && extra.legend === legendTop && window.innerWidth < 700) {
      extra = { ...extra, legend: { ...legendTop, x: 0, xanchor: "left", yref: "container", y: 1, yanchor: "top" },
        margin: { ...(extra.margin || { l: 56, r: 16, t: 8, b: 36 }), t: ((extra.margin && extra.margin.t) || 8) + 28 } };
    }
    return Object.assign({
      paper_bgcolor: "rgba(0,0,0,0)", plot_bgcolor: "rgba(0,0,0,0)",
      font: { family: "system-ui, -apple-system, Segoe UI, sans-serif", size: 12, color: css("--ink-2") },
      margin: { l: 56, r: 16, t: 8, b: 36 },
      xaxis: { gridcolor: css("--grid"), linecolor: css("--axis"), zerolinecolor: css("--axis") },
      yaxis: { gridcolor: css("--grid"), linecolor: css("--axis"), zerolinecolor: css("--axis") },
      showlegend: false, hoverlabel: { bgcolor: css("--surface"), font: { color: css("--ink") } },
    }, extra);
  }
  const config = { displaylogo: false, responsive: true };

  // Observing systems: legacy S/X (R1, R4, ...) and VGOS (VO). The dashboard judges them
  // separately (their noise levels differ).
  const VGOS_TYPES = new Set(["VO"]);
  const INT_VIEWS = new Set(["idash", "int", "iops"]);
  // cached per theme (getComputedStyle is slow and this runs for thousands of series)
  let obsCache = null;
  function obsSystems() {
    const key = (document.documentElement.dataset.theme || "auto") + matchMedia("(prefers-color-scheme: dark)").matches;
    if (obsCache && obsCache.key === key) return obsCache.list;
    obsCache = { key, list: obsSystemsNow() };
    return obsCache.list;
  }
  function obsSystemsNow() {
    return [
      { key: "legacy", name: "Legacy S/X", color: css("--legacy"), soft: css("--series-soft"), has: (t) => !VGOS_TYPES.has(t) },
      { key: "vgos", name: "VGOS", color: css("--vgos"), soft: css("--vgos-soft"), has: (t) => VGOS_TYPES.has(t) },
    ];
  }
  // Plots colour points by session type (R1, R4, VO; Intensive programmes), one fixed colour per
  // type so a filter never repaints the others. Scatter plots keep three colours apart for
  // colour-blind readers, so R1, VO and R4 take the first three slots; Intensive programmes take the
  // eight slots in their configured order and the rest share grey ("other").
  const SLOT_24 = { R1: 1, VO: 2, R4: 3 };
  const soft = (hex, a) => {
    const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    return m ? `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})` : hex;
  };
  function systems() { return systemsFor(INT_VIEWS.has(view)); }
  // Categorical colours for k-th series (ACs): the eight theme slots, then again with another
  // marker symbol, so more than eight series stay distinguishable in both themes.
  function palette(k) {
    const SYM = ["circle", "diamond", "square", "triangle-up"];
    return { color: css(`--c${(k % 8) + 1}`), symbol: SYM[Math.floor(k / 8) % SYM.length] };
  }
  function systemsFor(intensives) {
    const group = (key, name, color, has) => ({ key, name, color, soft: soft(color, 0.3), has });
    if (intensives) {
      const types = eopi ? eopi.session_types : [];
      const own = types.slice(0, 8), rest = new Set(types.slice(8));
      const out = own.map((t, k) => group(t, t, css(`--c${k + 1}`), (x) => x === t));
      if (rest.size) out.push(group("other", "other", css("--c-other"), (x) => rest.has(x)));
      out.isInt = true;
      return out;
    }
    const types = [...new Set([...data.session_types, ...(ops ? ops.session_types : [])])];
    let next = 4;
    return types.map((t) => {
      const slot = SLOT_24[t] || next++;
      return group(t, t, slot <= 8 ? css(`--c${slot}`) : css("--c-other"), (x) => x === t);
    });
  }
  // One trace per system for the points `pts` (typeOf(p) gives the session type); `make(sel, sys)`
  // builds the trace for the selected points. `legend` is a Set shared by the whole plot.
  // The grey "other" group is drawn first, i.e. below the named session types (legend order kept).
  function bySystem(pts, typeOf, make, legend, groups) {
    const out = [];
    const list = groups || systems();
    const order = [...list.filter((g) => g.key === "other"), ...list.filter((g) => g.key !== "other")];
    for (const sys of order) {
      const sel = pts.filter((p) => sys.has(typeOf(p)));
      if (!sel.length) continue;
      const t = make(sel, sys);
      t.name = sys.name; t.legendgroup = sys.key; t.showlegend = !legend.has(sys.key);
      t.legendrank = (list.isInt ? 200 : 100) + list.indexOf(sys);
      legend.add(sys.key);
      out.push(t);
    }
    return out;
  }
  const legendTop = { orientation: "h", x: 1, xanchor: "right", y: 1, yanchor: "bottom", font: { size: 12 } };

  function renderBars(items, unit) {
    const names = items.map((i) => i.name);
    const color = css("--series");
    Plotly.react("c-offset", [{
      type: "scatter", mode: "markers", x: items.map((i) => i.offset), y: names,
      error_x: { type: "data", array: items.map((i) => i.sigma), color, thickness: 2, width: 4 },
      marker: { color, size: 9 },
      hovertemplate: `%{y}: %{x:+.2f} ${unit}<extra></extra>`,
    }], baseLayout({
      xaxis: { title: { text: `offset [${unit}]` }, gridcolor: css("--grid"), zerolinecolor: css("--axis"), zerolinewidth: 2 },
      yaxis: { autorange: "reversed", gridcolor: css("--grid") },
      margin: { l: 56, r: 16, t: 8, b: 44 },
    }), config);
    Plotly.react("c-wrms", [{
      type: "bar", orientation: "h", x: items.map((i) => i.wrms), y: names,
      marker: { color }, width: 0.6,
      hovertemplate: `%{y}: %{x:.2f} ${unit}<extra></extra>`,
    }], baseLayout({
      xaxis: { title: { text: `WRMS [${unit}]` }, gridcolor: css("--grid"), rangemode: "tozero" },
      yaxis: { autorange: "reversed", gridcolor: css("--grid") },
      margin: { l: 56, r: 16, t: 8, b: 44 },
    }), config);
  }

  function renderSeries(rows, unit) {
    const panels = rows.filter((r) => r.pts.length);
    const n = Math.max(panels.length, 1);
    const color = css("--series");
    const traces = [], annotations = [];
    // Shared y-range from a robust scatter (1.4826·MAD) so a few outliers do not flatten every
    // panel; points beyond the range are counted in the panel title.
    const robust = (r) => {
      const med = median(r.pts.map((p) => p.v));
      return Math.abs(med) + 5 * 1.4826 * median(r.pts.map((p) => Math.abs(p.v - med)));
    };
    const lim = Math.max(...panels.map(robust), 1);
    const outside = (r) => r.pts.filter((p) => Math.abs(p.v) > lim).length;
    const legend = new Set();
    panels.forEach((r, k) => {
      const ax = k === 0 ? "" : String(k + 1);
      traces.push(...bySystem(r.pts, (p) => p.type, (pts, sys) => ({
        type: "scatter", mode: "markers", xaxis: "x", yaxis: "y" + ax,
        x: pts.map((p) => mjdToDate(p.mjd)), y: pts.map((p) => p.v),
        error_y: { type: "data", array: pts.map((p) => p.f), color: sys.soft, thickness: 1, width: 0 },
        marker: { color: sys.color, size: 6 },
        customdata: pts.map((p) => [p.code.toUpperCase(), p.type, p.f]),
        hovertemplate: `<b>%{y:+.1f} ${unit}</b> ± %{customdata[2]:.1f}<br>%{customdata[0]} (%{customdata[1]})<br>%{x|%Y-%m-%d}<extra>${r.ac.name}</extra>`,
      }), legend));
      annotations.push({
        text: `<b>${r.ac.name}</b>  WRMS ${fmt(r.st.wrms, 1)} · N ${r.st.n}` +
          (outside(r) ? ` · ${outside(r)} off-scale` : ""),
        xref: "paper", yref: "y" + ax + " domain", x: 0, y: 1, xanchor: "left", yanchor: "bottom",
        showarrow: false, font: { size: 12, color: css("--ink") },
      });
    });
    const layout = baseLayout({
      showlegend: true, legend: legendTop,
      height: 94 + 130 * n,
      grid: { rows: n, columns: 1, pattern: "coupled", ygap: 0.35 },
      annotations, margin: { l: 56, r: 16, t: 44, b: 36 },
      xaxis: { type: "date", gridcolor: css("--grid"), linecolor: css("--axis") },
    });
    panels.forEach((_, k) => {
      layout["yaxis" + (k === 0 ? "" : k + 1)] = {
        range: [-lim, lim], gridcolor: css("--grid"), zerolinecolor: css("--axis"), zerolinewidth: 1.5,
        title: k === Math.floor(n / 2) ? { text: unit } : undefined,
      };
    });
    Plotly.react("c-series", traces, layout, config);
  }

  // A failing view shows its error in place and leaves the rest of the page (and the next view) intact.
  function render() {
    try { renderView(); } catch (e) {
      console.error(e);
      const sec = document.querySelector(`[data-view~="${view}"] .card`);
      if (sec) {
        let p = sec.querySelector(".render-error");
        if (!p) { p = document.createElement("p"); p.className = "note render-error flag"; sec.prepend(p); }
        p.textContent = `This view could not be drawn for the current selection (${e.message}).`;
      }
    }
  }
  // The session filter (correlator / first-analysis AC) marks excluded sessions in every session table; the
  // Report and the long-term evolution are not filtered.
  let sfSig = null;
  function applySessionFilter(f) {
    if (view === "report") Object.assign(f, { corr: SF.corr, hand: SF.hand, sta: "", area: "24h" });
    // Number of sessions in the selection: period, session types, correlator, first analysis and the selected ACs
    // (a session counts when at least one selected AC has a result for it). The sessions of one area come from
    // several tables (EOP results, protocols, SINEX positions), which do not hold exactly the same sessions: the
    // union by session code is counted, so that every session the pages can use is in it.
    let loadingTrf = false;
    const int = INT_VIEWS.has(view), cnt = $("sf-count"), U = new Map(), acs = new Set(f.acs), ty = new Set(f.types);
    const add = (T, series) => {
      if (!T || !T.code) return;
      const ok = new Set();
      for (const s of series || []) if (acs.has(s.ac)) for (const i of s.i) ok.add(i);
      for (let i = 0; i < T.code.length; i++) {
        const u = U.get(T.code[i]) || { mjd: T.mjd[i], type: T.type0 ? T.type0[i] : T.type[i], ok: false };
        u.ok = u.ok || ok.has(i);
        U.set(T.code[i], u);
      }
    };
    if (int) add(eopi && eopi.sessions, eopi && eopi.series);
    else {
      add(data && data.sessions, data && data.series);
      add(ops && ops.sessions, null);
      const T = trfBy[f.itrf];
      if (T) add(T.sessions, T.pos);
      else if (view !== "report") {  // the station data hold sessions the EOP tables lack: load them for a complete count
        const sol = itrfs.solutions.find((x) => x.id === f.itrf);
        if (sol && !trfErrorBy[sol.id]) { loadTrf(sol); loadingTrf = true; }
      }
    }
    // Stations / Baselines / Scale: an AC without a SINEX solution in the period (and session types) has nothing to show
    const sv = ["sta", "bl", "scale"].includes(view), Tt = trfBy[f.itrf];
    const has = new Set();
    if (sv && Tt) for (const s of Tt.pos) if (s.i.some((i) => Tt.sessions.mjd[i] >= f.from && Tt.sessions.mjd[i] < f.to && ty.has(Tt.sessions.type0 ? Tt.sessions.type0[i] : Tt.sessions.type[i]))) has.add(s.ac);
    $("f-acs").querySelectorAll("label").forEach((l) => l.classList.toggle("nil", sv && !!Tt && !has.has(l.querySelector("input").value)));
    cnt.hidden = view === "report" || !U.size;
    // sessions of the period and selected types per correlator / first-analysis AC (independent of the session filter)
    let all = 0;
    const per = { corr: new Map(), hand: new Map() };
    if (U.size) {
      for (const [code, u] of U) {
        if (!(u.mjd >= f.from && u.mjd < f.to)) continue;
        all++;
        const [c, a] = SF.info.get(code) || ["", ""];
        if (!ty.has(u.type)) continue;
        per.corr.set(c || SF.UNK, (per.corr.get(c || SF.UNK) || 0) + 1); per.hand.set(a || SF.UNK, (per.hand.get(a || SF.UNK) || 0) + 1);
      }
      // chips without sessions of the selected types in the period are hidden (they change nothing); a hidden chip
      // counts as selected, so that it cannot keep the filter active or exclude anything without being visible
      for (const [kind, id] of [["corr", "f-corr"], ["hand", "f-hand"]]) {
        const extra = [];
        $(id).querySelectorAll("label").forEach((l) => {
          const inp = l.querySelector("input"), k = per[kind].get(inp.value) || 0;
          l.classList.toggle("zero", !k);
          l.classList.toggle("nil", !k);
          l.title = k ? `${k} sessions of the selected types in the period` : "No sessions of the selected types in the period";
          if (!k && !f[kind].includes(inp.value)) extra.push(inp.value);
        });
        if (extra.length) f[kind] = [...f[kind], ...extra];
      }
    }
    const on = SF.active(f);
    const tables = [data && data.sessions, ops && ops.sessions, ops && ops.master, eopi && eopi.sessions, eopi && eopi.master];
    for (const t of Object.values(trfBy)) tables.push(t && t.sessions);
    for (const t of tables) SF.apply(t, f);
    const sig = on ? f.corr.join() + "|" + f.hand.join() + "|" + f.sta : "";
    if (sig !== sfSig) {  // derived caches hold results for the previous selection
      sfSig = sig;
      window.IvsDash.resetCache();
      for (const t of Object.values(trfBy)) if (t) delete t._cov;
    }
    if (U.size) {
      let n = 0;
      for (const [code, u] of U) if (u.mjd >= f.from && u.mjd < f.to && ty.has(u.type) && u.ok && SF.keep(code, f)) n++;
      cnt.textContent = `${n} of ${all} sessions selected` + (loadingTrf ? " … (loading station data)" : "");
      cnt.title = "Sessions in the period that match the session types, correlator, first-analysis and station filters and have a result from at least one selected Analysis Center";
    }
  }

  function renderView() {
    document.querySelectorAll(".render-error").forEach((p) => p.remove());
    // the page's controls (which are active / hidden) first: the filters read the visible chips
    showView();
    if (view === "help") return;  // static page
    if (view === "alerts") { window.IvsAlerts.render(); return; }  // not a data view: no period / reference / filters
    syncRange();
    setRefOptions(INT_VIEWS.has(view) ? "int" : "eop", wantRef, view === "dash" || view === "idash"); wantRef = null;
    const f = currentFilters();
    // The type chips of both groups are in the filter state; each view sees only its own.
    const intSet = new Set(eopi ? eopi.session_types : []);
    f.types = f.types.filter((t) => INT_VIEWS.has(view) === intSet.has(t));
    if (view === "report") {
      // The Report is fixed: the last 90 days, all 24h session types, the default ITRF; IVS (ACs) and finals2000A
      // (IVS combination, ACo: C04 does not cover the latest 90 days) as references. Only the AC can be chosen.
      // The shared period and filters are not touched.
      const t24 = [...new Set([...data.session_types, ...(ops ? ops.session_types : [])])].filter((t) => !intSet.has(t));
      Object.assign(f, { range: "90", from: Math.floor(dateToMjd(new Date())) - 90, to: Infinity, types: t24, itrf: itrfs.default, combRef: "FINALS" });
    }
    applySessionFilter(f);
    const sol = itrfs.solutions.find((x) => x.id === f.itrf) || itrfs.solutions[0];
    trf = trfBy[sol.id] || null; evo = evoBy[sol.id] || null;
    document.querySelectorAll(".itrf-name").forEach((el) => (el.textContent = sol.label));
    $("custom-range").hidden = f.range !== "custom";
    const helpers = { rerender: render, css, baseLayout, config, mjdToDate, fmt, bySystem, legendTop, systems, systemsFor, obsSystems, palette };
    if (view === "ops") {
      if (ops) { window.IvsOps.render(ops, f, helpers); window.IvsEff.render(ops, f, helpers); }
      return;
    }
    if (view === "idash" || view === "iops") {
      if (!eopi) { loadError(`div[data-view="${view}"]`); return; }
      if (view === "idash") window.IvsDash.renderInt(eopi, f, helpers, data, ops);
      else window.IvsIops.render(eopi, f, helpers, ops);
      return;
    }
    if (view === "report") {
      window.IvsReport.render(data, ops, trf, f, helpers);
      if (!trf) loadTrf(sol);
      return;
    }
    if (view === "dash") {
      window.IvsDash.render(data, ops, trf, f, helpers);
      if (evo) window.IvsEvo.render(evo, data, f, helpers);
      else if (!evoLoadingBy[sol.id]) evoLoadingBy[sol.id] = load("data/" + sol.evolution).then((d) => { evoBy[sol.id] = d; render(); }).catch(() => { evoBy[sol.id] = {}; render(); });
      if (!trf) loadTrf(sol);
      return;
    }
    if (view === "src") { window.IvsSrc.render(f, helpers, render); return; }
    if (view === "sta" || view === "scale" || view === "bl") {
      const box = document.querySelector(`div[data-view="${view}"]`);
      box.classList.toggle("loading", !trf && !trfErrorBy[sol.id]);
      if (trf) {
        const note = box.querySelector(".trf-error");
        if (note) note.remove();
        window.IvsTrf.render(view, trf, f, helpers);
        return;
      }
      // Station and baseline data are large; load them the first time one of these tabs opens (or a solution is
      // chosen). Meanwhile the old content is dimmed and says what is loading, not shown as the new solution.
      if (trfErrorBy[sol.id]) showTrfNote(trfErrorBy[sol.id], true); else showTrfNote(`Loading ${sol.label} …`, false);
      loadTrf(sol);
      return;
    }
    const D = view === "int" ? eopi : data;
    if (!D) { loadError('div[data-view="eop int"]'); return; }
    if (view === "int") f.param = "ut1";
    const unit = D.params[f.param].unit;
    const rows = select(D, f);
    const items = renderTable(D, rows, unit, f);
    renderBars(items, unit);
    renderSeries(rows, unit);
  }

  const trfErrorBy = {};  // per ITRF solution
  // a note at the top of the view, not over it (its controls and tables stay in place)
  function loadError(sel) {
    const box = document.querySelector(sel);
    if (box && !box.querySelector(".load-error")) box.prepend(Object.assign(document.createElement("p"), { className: "note flag load-error", textContent: "Could not load data/eopi.json." }));
  }
  function loadTrf(sol) {
    if (trfErrorBy[sol.id] && trfLoadingBy[sol.id] === null) return;  // failed before: not retried on every redraw
    trfLoadingBy[sol.id] = trfLoadingBy[sol.id] || load("data/" + sol.trf).then((d) => { trfBy[sol.id] = d; delete trfErrorBy[sol.id]; addTrfAcs(d); render(); })
      .catch((e) => {
        // the dashboard renders without it; Stations/Scale/Baselines say so in their first card
        trfLoadingBy[sol.id] = null; trfErrorBy[sol.id] = "Could not load data/" + sol.trf + " (" + e.message + ").";
        render();
      });
  }
  // ACs with SINEX solutions (e.g. one with Intensives and SINEX only) also belong on the station pages: their chips
  // get those views once the station data are known, and a chip is added for an AC that has nothing else.
  function addTrfAcs(d) {
    const box = $("f-acs"), SV = ["sta", "bl", "scale"];
    let added = false;
    for (const a of d.acs || []) {
      let lab = [...box.querySelectorAll("label")].find((l) => l.querySelector("input").value === a.key);
      if (!lab) { chip(box, a.key, a.name, true, "", ""); lab = box.lastElementChild; added = true; }
      const v = new Set((lab.dataset.view || "").split(" ").filter(Boolean));
      SV.forEach((x) => v.add(x));
      lab.dataset.view = [...v].join(" ");
    }
    if (added) {  // keep the AC order (alphabetical, ACo, IVS) with the "all / none" button last
      const labs = [...box.querySelectorAll("label")].sort((p, q) => window.IvsStats.acCompare(p.textContent.trim(), q.textContent.trim()));
      const btn = box.querySelector("button");
      labs.forEach((l) => box.insertBefore(l, btn));
    }
    showView();
  }
  function showTrfNote(text, isError) {
    const sec = document.querySelector(`div[data-view="${view}"] .card`);
    if (!sec) return;
    let p = sec.querySelector(".trf-error");
    if (!p) { p = document.createElement("p"); sec.prepend(p); }
    p.className = "note trf-error" + (isError ? " flag" : "");
    p.textContent = text;
  }

  // ---- manual fetch: dispatch the update workflow through the GitHub API ---------------------
  // A static site cannot fetch and process the sources itself; the button starts the repository's
  // update workflow (fetch, build, deploy) with a token kept in this browser, follows the run and
  // reloads the page when the new data are deployed.
  const GH = "https://api.github.com/repos/benediktsoja/ivs-analysis-monitor/actions";
  const TOKEN_KEY = "ivsmon-gh-token";
  function initSync(btn) {
    const status = $("sync-status"), dlg = $("sync-dlg");
    const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (e) { return ""; } };
    const setToken = (t) => { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* no storage */ } };
    const say = (text, bad) => { status.textContent = text; status.classList.toggle("flag", !!bad); };
    const api = (path, opt = {}) => fetch(GH + path, { ...opt, cache: "no-store",
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", Authorization: `Bearer ${getToken()}`, ...(opt.headers || {}) } });
    const latestRun = async () => {
      const r = await api("/workflows/update.yml/runs?event=workflow_dispatch&per_page=1");
      if (!r.ok) throw new Error(`GitHub ${r.status}`);
      return (await r.json()).workflow_runs[0] || null;
    };
    let polling = false;
    async function follow(since) {
      if (polling) return;
      polling = true; btn.disabled = true;
      const t0 = Date.now();
      try {
        for (;;) {
          const run = await latestRun();
          const min = Math.round((Date.now() - t0) / 60e3);
          if (run && Date.parse(run.created_at) >= since - 60e3) {
            if (run.status === "completed") {
              if (run.conclusion === "success") { say("new data deployed, reloading …"); setTimeout(() => location.reload(), 3000); return; }
              say(`fetch ${run.conclusion} (see the workflow run on GitHub)`, true); break;
            }
            say(`fetching … ${run.status.replace("_", " ")}, ${min} min`);
          } else say(`fetch requested, waiting for GitHub … ${min} min`);
          if (Date.now() - t0 > 3 * 3600e3) { say("still running after 3 h, check GitHub", true); break; }
          await new Promise((res) => setTimeout(res, 30e3));
        }
      } catch (e) {
        say(`could not follow the fetch (${e.message})`, true);
      } finally { polling = false; btn.disabled = false; }
    }
    async function start() {
      const since = Date.now();
      say("starting fetch …");
      try {
        // a fetch that is already running is followed instead of starting a second one
        const run = await latestRun();
        if (run && run.status !== "completed") { follow(Date.parse(run.created_at)); return; }
        const r = await api("/workflows/update.yml/dispatches", { method: "POST", body: JSON.stringify({ ref: "main" }), headers: { "Content-Type": "application/json" } });
        if (r.status === 401 || r.status === 403 || r.status === 404) {
          setToken("");
          say(`GitHub refused the token (${r.status}): it needs "Actions: Read and write" for this repository`, true);
          return;
        }
        if (!r.ok) throw new Error(`GitHub ${r.status}`);
        follow(since);
      } catch (e) { say(`fetch not started (${e.message})`, true); }
    }
    btn.addEventListener("click", () => {
      if (polling) return;
      if (getToken()) { start(); return; }
      $("sync-token").value = "";
      dlg.showModal();
    });
    dlg.addEventListener("close", () => {
      const t = $("sync-token").value.trim();
      if (dlg.returnValue === "ok" && t) { setToken(t); start(); }
    });
  }

  // "Data fetched <date> (<n> h ago); built <date>" plus the problems found in data/health.json (written by
  // the build) judged against the current time: last successful fetch run older than 2 days, a source that
  // keeps failing, or one without new data for much longer than its own cadence. Returns the problems.
  function showFreshness(gen, d, health) {
    const stamp = (iso) => iso.slice(0, 16).replace("T", " ") + " UTC";
    const ago = (iso) => {
      const h = (Date.now() - Date.parse(iso)) / 3600e3;
      return h < 72 ? `${Math.max(0, Math.round(h))} h ago` : `${Math.round(h / 24)} days ago`;
    };
    const f = health && health.fetch;
    const fetched = (f && f.time) || (d.fetched && d.fetched.time);
    const built = d.generated || (health && health.generated);
    const failedNow = (f ? f.failed : d.fetched && d.fetched.failed) || [];
    gen.textContent = fetched ? `data ${stamp(fetched).replace(" UTC", "")} (${ago(fetched)})` : `updated ${stamp(built)}`;
    gen.title = (fetched ? `Data fetched ${stamp(fetched)}, site built ${stamp(built)}. ` : "") + "Click to fetch new data now" + (failedNow.length ? ` · not reached in the last fetch: ${failedNow.join(", ")}` : "");
    const th = (health && health.thresholds) || { fetch_max_age_h: 48, fail_streak_warn: 3 };
    const probs = [];
    const lastOk = (f && f.last_ok) || fetched;
    if (d.demo) { /* synthetic preview: nothing to monitor */ }
    else if (!lastOk) probs.push("no record of a data fetch");
    else if ((Date.now() - Date.parse(lastOk)) / 3600e3 > th.fetch_max_age_h)
      probs.push(`last successful fetch run ${ago(lastOk)} (the daily update has not run or failed)`);
    for (const [name, s] of d.demo ? [] : Object.entries((health && health.sources) || {})) {
      if (s.fail_streak >= th.fail_streak_warn) probs.push(`${name}: not reachable in the last ${s.fail_streak} runs${s.error ? " (" + s.error + ")" : ""}`);
      else if (s.stale_after_days && s.last_new && (Date.now() - Date.parse(s.last_new)) / 86400e3 > s.stale_after_days)
        probs.push(`${name}: no new data since ${s.last_new.slice(0, 10)}, much longer than usual`);
    }
    const banner = $("health-banner");
    banner.hidden = !probs.length;
    if (probs.length) {
      banner.replaceChildren();
      const b = document.createElement("b");
      b.textContent = "Data may be out of date. ";
      banner.append(b, "The update pipeline reports:");
      const ul = document.createElement("ul");
      for (const t of probs) { const li = document.createElement("li"); li.textContent = t; ul.append(li); }
      banner.append(ul);
    }
    gen.classList.toggle("flag", probs.length > 0 || failedNow.length > 0);
    return probs;
  }

  const load = (url) => fetch(url, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(url + ": " + r.status); return r.json(); });

  Promise.all([load("data/eop.json"), load("data/ops.json").catch(() => null), load("data/eopi.json").catch(() => null),
               load("data/itrf.json").catch(() => null), load("data/health.json").catch(() => null)])
    .then(([d, o, i, t, health]) => {
      data = d; ops = o; eopi = i;
      if (t && t.solutions && t.solutions.length) itrfs = t;
      // Freshness line (every page) and, when the pipeline looks stale or broken, a warning banner.
      const gen = $("generated");
      showFreshness(gen, d, health);
      initSync(gen);
      $("demo-banner").hidden = !d.demo;
      buildControls(readHash());
      render();
      window.addEventListener("hashchange", () => { applyState(readHash()); render(); });
      matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
      // layouts depend on the width (legend placement, number of baseline panel columns)
      const bucket = () => (innerWidth < 700 ? 0 : innerWidth < 1100 ? 1 : 2);
      let lastBucket = bucket(), resizeT = null;
      window.addEventListener("resize", () => {
        clearTimeout(resizeT);
        resizeT = setTimeout(() => { if (bucket() !== lastBucket) { lastBucket = bucket(); render(); } }, 250);
      });
      // Theme switch: automatic (system) -> light -> dark; the choice is kept in this browser.
      const THEMES = { auto: ["◐", "automatic (system)"], light: ["☀", "light"], dark: ["☾", "dark"] };
      const show = (t) => { btn.textContent = THEMES[t][0]; btn.title = `Colour theme: ${THEMES[t][1]} (click to switch)`; btn.setAttribute("aria-label", btn.title); };
      const btn = $("theme");
      const cur = () => document.documentElement.dataset.theme || "auto";
      show(cur());
      btn.addEventListener("click", () => {
        const next = { auto: "light", light: "dark", dark: "auto" }[cur()];
        if (next === "auto") delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = next;
        try { localStorage.setItem("ivsmon-theme", next); } catch (e) { /* no storage */ }
        show(next);
        render();  // plots take their colours from the CSS variables
      });
    })
    .catch((e) => {
      document.querySelector("main").textContent = "Could not load the data (" + e.message + ").";
    });
})();
