// =====================================================================
// Iceland Aero Agents – Staff Portal
// GSE and vehicle register (Management → Equipment, and Maintenance)
//
// The register required by the GSE Maintenance Programme (GH-GSE-001) and
// Regulation (EU) 2025/20, Subpart ORGH.GSE: each unit's details, service
// and inspection dates, airport passes, and a maintenance log.
// Management and the Maintenance Manager (database updates 29 and 41).
// Daily checks stay on the Equipment page.
//
// N/A (database update 53): on a unit's page, the N/A button next to a
// detail – an airport pass, the odometer, the service schedule … – marks it
// as not applicable to that unit. It disappears from the form, the register
// list and the warnings. The unit's Options button lists everything and
// turns details back on, and chooses which maintenance log entry types the
// unit offers. Anything already recorded is kept.
// =====================================================================
(function () {
  "use strict";

  const TYPES = {
    acceptance: "Acceptance inspection", pre_season: "Pre-season inspection", preventive: "Preventive maintenance",
    statutory: "Statutory inspection (VER)", vehicle_inspection: "Vehicle inspection (skoðun)", defect: "Defect",
    repair: "Repair", release: "Release to service", recall: "Recall or bulletin", water_test: "Water quality test", other: "Other"
  };
  const SETS_LAST = ["acceptance", "pre_season", "preventive", "statutory"];
  const IN_SERVICE = { yes: "In service", no: "Out of service", planned: "Planned" };
  const AIRPORTS = ["BIRK", "BIKF", "BIAR"];

  // The details that can be marked N/A, as the unit's Options lists them.
  const OPTION_SETS = [
    ["Details", [
      ["serial", "Serial number and year"], ["qty", "Quantity"], ["registration", "Registration number"],
      ["ownership", "Owner or financing"], ["delivered", "Delivered or accepted date"], ["card", "Daily-check card link"]]],
    ["Service and inspection", [
      ["service", "Service schedule"], ["inspection", "Inspection due date"], ["odometer", "Odometer"],
      ["aircraft", "Suitable aircraft types"]]],
    ["Airside", [
      ["pass_birk", "Airport pass – BIRK"], ["pass_bikf", "Airport pass – BIKF"], ["pass_biar", "Airport pass – BIAR"],
      ["runway", "Runway crossing"]]]
  ];
  const OPTION_LABEL = OPTION_SETS.reduce((m, s) => { s[1].forEach((o) => { m[o[0]] = o[1]; }); return m; }, {});
  // Which form inputs belong to each option. Inputs not listed here are always shown.
  const OPTION_INPUTS = {
    serial: ["serial_no", "year_made"], qty: ["qty"], registration: ["registration_no"], ownership: ["ownership"],
    delivered: ["delivered_on"], card: ["equipment_id"],
    service: ["maintenance_provider", "service_interval_months", "last_service_on", "next_due_on"],
    inspection: ["inspection_due_on"], odometer: ["odometer_km"], aircraft: ["suitable_aircraft"],
    pass_birk: ["pass_birk"], pass_bikf: ["pass_bikf"], pass_biar: ["pass_biar"], runway: ["runway_crossing"]
  };
  function optionOf(input) { return Object.keys(OPTION_INPUTS).find((k) => OPTION_INPUTS[k].indexOf(input) !== -1) || null; }

  let filter = { kind: "all", station: "all", show: "all" };
  let openId = null;      // unit shown on its own page, or "new"
  let notice = null;

  // ------------------------------------------------------------------
  // N/A settings
  // ------------------------------------------------------------------
  function uses(u, key) { return (u.na_fields || []).indexOf(key) === -1; }
  function usesAnyPass(u) { return AIRPORTS.some((a) => uses(u, "pass_" + a.toLowerCase())); }
  function logTypesOf(u) {
    const list = Object.keys(TYPES).filter((k) => (u.na_log_types || []).indexOf(k) === -1);
    return list.length ? list : Object.keys(TYPES);
  }

  // ------------------------------------------------------------------
  // Dates and status
  // ------------------------------------------------------------------
  function today() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function plusDays(n) { return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); }
  function addMonths(iso, m) {
    const d = new Date(iso + "T12:00:00Z"); const day = d.getUTCDate();
    d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + m);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last)); return d.toISOString().slice(0, 10);
  }
  function fmt(iso) { if (!iso) return "–"; const [y, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}/${y}`; }

  // When the next service is due: the date recorded, or last service + interval.
  function serviceDue(u) {
    if (!uses(u, "service")) return null;
    if (u.next_due_on) return u.next_due_on;
    if (u.last_service_on && u.service_interval_months) return addMonths(u.last_service_on, u.service_interval_months);
    return null;
  }
  function inspectionDue(u) { return uses(u, "inspection") ? u.inspection_due_on : null; }
  function passes(u) {
    return AIRPORTS.map((a) => [a, u["pass_" + a.toLowerCase()]]).filter((p) => p[1] && uses(u, "pass_" + p[0].toLowerCase()));
  }
  function issues(u) {
    if (u.removed_on || u.in_service === "planned") return [];
    const out = []; const t = today(), soon = plusDays(30);
    const check = (date, what) => {
      if (!date) return;
      if (date < t) out.push({ level: "bad", text: `${what} overdue since ${fmt(date)}` });
      else if (date <= soon) out.push({ level: "warn", text: `${what} due ${fmt(date)}` });
    };
    check(serviceDue(u), "Service");
    check(inspectionDue(u), u.kind === "vehicle" ? "Vehicle inspection" : "Inspection");
    passes(u).forEach(([st, d]) => {
      if (d < t) out.push({ level: "bad", text: `${st} airport pass expired ${fmt(d)}` });
      else if (d <= soon) out.push({ level: "warn", text: `${st} airport pass expires ${fmt(d)}` });
    });
    if (u.in_service === "no") out.push({ level: "warn", text: "Out of service" });
    return out;
  }
  function status(u) {
    if (u.removed_on) return ["Removed", "chip-none"];
    if (u.in_service === "planned") return ["Planned", "chip-none"];
    const is = issues(u);
    if (is.some((i) => i.level === "bad")) return ["Action needed", "chip-sev-high"];
    if (is.length) return [u.in_service === "no" && is.length === 1 ? "Out of service" : "Due soon", "chip-status-new"];
    const tracks = uses(u, "service") || uses(u, "inspection") || usesAnyPass(u);
    if (tracks && !serviceDue(u) && !inspectionDue(u) && !passes(u).length) return ["No dates recorded", "chip-none"];
    return ["OK", "chip-pass"];
  }

  // Short lines for Home and the Management overview.
  async function attention(db) {
    const res = await db.from("fleet_units").select("*").is("removed_on", null);
    if (res.error) return [];
    const units = res.data || [];
    const t = today();
    const svc = units.filter((u) => u.in_service === "yes" && serviceDue(u) && serviceDue(u) < t).length;
    const insp = units.filter((u) => u.in_service === "yes" && inspectionDue(u) && inspectionDue(u) < t).length;
    const pass = units.filter((u) => u.in_service === "yes" && passes(u).some((p) => p[1] < t)).length;
    const out = [];
    if (svc) out.push(`${svc} ${svc === 1 ? "unit is" : "units are"} overdue for service`);
    if (insp) out.push(`${insp} ${insp === 1 ? "vehicle or unit is" : "vehicles or units are"} overdue for inspection`);
    if (pass) out.push(`${pass} ${pass === 1 ? "unit has" : "units have"} an expired airport pass`);
    // GSE Maintenance Programme §8: recalls and service bulletins checked at least every quarter.
    if (units.length) {
      const since = new Date(Date.now() - 92 * 86400000).toISOString().slice(0, 10);
      const rc = await db.from("fleet_log").select("id").eq("entry_type", "recall").gte("done_on", since).limit(1);
      if (!rc.error && !(rc.data || []).length) out.push("Quarterly check for recalls and service bulletins is due – log it as “Recall or bulletin” in the register");
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Register list
  // ------------------------------------------------------------------
  async function view(ctx, main, rerender) {
    const { h } = ctx;
    if (openId !== null) return detail(ctx, main, rerender);
    const res = await ctx.db.from("fleet_units").select("*").order("kind").order("ref");
    if (res.error) return h("section", { class: "panel" }, h("p", { class: "empty" }, "The equipment register isn’t set up yet (database update 29)."));
    const all = res.data || [];
    const active = all.filter((u) => !u.removed_on);
    const removed = all.filter((u) => u.removed_on);
    const stations = Array.from(new Set(active.map((u) => u.station).filter(Boolean))).sort();
    const shown = active.filter((u) =>
      (filter.kind === "all" || u.kind === filter.kind) &&
      (filter.station === "all" || u.station === filter.station || String(u.station || "").split("/").indexOf(filter.station) !== -1) &&
      (filter.show === "all" ||
        (filter.show === "attention" && issues(u).length) ||
        (filter.show === "out" && u.in_service === "no") ||
        (filter.show === "planned" && u.in_service === "planned")));
    shown.sort((a, b) => rank(a) - rank(b) || a.ref.localeCompare(b.ref));

    const n = notice; notice = null;
    const bad = active.filter((u) => issues(u).some((i) => i.level === "bad")).length;
    const warn = active.filter((u) => !issues(u).some((i) => i.level === "bad") && issues(u).length).length;
    const sel = (id, label, value, options, key) => h("div", { class: "field" }, h("label", { for: id }, label),
      h("select", { id: id, onchange: function (e) { filter[key] = e.target.value; rerender(); } },
        options.map(([v, t]) => h("option", { value: v, selected: v === value }, t))));

    // Only show the columns that the units on screen actually use.
    const showDue = shown.some((u) => uses(u, "service") || uses(u, "inspection"));
    const showPass = shown.some((u) => usesAnyPass(u));

    return h("div", { class: "fleet-view" },
      n ? h("p", { class: n.isError ? "notice is-error" : "notice" }, n.text) : null,
      h("div", { class: "stat-grid" },
        stat(h, bad, "Need action now", bad ? "is-bad" : ""),
        stat(h, warn, "Due within 30 days or out of service", warn ? "is-warn" : ""),
        stat(h, active.filter((u) => u.kind === "gse").length, "GSE units", ""),
        stat(h, active.filter((u) => u.kind === "vehicle").length, "Vehicles", "")),
      h("section", { class: "panel" },
        h("p", { class: "fineprint" }, "The register required by the GSE Maintenance Programme (GH-GSE-001). Next service is the date recorded, or last service plus the service interval. Daily checks and levels stay on the Equipment page, car servicing in the Car Maintenance Tracker."),
        h("div", { class: "form-grid filters" },
          sel("fl-kind", "Type", filter.kind, [["all", "GSE and vehicles"], ["gse", "GSE"], ["vehicle", "Vehicles"]], "kind"),
          sel("fl-st", "Station", filter.station, [["all", "All"]].concat(stations.map((s) => [s, s])), "station"),
          sel("fl-show", "Show", filter.show, [["all", "All"], ["attention", "Needs attention"], ["out", "Out of service"], ["planned", "Planned"]], "show")),
        h("div", { class: "row" },
          h("button", { class: "btn", type: "button", onclick: function () { openId = "new"; rerender(); } }, "Add unit"),
          h("button", { class: "btn btn-quiet", type: "button", onclick: function () { exportCsv(active); } }, "Export CSV")),
        shown.length
          ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table fleet-table" },
              h("thead", null, h("tr", null, h("th", null, "Ref"), h("th", null, "Unit"), h("th", null, "Station"),
                showDue ? h("th", null, "Next service or inspection") : null, showPass ? h("th", null, "Airport pass") : null, h("th", null, "Status"))),
              h("tbody", null, shown.map((u) => {
                const st = status(u); const is = issues(u);
                const due = [serviceDue(u) ? "Service " + fmt(serviceDue(u)) : null, inspectionDue(u) ? "Inspection " + fmt(inspectionDue(u)) : null].filter(Boolean);
                const ps = passes(u);
                const sub = u.kind === "vehicle" ? (uses(u, "serial") && u.year_made ? String(u.year_made) : "") : [u.make_model, uses(u, "qty") && u.qty > 1 ? "× " + u.qty : null].filter(Boolean).join(" ");
                const usesDue = uses(u, "service") || uses(u, "inspection");
                return h("tr", { class: "is-clickable", onclick: function () { openId = u.id; rerender(); } },
                  h("td", null, h("b", null, u.ref)),
                  h("td", null, u.kind === "vehicle" ? (u.make_model || "Vehicle") : u.item_type, sub ? h("span", { class: "sub" }, sub) : null),
                  h("td", null, u.station || "–"),
                  showDue ? h("td", { class: usesDue ? null : "is-na" }, usesDue ? (due.length ? due.join(" · ") : "–") : "") : null,
                  showPass ? h("td", { class: usesAnyPass(u) ? null : "is-na" }, !usesAnyPass(u) ? "" : ps.length ? ps.map((p) => `${p[0]} ${fmt(p[1])}`).join(" · ") : (u.pass_note ? h("span", { class: "sub" }, u.pass_note) : "–")) : null,
                  h("td", null, h("span", { class: "chip " + st[1] }, st[0]), is.length ? h("span", { class: "sub" }, is.map((i) => i.text).join(" · ")) : null));
              }))))
          : h("p", { class: "empty" }, "Nothing matches these filters.")),
      removed.length
        ? h("details", { class: "panel" },
            h("summary", null, `Removed from service (${removed.length})`),
            h("p", { class: "fineprint" }, "Records are kept at least 24 months after a unit leaves service (ORGH.DOC.105)."),
            h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table" },
              h("thead", null, h("tr", null, h("th", null, "Ref"), h("th", null, "Unit"), h("th", null, "Removed"), h("th", null, "Reason"), h("th", null, "Keep records until"))),
              h("tbody", null, removed.map((u) => h("tr", { class: "is-clickable", onclick: function () { openId = u.id; rerender(); } },
                h("td", null, u.ref), h("td", null, [u.item_type, u.make_model].filter(Boolean).join(" – ")), h("td", null, fmt(u.removed_on)),
                h("td", null, u.removed_reason || "–"), h("td", null, fmt(addMonths(u.removed_on, 24)))))))))
        : null);
  }
  function rank(u) {
    const s = status(u)[0];
    return s === "Action needed" ? 0 : s === "Due soon" || s === "Out of service" ? 1 : s === "No dates recorded" ? 2 : s === "OK" ? 3 : 4;
  }
  function stat(h, n, label, cls) {
    return h("div", { class: "stat " + cls }, h("span", { class: "stat-n" }, String(n)), h("span", { class: "stat-label" }, label));
  }

  // ------------------------------------------------------------------
  // One unit: details, N/A options, status and maintenance log
  // ------------------------------------------------------------------
  async function detail(ctx, main, rerender) {
    const { h, db } = ctx;
    const isNew = openId === "new";
    let u = { kind: "gse", qty: 1, in_service: "yes", na_fields: [], na_log_types: [] };
    let log = [];
    if (!isNew) {
      const r = await db.from("fleet_units").select("*").eq("id", openId).single();
      if (r.error) { openId = null; notice = { text: r.error.message, isError: true }; return view(ctx, main, rerender); }
      u = r.data;
      const lr = await db.from("fleet_log").select("*").eq("unit_id", u.id).order("done_on", { ascending: false }).order("id", { ascending: false });
      log = lr.data || [];
    }
    const [eq, others] = await Promise.all([
      db.from("equipment").select("id, name, station_code").order("station_code").order("name"),
      db.from("fleet_units").select("*").is("removed_on", null).order("ref")
    ]);
    const cards = eq.data || [];
    // N/A needs database update 53. Before it, every detail shows and there are no N/A buttons.
    const naReady = isNew ? (others.data || []).some((x) => "na_fields" in x) : "na_fields" in u;
    const naF = new Set(u.na_fields || []);
    const naT = new Set(u.na_log_types || []);
    const live = { na_fields: [], na_log_types: [] };          // the unit as the form now stands, for uses()
    const syncLive = function () { live.na_fields = Array.from(naF); live.na_log_types = Array.from(naT); };
    syncLive();
    const back = function () { openId = null; rerender(); };
    const n = notice; notice = null;

    // --- form fields
    const inp = (key, type, attrs) => h("input", Object.assign({ id: "fu-" + key, type: type || "text", value: u[key] == null ? "" : String(u[key]) }, attrs || {}));
    const f = {
      ref: inp("ref", "text", { required: true }), item_type: inp("item_type", "text", { required: true }), make_model: inp("make_model"),
      station: inp("station", "text", { placeholder: "e.g. BIRK or BIRK/BIKF" }), qty: inp("qty", "number", { min: 1 }),
      serial_no: inp("serial_no"), year_made: inp("year_made", "number"), registration_no: inp("registration_no"),
      condition: inp("condition"), ownership: inp("ownership"), suitable_aircraft: inp("suitable_aircraft"), maintenance_provider: inp("maintenance_provider"),
      delivered_on: inp("delivered_on", "date"), last_service_on: inp("last_service_on", "date"), service_interval_months: inp("service_interval_months", "number", { min: 1 }),
      next_due_on: inp("next_due_on", "date"), inspection_due_on: inp("inspection_due_on", "date"), odometer_km: inp("odometer_km", "number", { min: 0 }),
      pass_birk: inp("pass_birk", "date"), pass_bikf: inp("pass_bikf", "date"), pass_biar: inp("pass_biar", "date"),
      pass_note: inp("pass_note"), runway_crossing: inp("runway_crossing"),
      remarks: h("textarea", { id: "fu-remarks", rows: 3 }, u.remarks || "")
    };
    f.kind = h("select", { id: "fu-kind" }, [["gse", "GSE"], ["vehicle", "Vehicle"]].map(([v, t]) => h("option", { value: v, selected: u.kind === v }, t)));
    f.in_service = h("select", { id: "fu-in" }, Object.keys(IN_SERVICE).map((k) => h("option", { value: k, selected: u.in_service === k }, IN_SERVICE[k])));
    f.equipment_id = h("select", { id: "fu-eq" }, [h("option", { value: "" }, "Not linked")].concat(cards.map((c) => h("option", { value: c.id, selected: String(u.equipment_id) === String(c.id) }, `${c.station_code} – ${c.name}`))));

    const msg = h("p", { class: "status", role: "status" });
    const optMsg = h("p", { class: "status", role: "status" });

    // Each field remembers its input, so N/A can hide it. Optional fields get an N/A button.
    const wraps = {};
    const field = (key, label, hint, wide) => {
      const opt = naReady ? optionOf(key) : null;
      const na = opt ? h("button", { class: "na-btn", type: "button", title: `${OPTION_LABEL[opt]} doesn’t apply to this unit`, "aria-label": `Mark ${OPTION_LABEL[opt]} as not applicable` }, "N/A") : null;
      if (na) na.addEventListener("click", function () { setNa(opt, true); });
      const w = h("div", { class: "field" + (wide ? " field-wide" : "") },
        na ? h("div", { class: "field-top" }, h("label", { for: f[key].id }, label), na) : h("label", { for: f[key].id }, label),
        f[key], hint ? h("span", { class: "hint" }, hint) : null);
      wraps[key] = w; return w;
    };
    const sections = [];
    const section = function (title, fieldEls) {
      const head = h("h2", null, title);
      const grid = h("div", { class: "form-grid" }, fieldEls);
      sections.push({ head: head, grid: grid, fields: fieldEls });
      return [head, grid];
    };

    // --- Options: every detail with a switch, to turn N/A details back on
    const optBtn = h("button", { class: "btn btn-quiet btn-small opt-btn", type: "button", "aria-expanded": "false" });
    const naLine = h("p", { class: "fineprint na-line" });
    const toggles = {};
    const toggle = function (id, label, on, onchange) {
      const box = h("input", { type: "checkbox", id: id, checked: on });
      box.addEventListener("change", function () { onchange(box.checked); });
      toggles[id] = box;
      return h("label", { class: "opt-toggle", for: id }, box, h("span", { class: "sw", "aria-hidden": "true" }), h("span", null, label));
    };
    const copyPick = h("select", { id: "fu-copy", "aria-label": "Copy N/A settings from another unit" },
      [h("option", { value: "" }, "Copy settings from another unit…")].concat((others.data || [])
        .filter((x) => String(x.id) !== String(u.id) && "na_fields" in x)
        .map((x) => h("option", { value: x.id }, `${x.ref} – ${x.kind === "vehicle" ? (x.make_model || "Vehicle") : x.item_type}`))));
    copyPick.addEventListener("change", function () {
      const src = (others.data || []).find((x) => String(x.id) === copyPick.value);
      if (!src) return;
      naF.clear(); (src.na_fields || []).forEach((k) => naF.add(k));
      naT.clear(); (src.na_log_types || []).forEach((k) => naT.add(k));
      copyPick.value = "";
      refresh(); persist(`Settings copied from ${src.ref}.`);
    });
    const optPanel = h("section", { class: "panel opt-panel", hidden: true },
      h("div", { class: "opt-panel-head" },
        h("h2", null, "Options"),
        h("button", { class: "btn btn-quiet btn-small", type: "button", onclick: function () { showOptions(false); } }, "Done")),
      h("p", { class: "fineprint" }, "Switch off what doesn’t apply to this unit. It disappears from the form, the register and the warnings. Anything already recorded is kept and comes back when you switch it on."),
      OPTION_SETS.map(([title, opts]) => h("fieldset", { class: "opt-set" },
        h("legend", null, title),
        h("div", { class: "opt-toggles" }, opts.map(([key, label]) =>
          toggle("fo-" + key, label, !naF.has(key), function (on) { setNa(key, !on); }))))),
      h("fieldset", { class: "opt-set" },
        h("legend", null, "Maintenance log entries"),
        h("div", { class: "opt-toggles" }, Object.keys(TYPES).map((key) =>
          toggle("fo-log-" + key, TYPES[key], !naT.has(key), function (on) {
            if (!on && Object.keys(TYPES).filter((k) => !naT.has(k)).length <= 1) {
              toggles["fo-log-" + key].checked = true; ctx.setStatus(optMsg, "Keep at least one entry type.", true); return;
            }
            if (on) naT.delete(key); else naT.add(key);
            refresh(); persist(`${TYPES[key]} ${on ? "on" : "off"} in the log.`);
          })))),
      h("div", { class: "row opt-copy" }, copyPick),
      optMsg);
    const showOptions = function (open) {
      optPanel.hidden = !open; optBtn.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) optPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    optBtn.addEventListener("click", function () { showOptions(optPanel.hidden); });

    // Save the N/A lists straight away on a unit that exists. A new unit saves them with the rest.
    const persist = async function (what) {
      syncLive();
      if (isNew) { ctx.setStatus(optMsg, what + " Saved when you add the unit."); return; }
      const { error } = await db.from("fleet_units").update({ na_fields: live.na_fields, na_log_types: live.na_log_types }).eq("id", u.id);
      if (error) { ctx.setStatus(optMsg, error.message, true); ctx.setStatus(msg, error.message, true); return; }
      u.na_fields = live.na_fields; u.na_log_types = live.na_log_types;
      ctx.setStatus(optMsg, "Saved. " + what);
    };
    const setNa = function (key, off) {
      if (off) naF.add(key); else naF.delete(key);
      refresh();
      const text = `${OPTION_LABEL[key]} ${off ? "marked N/A" : "switched back on"}.`;
      persist(text).then(function () { if (off && optPanel.hidden && !optMsg.classList.contains("is-error")) ctx.setStatus(msg, text + " Turn it back on in Options."); });
    };

    // Show and hide fields, sections, the Options count and the log entry types to match.
    const isOn = (k) => !naF.has(k);
    const inputOn = function (input) {
      if (input === "pass_note") return AIRPORTS.some((a) => isOn("pass_" + a.toLowerCase()));
      const opt = optionOf(input);
      return !opt || isOn(opt);
    };
    let refreshLog = function () {};
    const refresh = function () {
      syncLive();
      Object.keys(wraps).forEach((k) => { wraps[k].hidden = !inputOn(k); });
      sections.forEach((s) => { const any = s.fields.some((el) => !el.hidden); s.head.hidden = !any; s.grid.hidden = !any; });
      Object.keys(OPTION_LABEL).forEach((k) => { if (toggles["fo-" + k]) toggles["fo-" + k].checked = isOn(k); });
      Object.keys(TYPES).forEach((k) => { if (toggles["fo-log-" + k]) toggles["fo-log-" + k].checked = !naT.has(k); });
      const off = Object.keys(OPTION_LABEL).filter((k) => naF.has(k));
      optBtn.textContent = off.length ? `Options · ${off.length} N/A` : "Options";
      naLine.replaceChildren();
      if (off.length) naLine.append("N/A for this unit: " + off.map((k) => OPTION_LABEL[k]).join(", ") + ". ",
        h("button", { class: "link-btn", type: "button", onclick: function () { showOptions(true); } }, "Change"));
      naLine.hidden = !off.length;
      refreshLog();
    };

    const collect = function () {
      const v = {};
      const on = (k) => !wraps[k] || !wraps[k].hidden;
      ["ref", "item_type", "make_model", "station", "serial_no", "registration_no", "condition", "ownership", "suitable_aircraft", "maintenance_provider", "pass_note", "runway_crossing"].forEach((k) => { if (on(k)) v[k] = f[k].value.trim() || null; });
      ["qty", "year_made", "service_interval_months", "odometer_km"].forEach((k) => { if (on(k)) v[k] = f[k].value === "" ? null : parseInt(f[k].value, 10); });
      ["delivered_on", "last_service_on", "next_due_on", "inspection_due_on", "pass_birk", "pass_bikf", "pass_biar"].forEach((k) => { if (on(k)) v[k] = f[k].value || null; });
      v.remarks = f.remarks.value.trim() || null;
      v.kind = f.kind.value; v.in_service = f.in_service.value;
      if (on("equipment_id")) v.equipment_id = f.equipment_id.value ? parseInt(f.equipment_id.value, 10) : null;
      if ("qty" in v && !v.qty) v.qty = 1;
      if (naReady) { syncLive(); v.na_fields = live.na_fields; v.na_log_types = live.na_log_types; }
      return v;
    };
    const save = async function (e) {
      e.preventDefault();
      const v = collect();
      if (!v.ref || !v.item_type) { ctx.setStatus(msg, "Enter the reference and what the unit is.", true); return; }
      const res = isNew ? await db.from("fleet_units").insert(v).select("id").single() : await db.from("fleet_units").update(v).eq("id", u.id);
      if (res.error) { ctx.setStatus(msg, /duplicate|unique/i.test(res.error.message) ? "That reference is already used." : res.error.message, true); return; }
      await ctx.logEvent(isNew ? "fleet_unit_added" : "fleet_unit_updated", { ref: v.ref });
      notice = { text: `${v.ref} saved.` };
      if (isNew) openId = res.data.id;
      rerender();
    };
    const removeUnit = async function () {
      const why = prompt(`Remove ${u.ref} from service? Give the reason (for example sold, scrapped, returned to lessor). Its records are kept.`);
      if (!why || !why.trim()) return;
      const { error } = await db.from("fleet_units").update({ removed_on: today(), removed_reason: why.trim(), in_service: "no" }).eq("id", u.id);
      if (error) { ctx.setStatus(msg, error.message, true); return; }
      await ctx.logEvent("fleet_unit_removed", { ref: u.ref, reason: why.trim() });
      notice = { text: `${u.ref} removed from service. Its records are kept.` }; openId = null; rerender();
    };
    const restoreUnit = async function () {
      if (!confirm(`Return ${u.ref} to the register?`)) return;
      const { error } = await db.from("fleet_units").update({ removed_on: null, removed_reason: null, in_service: "yes" }).eq("id", u.id);
      if (error) { ctx.setStatus(msg, error.message, true); return; }
      notice = { text: `${u.ref} is back in the register.` }; rerender();
    };

    // --- maintenance log
    const lf = {
      done_on: h("input", { id: "fl-date", type: "date", value: today(), max: today(), required: true }),
      entry_type: h("select", { id: "fl-type" }),
      work_done: h("input", { id: "fl-work", type: "text", placeholder: "What was done or found", required: true }),
      done_by: h("input", { id: "fl-by", type: "text", placeholder: "Workshop or person" }),
      evidence: h("input", { id: "fl-ev", type: "text", placeholder: "Work order or report number" }),
      released_by: h("input", { id: "fl-rel", type: "text", placeholder: "Name" }),
      released_on: h("input", { id: "fl-reld", type: "date", max: today() }),
      next_insp: h("input", { id: "fl-next", type: "date" }),
      next_svc: h("input", { id: "fl-nextsvc", type: "date" })
    };
    const tracksService = () => isOn("service");
    const setLast = h("input", { type: "checkbox", id: "fl-setlast", checked: true });
    const setLastRow = h("label", { class: "choice" }, setLast, h("span", null, "Make this the last service date"));
    const nextRow = h("div", { class: "field" }, h("label", { for: "fl-next" }, u.kind === "vehicle" ? "Next vehicle inspection due" : "Next inspection due"), lf.next_insp);
    const nextSvcRow = h("div", { class: "field" }, h("label", { for: "fl-nextsvc" }, "Next service due"), lf.next_svc,
      h("span", { class: "hint" }, u.service_interval_months ? `Leave empty to calculate it from the ${u.service_interval_months}-month interval` : "Required: this unit has no service interval set"));
    const syncType = function () {
      const sets = tracksService() && SETS_LAST.indexOf(lf.entry_type.value) !== -1;
      setLastRow.hidden = !sets;
      nextSvcRow.hidden = !sets || !setLast.checked;
      nextRow.hidden = !isOn("inspection") || (lf.entry_type.value !== "vehicle_inspection" && lf.entry_type.value !== "statutory");
    };
    refreshLog = function () {
      const types = logTypesOf(live);
      const was = lf.entry_type.value;
      lf.entry_type.replaceChildren.apply(lf.entry_type, types.map((k) => h("option", { value: k }, TYPES[k])));
      const firstOf = (list) => list.find((k) => types.indexOf(k) !== -1);
      lf.entry_type.value = types.indexOf(was) !== -1 ? was : (u.kind === "vehicle" ? firstOf(["vehicle_inspection"]) : null) || firstOf(["preventive"]) || types[0];
      syncType();
    };
    setLast.addEventListener("change", syncType);
    lf.entry_type.addEventListener("change", syncType);
    const lmsg = h("p", { class: "status", role: "status" });
    const addLog = async function (e) {
      e.preventDefault();
      if (!lf.work_done.value.trim()) { ctx.setStatus(lmsg, "Describe what was done or found.", true); return; }
      const settingLast = tracksService() && SETS_LAST.indexOf(lf.entry_type.value) !== -1 && setLast.checked;
      if (settingLast && !u.service_interval_months && !lf.next_svc.value) {
        ctx.setStatus(lmsg, "Enter when the next service is due, or set the service interval on this unit first.", true); return;
      }
      const row = { unit_id: u.id, done_on: lf.done_on.value, entry_type: lf.entry_type.value, work_done: lf.work_done.value.trim(),
        done_by: lf.done_by.value.trim() || null, evidence: lf.evidence.value.trim() || null,
        released_by: lf.released_by.value.trim() || null, released_on: lf.released_on.value || null };
      const { error } = await db.from("fleet_log").insert(row);
      if (error) { ctx.setStatus(lmsg, error.message, true); return; }
      const upd = {};
      if (settingLast) { upd.last_service_on = row.done_on; upd.next_due_on = lf.next_svc.value || null; }
      if ((row.entry_type === "vehicle_inspection" || row.entry_type === "statutory") && !nextRow.hidden && lf.next_insp.value) upd.inspection_due_on = lf.next_insp.value;
      if (row.entry_type === "defect") upd.in_service = "no";
      if (row.entry_type === "release") upd.in_service = "yes";
      if (Object.keys(upd).length) await db.from("fleet_units").update(upd).eq("id", u.id);
      await ctx.logEvent("fleet_log_added", { ref: u.ref, type: row.entry_type });
      notice = { text: "Logged." + (upd.in_service === "no" ? ` ${u.ref} is now out of service until released.` : upd.in_service === "yes" ? ` ${u.ref} is back in service.` : "") };
      rerender();
    };
    const delLog = async function (l) {
      if (!confirm("Delete this log entry? Only delete entries made by mistake.")) return;
      const { error } = await db.from("fleet_log").delete().eq("id", l.id);
      notice = error ? { text: error.message, isError: true } : { text: "Entry deleted." }; rerender();
    };

    const st = isNew ? null : status(u);
    const is = isNew ? [] : issues(u);
    const form = h("form", { class: "panel", onsubmit: save },
      section("Details", [
        field("ref", "Reference", "G-number for GSE, the plate for vehicles"), field("kind", "Type"), field("item_type", "What it is", "e.g. GPU, Tow tractor, Vehicle"),
        field("make_model", "Make and model"), field("station", "Station"), field("qty", "Quantity"),
        field("serial_no", "Serial number"), field("year_made", "Year"), field("registration_no", "Registration no."),
        field("condition", "Condition"), field("ownership", "Owner or financing"), field("in_service", "In service?"),
        field("delivered_on", "Delivered or accepted"), field("equipment_id", "Equipment card", "Link to its card on the Equipment page. Out of service then stays the same on both")]),
      section("Service and inspection", [
        field("maintenance_provider", "Maintenance provider"), field("service_interval_months", "Service interval (months)", "From the manufacturer’s manual"),
        field("last_service_on", "Last service"), field("next_due_on", "Next service due (if set)", "Leave empty to calculate from the interval"),
        field("inspection_due_on", "Next inspection due", "Vehicle skoðun, or statutory inspection"),
        field("odometer_km", "Odometer (km)"), field("suitable_aircraft", "Suitable aircraft types", null, true)]),
      section("Airside", [
        field("pass_birk", "Airport pass expires – BIRK"), field("pass_bikf", "Airport pass expires – BIKF"), field("pass_biar", "Airport pass expires – BIAR"),
        field("pass_note", "Pass notes", "e.g. renewal applied for", true), field("runway_crossing", "Runway crossing (BIRK)")]),
      h("div", { class: "field field-wide" }, h("label", { for: "fu-remarks" }, "Remarks"), f.remarks),
      naReady ? naLine : null,
      h("div", { class: "row" },
        h("button", { class: "btn", type: "submit" }, isNew ? "Add unit" : "Save"),
        !isNew && !u.removed_on ? h("button", { class: "btn btn-quiet", type: "button", onclick: removeUnit }, "Remove from service") : null,
        !isNew && u.removed_on ? h("button", { class: "btn btn-quiet", type: "button", onclick: restoreUnit }, "Return to the register") : null),
      msg,
      !isNew && u.updated_by_name ? h("p", { class: "fineprint" }, `Last changed by ${u.updated_by_name}, ${fmt(String(u.updated_at).slice(0, 10))}.`) : null);
    refresh();

    return h("div", { class: "fleet-view" },
      h("a", { class: "back-link", href: "#/management", onclick: function (e) { e.preventDefault(); back(); } }, "Equipment register"),
      n ? h("p", { class: n.isError ? "notice is-error" : "notice" }, n.text) : null,
      h("div", { class: "unit-head" },
        h("p", { class: "briefing-kicker" }, isNew ? "New unit" : [u.ref, u.kind === "vehicle" ? "Vehicle" : "GSE", u.station].filter(Boolean).join(" · ")),
        h("h2", { class: "unit-title" }, isNew ? "Add unit" : (u.kind === "vehicle" ? (u.make_model || u.ref) : u.item_type)),
        h("div", { class: "unit-actions" },
          st ? h("span", { class: "chip " + st[1] }, st[0]) : null,
          u.removed_on ? h("span", null, ` Removed ${fmt(u.removed_on)}: ${u.removed_reason || ""}`) : null,
          naReady ? optBtn : null)),
      is.length ? h("section", { class: "panel panel-attention" }, h("ul", { class: "attention-list" }, is.map((i) => h("li", null, i.text)))) : null,
      naReady ? optPanel : null,
      form,
      isNew ? null : h("section", { class: "panel" },
        h("h2", null, "Maintenance log"),
        h("p", { class: "fineprint" }, u.kind === "vehicle"
          ? "Record vehicle inspections here. Routine car servicing is kept in the Car Maintenance Tracker."
          : "Inspections, maintenance, defects, repairs and releases to service, with evidence. A defect takes the unit out of service until a release is logged."),
        log.length
          ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table" },
              h("thead", null, h("tr", null, h("th", null, "Date"), h("th", null, "Type"), h("th", null, "Work done"), h("th", null, "By"), h("th", null, "Evidence"), h("th", null, "Released"), h("th", null, ""))),
              h("tbody", null, log.map((l) => h("tr", null,
                h("td", null, fmt(l.done_on)), h("td", null, TYPES[l.entry_type] || l.entry_type), h("td", null, l.work_done),
                h("td", null, l.done_by || "–", l.created_by_name ? h("span", { class: "sub" }, "Logged by " + l.created_by_name) : null),
                h("td", null, l.evidence || "–"),
                h("td", null, l.released_by ? `${l.released_by}${l.released_on ? ", " + fmt(l.released_on) : ""}` : "–"),
                h("td", null, h("button", { class: "btn btn-quiet btn-small", type: "button", onclick: function () { delLog(l); } }, "Delete")))))))
          : h("p", { class: "empty" }, "Nothing logged yet."),
        h("form", { class: "log-form", onsubmit: addLog },
          h("h3", null, "Add an entry"),
          h("div", { class: "form-grid" },
            h("div", { class: "field" }, h("label", { for: "fl-date" }, "Date"), lf.done_on),
            h("div", { class: "field" }, h("label", { for: "fl-type" }, "Type"), lf.entry_type),
            h("div", { class: "field" }, h("label", { for: "fl-by" }, "Done by"), lf.done_by),
            h("div", { class: "field field-wide" }, h("label", { for: "fl-work" }, "Work done or defect found"), lf.work_done),
            h("div", { class: "field" }, h("label", { for: "fl-ev" }, "Evidence"), lf.evidence),
            h("div", { class: "field" }, h("label", { for: "fl-rel" }, "Released to service by"), lf.released_by),
            h("div", { class: "field" }, h("label", { for: "fl-reld" }, "Release date"), lf.released_on),
            nextRow,
            nextSvcRow),
          setLastRow,
          h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Add to log")),
          lmsg)));
  }

  // ------------------------------------------------------------------
  // Export (every column, so nothing recorded is lost)
  // ------------------------------------------------------------------
  function exportCsv(units) {
    const cols = [["Ref", "ref"], ["Type", "kind"], ["Station", "station"], ["What it is", "item_type"], ["Make and model", "make_model"], ["Qty", "qty"],
      ["Serial", "serial_no"], ["Year", "year_made"], ["Registration", "registration_no"], ["Condition", "condition"], ["Owner or financing", "ownership"],
      ["Last service", "last_service_on"], ["Interval (months)", "service_interval_months"], ["Next service", null], ["Next inspection", "inspection_due_on"],
      ["Odometer", "odometer_km"], ["Pass BIRK", "pass_birk"], ["Pass BIKF", "pass_bikf"], ["Pass BIAR", "pass_biar"], ["Pass notes", "pass_note"],
      ["Runway crossing", "runway_crossing"], ["In service", "in_service"], ["Status", null], ["N/A", null], ["Remarks", "remarks"]];
    const esc = (v) => { const s = v == null ? "" : String(v); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const cell = (u, c) => c[0] === "Next service" ? serviceDue(u)
      : c[0] === "N/A" ? (u.na_fields || []).map((k) => OPTION_LABEL[k] || k).join(" · ")
      : c[0] === "Status" ? status(u)[0] + (issues(u).length ? " – " + issues(u).map((i) => i.text).join(" · ") : "")
      : u[c[1]];
    const lines = [cols.map((c) => c[0]).join(",")].concat(units.map((u) => cols.map((c) => esc(cell(u, c))).join(",")));
    const blob = new Blob(["﻿" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `IAA_GSE_and_vehicle_register_${today()}.csv`;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function reset() { openId = null; }

  window.IAAFleet = { view: view, attention: attention, issues: issues, serviceDue: serviceDue, reset: reset };
})();
