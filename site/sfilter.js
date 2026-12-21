// IVS Analysis Monitor: session filter by correlator and by the AC of the first analysis ("handling AC").
// Both come from the IVS master schedule (ops.json master, eopi.json master) and apply to every page that looks at
// sessions: an excluded session gets the type "~" in each session table, which no page selects, so it drops out of
// every table, plot and status without the pages knowing about this filter. The real type stays in `type0`.
(function (root) {
  const UNK = "?";
  const SF = { UNK, corr: [], hand: [], sta: [], stations: new Map(), info: new Map(), area: { "24h": { corr: new Set(), hand: new Set() }, int: { corr: new Set(), hand: new Set() } } };

  // masters: tables {code, correlator, analysis}; the values by frequency (largest first)
  SF.init = function (masters, sessions) {  // [24h master, Intensive master], [24h sessions, Intensive sessions]
    const cc = new Map(), hh = new Map(), stAll = new Set();
    masters.forEach((M, k) => {
      if (!M || !M.code) return;
      const A = SF.area[k === 0 ? "24h" : "int"];
      M.code.forEach((code, i) => {
        const c = (M.correlator && M.correlator[i]) || "", a = (M.analysis && M.analysis[i]) || "";
        SF.info.set(code, [c, a]);
        // stations taking part: the scheduled ones that were not removed (two-letter codes of the master schedule)
        const st = new Set(String((M.stations && M.stations[i]) || "").toLowerCase().split(/\s+/).filter(Boolean));
        SF.stations.set(code, st);
        for (const x of st) stAll.add(x);
        if (c) { cc.set(c, (cc.get(c) || 0) + 1); A.corr.add(c); }
        if (a) { hh.set(a, (hh.get(a) || 0) + 1); A.hand.add(a); }
      });
    });
    const order = (m) => [...m.keys()].sort();  // alphabetical
    SF.corr = order(cc); SF.hand = order(hh);
    SF.sta = [...stAll].sort();  // two-letter codes; the page labels them with the station names
    // sessions without a master entry (new, or not yet in the schedule) form their own "?" group
    (sessions || []).forEach((S, k) => {
      if (!S || !S.code) return;
      const A = SF.area[k === 0 ? "24h" : "int"];
      for (const code of S.code) {
        const [c, a] = SF.info.get(code) || ["", ""];
        if (!c) A.corr.add(SF.UNK);
        if (!a) A.hand.add(SF.UNK);
      }
    });
    if (SF.area["24h"].corr.has(SF.UNK) || SF.area.int.corr.has(SF.UNK)) SF.corr.push(SF.UNK);
    if (SF.area["24h"].hand.has(SF.UNK) || SF.area.int.hand.has(SF.UNK)) SF.hand.push(SF.UNK);
  };

  // selection {corr: [...], hand: [...]}; the filter is off when every known value is selected
  // only the values that occur in the current area (24h sessions or Intensives, f.area) count
  // one station selected (f.sta, a two-letter code; "" = all): only the sessions it took part in
  SF.active = (f) => !!f && (!!f.sta || SF.activeChips(f));
  SF.activeChips = (f) => {
    if (!f || !Array.isArray(f.corr) || !Array.isArray(f.hand)) return false;
    const A = SF.area[f.area] || { corr: new Set(SF.corr), hand: new Set(SF.hand) };
    return [...A.corr].some((c) => !f.corr.includes(c)) || [...A.hand].some((a) => !f.hand.includes(a));
  };

  SF.keep = (code, f) => {
    const [c, a] = SF.info.get(code) || ["", ""];
    if (f.sta && !(SF.stations.get(code) || new Set()).has(f.sta)) return false;
    return f.corr.includes(c || UNK) && f.hand.includes(a || UNK);
  };

  // sets (or, when the filter is off, restores) the session types of one session table {code, type}
  SF.apply = function (S, f) {
    if (!S || !S.type || !S.code) return;
    if (!S.type0) S.type0 = S.type;
    if (!SF.active(f)) { S.type = S.type0; return; }
    S.type = S.type0.map((t, i) => (SF.keep(S.code[i], f) ? t : "~"));
  };

  SF.describe = (f) => {
    const part = (name, sel, all) => (all.some((x) => !sel.includes(x)) ? `${name} ${sel.join(", ") || "none"}` : "");
    const A = SF.area[f.area] || { corr: new Set(SF.corr), hand: new Set(SF.hand) };
    const sel = (list, set) => list.filter((x) => set.has(x));
    return [part("correlator", sel(f.corr, A.corr), [...A.corr]), part("first analysis", sel(f.hand, A.hand), [...A.hand])].filter(Boolean).join(" · ");
  };

  root.IvsSF = SF;
})(window);
