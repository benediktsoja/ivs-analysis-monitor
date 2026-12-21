// IVS Analysis Monitor: session filter by correlator and by the AC of the first analysis ("handling AC").
// Both come from the IVS master schedule (ops.json master, eopi.json master) and apply to every page that looks at
// sessions: an excluded session gets the type "~" in each session table, which no page selects, so it drops out of
// every table, plot and status without the pages knowing about this filter. The real type stays in `type0`.
(function (root) {
  const SF = { corr: [], hand: [], info: new Map() };

  // masters: tables {code, correlator, analysis}; the values by frequency (largest first)
  SF.init = function (masters) {
    const cc = new Map(), hh = new Map();
    for (const M of masters) {
      if (!M || !M.code) continue;
      M.code.forEach((code, i) => {
        const c = (M.correlator && M.correlator[i]) || "", a = (M.analysis && M.analysis[i]) || "";
        SF.info.set(code, [c, a]);
        if (c) cc.set(c, (cc.get(c) || 0) + 1);
        if (a) hh.set(a, (hh.get(a) || 0) + 1);
      });
    }
    const order = (m) => [...m].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)).map((x) => x[0]);
    SF.corr = order(cc); SF.hand = order(hh);
  };

  // selection {corr: [...], hand: [...]}; the filter is off when every known value is selected
  SF.active = (f) => !!f && Array.isArray(f.corr) && Array.isArray(f.hand) &&
    (SF.corr.some((c) => !f.corr.includes(c)) || SF.hand.some((a) => !f.hand.includes(a)));

  SF.keep = (code, f) => {
    const [c, a] = SF.info.get(code) || ["", ""];
    return f.corr.includes(c) && f.hand.includes(a);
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
    return [part("correlator", f.corr, SF.corr), part("first analysis", f.hand, SF.hand)].filter(Boolean).join(" · ");
  };

  root.IvsSF = SF;
})(window);
