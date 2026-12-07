/* Iceland Aero Agents – Staff Portal
   Time clock (replaces Tímon): clock in and out on the Home page, lunches
   (recorded and counted, not deducted), My hours, and for management the
   Team view with corrections and the monthly Excel export.
   Worked time = clock-out − clock-in. Up to 12 hours on a shift is the
   shift, anything beyond 12 hours is additional hours.
   The phone's location is checked at clock-in and clock-out only. Only the
   result is saved (which airport, or how far away) – never coordinates.
   Needs database update 44. */
(function () {
  "use strict";

  // General airport areas that are accepted (centre of each airport, radius in km).
  const AIRPORTS = [
    { code: "BIRK", name: "Reykjavík Airport", lat: 64.1300, lon: -21.9406, km: 2.5 },
    { code: "BIKF", name: "Keflavík Airport", lat: 63.9850, lon: -22.6056, km: 4 },
    { code: "BIAR", name: "Akureyri Airport", lat: 65.6600, lon: -18.0728, km: 2.5 }
  ];
  const SHIFT_MIN = 12 * 60;           // minutes in a full shift
  const LUNCH_PROMPT_AFTER = 6 * 60;   // ask about lunch at clock-out after this many minutes
  const FORGOT_AFTER = 13 * 60;        // management are told after this many minutes on the clock
  const REVIEW_EXTRA_MIN = 15;         // shifts this many minutes over 12 h are listed in To review
  const TZ = "Atlantic/Reykjavik";

  let month = null;      // "2026-11"
  let teamOpen = {};     // person id → expanded in the Team view
  let tick = null;
  let myView = null, myWeek = null;                 // staff: "week" (Timeline) or "month" (Calendar)
  let teamWeek = null, teamDay = null, teamStation = "All", personView = "week", personWeek = null;
  const stillWorking = new Set();                    // "Still working" pressed in To review (this visit)

  // ---------- small helpers ----------
  const pad = (n) => String(n).padStart(2, "0");
  function hm(min) {
    if (min === null || min === undefined) return "–";
    const m = Math.max(0, Math.round(min));
    const hh = Math.floor(m / 60), mm = m % 60;
    return hh ? `${hh} h${mm ? " " + mm + " min" : ""}` : `${mm} min`;
  }
  const dec = (min) => Math.round((min || 0) / 60 * 100) / 100;   // 12.5 for the export
  function clock(ts) { return ts ? new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ }) : "–"; }
  function dayLabel(ts) { return new Date(ts).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ }); }
  function thisMonth() { return new Date().toLocaleDateString("en-CA", { timeZone: TZ }).slice(0, 7); }
  function monthLabel(m) { return new Date(m + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }); }
  function shiftMonth(m, n) { const d = new Date(m + "-15T12:00:00Z"); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); }
  function daysIn(m) { return new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate(); }
  const dayOf = (ts) => +new Date(ts).toLocaleDateString("en-CA", { timeZone: TZ }).slice(8, 10);
  const hrs = (min) => { const v = Math.round((min || 0) / 6) / 10; return Number.isInteger(v) ? String(v) : v.toFixed(1); };   // 12, 13.4
  function monthRange(m) { return [m + "-01T00:00:00Z", shiftMonth(m, 1) + "-01T00:00:00Z"]; }
  // Iceland is on UTC all year, so a datetime-local value is UTC.
  const toLocalInput = (ts) => (ts ? new Date(ts).toISOString().slice(0, 16) : "");
  const fromLocalInput = (v) => (v ? new Date(v + ":00Z").toISOString() : null);
  function minutesSince(ts) { return (Date.now() - new Date(ts).getTime()) / 60000; }
  const lunchWord = (n) => (n === 1 ? "1 lunch" : `${n} lunches`);
  function where(s, dir) {
    const st = s[dir + "_station"], ok = s[dir + "_confirmed"], km = s[dir + "_distance_km"], why = s[dir + "_reason"];
    if (s[dir + "_via"]) return s[dir + "_via"];
    if (ok) return st || "Confirmed";
    if (ok === null || ok === undefined) return "–";
    return "⚠ " + (km != null ? `${km} km from ${st || "nearest airport"}` : "location not available") + (why ? ` – “${why}”` : "");
  }

  // ---------- trusted ops computers (database update 55) ----------
  // A station's ops computer can be trusted by management: clocking in and out
  // there is saved as at that station, with no location check.
  const TRUSTED_KEY = "iaa-trusted-computer";
  function trustedLocal() {
    try { const v = JSON.parse(localStorage.getItem(TRUSTED_KEY) || "null"); return v && v.token ? v : null; } catch (e) { return null; }
  }
  async function trustedCheck(db) {
    const t = trustedLocal();
    if (!t) return null;
    const r = await db.rpc("trusted_computer", { p_token: t.token });
    if (r.error || !r.data || !r.data.length) return null;   // switched off, or update 55 not run
    return r.data[0];
  }

  // ---------- location ----------
  function distanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371, r = Math.PI / 180;
    const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  // Resolves to { confirmed, station, km, message } – only these are saved.
  function locate() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) return resolve({ confirmed: false, station: null, km: null, message: "This device can’t share its location." });
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const { latitude, longitude, accuracy } = pos.coords;
          const slack = Math.min((accuracy || 0) / 1000, 1.5);   // allow for an inaccurate fix, up to 1.5 km
          let best = null;
          AIRPORTS.forEach((a) => {
            const d = distanceKm(latitude, longitude, a.lat, a.lon);
            if (!best || d - a.km < best.d - best.a.km) best = { a, d };
          });
          const inside = best.d - slack <= best.a.km;
          resolve({
            confirmed: inside, station: best.a.code, km: Math.round(best.d * 10) / 10,
            message: inside ? `At ${best.a.code}` : `You seem to be ${Math.round(best.d * 10) / 10} km from ${best.a.code} (${best.a.name}).`
          });
        },
        (err) => resolve({ confirmed: false, station: null, km: null,
          message: err.code === 1 ? "Location isn’t allowed for the portal on this device." : "Your location couldn’t be found just now." }),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
      );
    });
  }

  // "Add a comment" link that opens a box (for example "Forgot to clock in – started at 06:00").
  function commentControl(h, placeholder) {
    const box = h("input", { type: "text", maxlength: "300", class: "clock-comment", placeholder: placeholder, hidden: true, "aria-label": "Comment for management" });
    const link = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Add a comment");
    link.addEventListener("click", () => { box.hidden = false; link.hidden = true; box.focus(); });
    return { box, link, value: () => box.value.trim() || null };
  }

  // ======================================================================
  // Home page card
  // ======================================================================
  // Append children, skipping empty ones (the browser's own append would print "null").
  function appendAll(el, ...kids) { kids.flat().forEach((k) => { if (k !== null && k !== undefined && k !== false) el.append(k); }); return el; }

  async function homePanel(ctx, rerender) {
    const { h, db, state } = ctx;
    const me = state.profile.id;
    const r = await db.from("time_shift_hours").select("*").eq("profile_id", me).is("clock_out", null).limit(1);
    if (r.error) return null;   // update 44 not installed yet
    const open = (r.data || [])[0] || null;
    let lunches = [];
    if (open) {
      const lr = await db.from("time_lunches").select("*").eq("shift_id", open.id).order("added_at", { ascending: true });
      lunches = lr.data || [];
    }
    const status = h("p", { class: "status", role: "status" });
    const area = h("div", { class: "clock-ask" });
    const panel = h("section", { class: "panel clock-panel" + (open ? " is-on" : ""), "aria-labelledby": "clock-h" }, h("h2", { id: "clock-h" }, "Time clock"));

    // Asks for a reason when the location isn't confirmed. Resolves to {loc, reason} or null.
    function withLocation(verb) {
      return new Promise(async (resolve) => {
        // Management don't need a location check (database update 49).
        if (ctx.state.profile.role === "management") {
          return resolve({ loc: { confirmed: false, station: null, km: null }, reason: "Management – no location check" });
        }
        const trusted = await trustedCheck(db);
        if (trusted) return resolve({ loc: { confirmed: true, station: trusted.station, km: 0 }, reason: null, via: trusted.name });
        ctx.setStatus(status, "Checking your location…");
        const loc = await locate();
        if (loc.confirmed) { ctx.setStatus(status, ""); return resolve({ loc, reason: null }); }
        ctx.setStatus(status, "");
        const why = h("input", { type: "text", maxlength: "300", placeholder: "e.g. picking up crew in town, phone location off" });
        const go = h("button", { class: "btn", type: "button" }, verb + " anyway");
        const cancel = h("button", { class: "btn btn-quiet", type: "button" }, "Cancel");
        area.replaceChildren(
          h("p", { class: "notice" }, `Your location couldn’t be confirmed at BIRK, BIKF or BIAR. ${loc.message} You can still ${verb.toLowerCase()} – please say why. Management will see it.`),
          h("label", { class: "field" }, h("span", null, "Reason"), why),
          h("div", { class: "row" }, go, cancel));
        why.focus();
        go.addEventListener("click", () => {
          if (!why.value.trim()) { ctx.setStatus(status, "Please give a reason.", true); return; }
          area.replaceChildren(); resolve({ loc, reason: why.value.trim() });
        });
        cancel.addEventListener("click", () => { area.replaceChildren(); resolve(null); });
      });
    }

    if (!open) {
      const lunchNow = h("input", { type: "checkbox" });
      const note = commentControl(h, "e.g. Forgot to clock in – started at 06:00");
      const btn = h("button", { class: "btn", type: "button" }, "Clock in");
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const got = await withLocation("Clock in");
        if (!got) { btn.disabled = false; return; }
        ctx.setStatus(status, "Clocking in…");
        const row = {
          in_station: got.loc.station, in_distance_km: got.loc.km, in_confirmed: got.loc.confirmed, in_reason: got.reason,
          staff_note: note.value()
        };
        if (got.via) row.in_via = got.via;
        const ins = await db.from("time_shifts").insert(row).select("id");
        if (ins.error) { btn.disabled = false; ctx.setStatus(status, ins.error.message, true); return; }
        const id = ins.data && ins.data[0] && ins.data[0].id;
        if (id && lunchNow.checked) await db.from("time_lunches").insert({ shift_id: id, kind: "at clock-in" });
        rerender();
      });
      appendAll(panel, 
        h("p", null, "You’re not clocked in."),
        h("div", { class: "row clock-row" }, btn, h("label", { class: "clock-check" }, lunchNow, " Add lunch now"), note.link),
        note.box,
        area, status,
        h("p", { class: "fineprint" }, ctx.state.profile.role === "management"
          ? "As management, your location isn’t checked when you clock in and out."
          : trustedLocal()
            ? `This is ${trustedLocal().name || "a trusted computer"} (${trustedLocal().station}), so your location isn’t checked here.`
            : "Your location is checked once when you clock in and out, to confirm you’re at BIRK, BIKF or BIAR. Only the result is saved, never where you were."));
      return panel;
    }

    // ---- clocked in ----
    const worked = h("b");
    const update = () => { worked.textContent = hm(minutesSince(open.clock_in)); };
    update();
    if (tick) clearInterval(tick);
    tick = setInterval(() => { if (!document.body.contains(worked)) { clearInterval(tick); tick = null; return; } update(); }, 30000);

    const lunchLine = h("p", null, "Lunch: ",
      lunches.length ? lunches.map((l) => `added ${clock(l.added_at)}`).join(", ") : "none yet");
    const addLunch = h("button", { class: "btn btn-quiet", type: "button" }, lunches.length ? "Add another lunch" : "Add lunch");
    const undo = lunches.length ? h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Remove last lunch") : null;
    const out = h("button", { class: "btn", type: "button" }, "Clock out");
    const outNote = commentControl(h, "e.g. Forgot to clock out – finished at 19:00");

    addLunch.addEventListener("click", async () => {
      addLunch.disabled = true;
      const r2 = await db.from("time_lunches").insert({ shift_id: open.id, kind: "added" });
      if (r2.error) { addLunch.disabled = false; ctx.setStatus(status, r2.error.message, true); return; }
      rerender();
    });
    if (undo) undo.addEventListener("click", async () => {
      undo.disabled = true;
      const r2 = await db.from("time_lunches").delete().eq("id", lunches[lunches.length - 1].id);
      if (r2.error) { undo.disabled = false; ctx.setStatus(status, r2.error.message, true); return; }
      rerender();
    });

    async function doClockOut(withLunch) {
      out.disabled = true;
      const got = await withLocation("Clock out");
      if (!got) { out.disabled = false; return; }
      ctx.setStatus(status, "Clocking out…");
      if (withLunch) await db.from("time_lunches").insert({ shift_id: open.id, kind: "added" });
      const u = await db.from("time_shifts").update({
        clock_out: new Date().toISOString(), out_station: got.loc.station, out_distance_km: got.loc.km,
        out_confirmed: got.loc.confirmed, out_reason: got.reason,
        staff_note: outNote.value()
      }).eq("id", open.id);
      if (u.error) { out.disabled = false; ctx.setStatus(status, u.error.message, true); return; }
      rerender();
    }
    out.addEventListener("click", () => {
      const soFar = minutesSince(open.clock_in);
      if (soFar >= LUNCH_PROMPT_AFTER && !lunches.length) {
        const add = h("button", { class: "btn", type: "button" }, "Yes – add lunch and clock out");
        const none = h("button", { class: "btn btn-quiet", type: "button" }, "No lunch – clock out");
        const back = h("button", { class: "btn btn-quiet", type: "button" }, "Cancel");
        area.replaceChildren(h("p", { class: "notice" }, "No lunch is recorded on this shift. Did you have lunch?"), h("div", { class: "row" }, add, none, back));
        add.addEventListener("click", () => { area.replaceChildren(); doClockOut(true); });
        none.addEventListener("click", () => { area.replaceChildren(); doClockOut(false); });
        back.addEventListener("click", () => area.replaceChildren());
        return;
      }
      doClockOut(false);
    });

    appendAll(panel, 
      h("p", { class: "clock-now" }, `Clocked in since ${clock(open.clock_in)}`, open.clock_in && new Date(open.clock_in).toDateString() !== new Date().toDateString() ? ` (${dayLabel(open.clock_in)})` : "",
        ` · ${open.in_confirmed ? open.in_station : /^Management/.test(open.in_reason || "") ? "no location check" : "location not confirmed"} · on the clock `, worked),
      lunchLine,
      open.staff_note ? h("p", { class: "fineprint" }, "Your comment: “" + open.staff_note + "”") : null,
      h("div", { class: "row clock-row" }, addLunch, undo, out, outNote.link),
      outNote.box,
      area, status);
    return panel;
  }

  // ======================================================================
  // Hours page (#/hours, #/hours/team)
  // ======================================================================
  async function render(main, ctx) {
    if (!month) month = thisMonth();
    const team = /^#\/hours\/team/.test(location.hash) && ctx.state.profile.role === "management";
    return team ? teamPage(main, ctx) : myPage(main, ctx);
  }

  function tabs(ctx, active) {
    if (ctx.state.profile.role !== "management") return null;
    const h = ctx.h;
    return h("nav", { class: "tabs", "aria-label": "Hours" },
      h("a", { href: "#/hours", "aria-current": active === "me" ? "page" : null }, "My hours"),
      h("a", { href: "#/hours/team", "aria-current": active === "team" ? "page" : null }, "Team"));
  }

  function monthNav(ctx, redraw) {
    const h = ctx.h;
    const prev = h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Previous month" }, "‹");
    const next = h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Next month" }, "›");
    prev.addEventListener("click", () => { month = shiftMonth(month, -1); redraw(); });
    next.addEventListener("click", () => { month = shiftMonth(month, 1); redraw(); });
    if (month >= thisMonth()) next.disabled = true;
    return h("div", { class: "row clock-month" }, prev, h("b", null, monthLabel(month)), next);
  }

  function totals(rows) {
    const done = rows.filter((s) => s.clock_out);
    return {
      shifts: done.length,
      worked: done.reduce((t, s) => t + (s.worked_minutes || 0), 0),
      shift: done.reduce((t, s) => t + (s.shift_minutes || 0), 0),
      extra: done.reduce((t, s) => t + (s.additional_minutes || 0), 0),
      lunches: done.reduce((t, s) => t + (s.lunches || 0), 0),
      flagged: rows.filter((s) => !s.reviewed).length
    };
  }
  function stat(h, n, label, cls) { return h("div", { class: "stat " + (cls || "") }, h("span", { class: "stat-n" }, String(n)), h("span", { class: "stat-label" }, label)); }

  // ======================================================================
  // Shared drawings for hours (December 2026): Timeline (week) and Calendar (month)
  // ======================================================================
  // A person's name as a link to their hours profile (Hours -> Team -> person).
  function personLink(h, id, name) {
    if (window.IAAPersonLink) return window.IAAPersonLink(h, id, name);
    return id ? h("a", { class: "person-link", href: "#/hours/team/person/" + id, title: "Open " + (name || "their") + " hours" }, name || "Former staff") : h("b", null, name || "Former staff");
  }
  const ROLE_NAME = (r) => ({ management: "Management", staff: "Staff", station_lead: "Station lead" })[r] || "";
  const hmc = (min) => { const m = Math.max(0, Math.round(min || 0)); return Math.floor(m / 60) + ":" + pad(m % 60); };   // 12:05
  const isoDay = (ts) => new Date(ts).toLocaleDateString("en-CA", { timeZone: TZ });
  const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const weekStartOf = (iso) => { const d = new Date(iso + "T12:00:00Z"); return addDays(iso, -((d.getUTCDay() + 6) % 7)); };
  const todayIso = () => isoDay(Date.now());
  const dmy = (iso) => iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4);
  const dayShort = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" }) + " " + iso.slice(8, 10) + "/" + iso.slice(5, 7);
  const minsOfDay = (ts) => { const t = new Date(ts).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ }); return (+t.slice(0, 2)) * 60 + (+t.slice(3, 5)); };
  const workedNow = (s) => (s.clock_out ? (s.worked_minutes || 0) : minutesSince(s.clock_in));
  const reviewReasons = (s) => [
    !s.in_confirmed && !/^Management/.test(s.in_reason || "") ? "Clock-in location not confirmed" + (s.in_reason ? ` – “${s.in_reason}”` : "") : null,
    s.out_confirmed === false && !/^Management/.test(s.out_reason || "") ? "Clock-out location not confirmed" + (s.out_reason ? ` – “${s.out_reason}”` : "") : null,
    s.staff_note ? `Comment: “${s.staff_note}”` : null].filter(Boolean);
  function byDay(rows) { const m = {}; rows.forEach((s) => { const d = isoDay(s.clock_in); (m[d] = m[d] || []).push(s); }); return m; }

  // A week (or any list of days) as bars across 24 hours.
  // opts: { title, right (element), action(shift) -> element|null, showReasons }
  function timelineCard(h, days, rows, opts) {
    const B = byDay(rows), nowM = minsOfDay(Date.now()), today = todayIso();
    const pct = (m) => (Math.max(0, Math.min(1440, m)) / 1440 * 100).toFixed(2) + "%";
    const ticks = () => [0, 6, 12, 18, 24].map((hh) => h("span", { class: "tl-tick", style: `left:${hh / 24 * 100}%` }));
    const rowsEl = days.map((iso) => {
      const list = B[iso] || [];
      const track = h("div", { class: "tl-track" }, ticks());
      list.forEach((s) => {
        const a = minsOfDay(s.clock_in);
        const open = !s.clock_out;
        let b = open ? (iso === today ? nowM : 1440) : (isoDay(s.clock_out) === iso ? minsOfDay(s.clock_out) : 1440);
        if (b <= a) b = Math.min(1440, a + 1);
        const base = Math.min(b, a + SHIFT_MIN);
        track.append(h("span", { class: "tl-bar" + (open ? " is-open" : "") + (b > a + SHIFT_MIN ? " has-extra" : ""), style: `left:${pct(a)};width:${pct(base - a)}`, title: `${clock(s.clock_in)} – ${open ? "on the clock" : clock(s.clock_out)}` }));
        if (b > a + SHIFT_MIN) track.append(h("span", { class: "tl-extra", style: `left:${pct(a + SHIFT_MIN)};width:${pct(b - a - SHIFT_MIN)}` }));
      });
      if (iso === today) track.append(h("span", { class: "tl-now", style: `left:${pct(nowM)}`, title: "Now" }));
      const worked = list.reduce((t, s) => t + workedNow(s), 0);
      const open = list.some((s) => !s.clock_out);
      const lunches = list.reduce((t, s) => t + (s.lunches || 0), 0);
      const flagged = list.filter((s) => !s.reviewed);
      const right = list.length
        ? h("div", { class: "tl-total" }, h("b", { class: open ? "is-open" : null }, hmc(worked)),
            h("span", null, list.map((s) => `${clock(s.clock_in)} – ${s.clock_out ? clock(s.clock_out) : "now"}`).join(", ") + (lunches ? ` · 🍽 ${lunches}` : "")))
        : h("div", { class: "tl-total is-off" }, "Off");
      const acts = opts.action && list.length ? h("div", { class: "tl-act" }, list.map((s) => opts.action(s))) : (opts.action ? h("div", { class: "tl-act" }) : null);
      const reasons = opts.showReasons && flagged.length ? h("div", { class: "tl-reasons" }, flagged.map((s) => reviewReasons(s).join(" · ") || "To review")) : null;
      return h("div", { class: "tl-row" + (flagged.length && opts.showReasons ? " is-review" : "") + (iso === today ? " is-today" : "") + (opts.action ? " has-act" : "") },
        h("div", { class: "tl-day" }, h("b", null, dayShort(iso).split(" ")[0]), " ", h("span", null, dayShort(iso).split(" ")[1])),
        track, right, acts, reasons);
    });
    const scale = h("div", { class: "tl-row tl-scale" + (opts.action ? " has-act" : "") }, h("span"),
      h("div", { class: "tl-track tl-labels" }, [0, 6, 12, 18, 24].map((hh) => h("span", { style: `left:${hh / 24 * 100}%` }, pad(hh % 24 === 0 && hh ? 24 : hh) + ":00"))), h("span"), opts.action ? h("span") : null);
    const legend = h("p", { class: "tl-legend" },
      h("span", null, h("i", { class: "tl-key" }), "Shift (up to 12 h)"), h("span", null, h("i", { class: "tl-key is-extra" }), "Additional hours"),
      h("span", null, h("i", { class: "tl-key is-open" }), "On the clock now"), h("span", null, "🍽 lunches"));
    return h("section", { class: "panel tl-card" },
      opts.title ? h("div", { class: "tl-head" }, h("h2", null, opts.title), opts.right || null) : null,
      scale, rowsEl, legend);
  }

  // A month as a calendar: hours in each day, additional hours underneath.
  // opts: { onDay(iso, shifts, el) }
  function calendarGrid(h, m, rows, opts) {
    const B = byDay(rows), today = todayIso();
    const first = m + "-01", lead = (new Date(first + "T12:00:00Z").getUTCDay() + 6) % 7, n = daysIn(m);
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h("div", { class: "hc-day is-blank", "aria-hidden": "true" }));
    for (let d = 1; d <= n; d++) {
      const iso = m + "-" + pad(d), list = B[iso] || [];
      const worked = list.reduce((t, s) => t + workedNow(s), 0), extra = list.reduce((t, s) => t + (s.additional_minutes || 0), 0);
      const open = list.some((s) => !s.clock_out), flagged = list.some((s) => !s.reviewed);
      const kids = [h("span", { class: "hc-n" }, String(d))];
      if (list.length) {
        kids.push(h("b", { class: "hc-h" + (open ? " is-open" : "") }, open ? "On now" : hmc(worked)));
        if (extra) kids.push(h("span", { class: "hc-x" }, "+" + hmc(extra)));
        if (flagged) kids.push(h("span", { class: "hc-flag", title: "To review" }, "!"));
      }
      const cls = "hc-day" + (list.length ? " has-hours" : "") + (iso === today ? " is-today" : "") + (flagged ? " is-review" : "");
      const el = opts && opts.onDay && list.length ? h("button", { class: cls, type: "button", title: list.map((s) => `${clock(s.clock_in)} – ${s.clock_out ? clock(s.clock_out) : "now"}`).join(", ") }, kids) : h("div", { class: cls }, kids);
      if (opts && opts.onDay && list.length) el.addEventListener("click", () => opts.onDay(iso, list, el));
      cells.push(el);
    }
    return h("div", { class: "hc-grid" }, ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w) => h("div", { class: "hc-head" }, w)), cells);
  }
  function viewSwitch(h, items, active, onPick) {
    return h("div", { class: "seg", role: "group" }, items.map(([k, label]) => h("button", { type: "button", "aria-pressed": String(k === active), onclick: () => onPick(k) }, label)));
  }
  function weekNav(h, ws, onGo) {
    const prev = h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Previous week", onclick: () => onGo(addDays(ws, -7)) }, "‹");
    const next = h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Next week", onclick: () => onGo(addDays(ws, 7)) }, "›");
    if (ws >= weekStartOf(todayIso())) next.disabled = true;
    return h("div", { class: "row clock-month" }, prev, h("b", null, `${dmy(ws).slice(0, 5)} – ${dmy(addDays(ws, 6))}`), next);
  }
  function weekRange(ws) { return [ws + "T00:00:00Z", addDays(ws, 7) + "T00:00:00Z"]; }

  // ---------------- My hours ----------------
  async function myPage(main, ctx) {
    const { h, fill, pageHead, db, state } = ctx;
    const redraw = () => myPage(main, ctx);
    if (!myView) { try { myView = localStorage.getItem("iaa-hours-view") === "month" ? "month" : "week"; } catch (e) { myView = "week"; } }
    if (!myWeek) myWeek = weekStartOf(todayIso());
    fill(main, pageHead("Hours"), tabs(ctx, "me"), h("p", { class: "empty" }, "Loading…"));
    const [from, to] = myView === "week" ? weekRange(myWeek) : monthRange(month);
    const r = await db.from("time_shift_hours").select("*").eq("profile_id", state.profile.id).gte("clock_in", from).lt("clock_in", to).order("clock_in", { ascending: true });
    if (r.error) { fill(main, pageHead("Hours"), h("p", { class: "notice is-error" }, "The time clock isn’t set up yet (database update 44).")); return; }
    const rows = r.data || [];
    const t = totals(rows);
    const status = h("p", { class: "status", role: "status" });

    const table = rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table clock-table cards-on-phone" },
      h("thead", null, h("tr", null, ["Date", "In", "Out", "Lunch", "Worked", "Additional", "Location", "Note to management"].map((x) => h("th", null, x)))),
      h("tbody", null, rows.map((s) => {
        const noteCell = h("td", null);
        const showNote = () => {
          const btn = h("button", { class: "btn btn-quiet btn-small", type: "button" }, s.staff_note ? "Edit note" : "Ask for a correction");
          btn.addEventListener("click", () => {
            const input = h("textarea", { rows: "2", maxlength: "500" }, s.staff_note || "");
            const save = h("button", { class: "btn btn-small", type: "button" }, "Send");
            save.addEventListener("click", async () => {
              save.disabled = true;
              const u = await db.from("time_shifts").update({ staff_note: input.value.trim() || null }).eq("id", s.id);
              if (u.error) { save.disabled = false; ctx.setStatus(status, u.error.message, true); return; }
              redraw();
            });
            noteCell.replaceChildren(input, save);
            input.focus();
          });
          noteCell.replaceChildren();
          if (s.staff_note) noteCell.append(h("span", { class: "clock-note" }, s.staff_note));
          noteCell.append(btn);
        };
        showNote();
        return h("tr", { class: s.clock_out ? "" : "is-open" },
          h("td", null, dayLabel(s.clock_in)),
          h("td", null, clock(s.clock_in)),
          h("td", null, s.clock_out ? clock(s.clock_out) : h("b", null, "on shift")),
          h("td", null, s.lunches ? (s.lunches === 1 ? "Yes" : String(s.lunches)) : "–"),
          h("td", null, s.clock_out ? hm(s.worked_minutes) : "–"),
          h("td", null, s.additional_minutes ? h("b", null, hm(s.additional_minutes)) : "–"),
          h("td", null, where(s, "in"), s.clock_out ? h("br") : null, s.clock_out ? where(s, "out") : null,
            s.edited_by_name ? h("span", { class: "fineprint" }, h("br"), `Corrected by ${s.edited_by_name}`) : null),
          noteCell);
      })))) : h("p", { class: "empty" }, myView === "week" ? "No shifts this week." : "No shifts this month.");

    // Forgot to clock in and out altogether: ask management to add the shift.
    const rq = await db.from("time_requests").select("*").eq("profile_id", state.profile.id).order("created_at", { ascending: false }).limit(20);
    const myReqs = rq.error ? null : (rq.data || []);
    const reqPanel = myReqs === null ? null : requestPanel(ctx, myReqs, redraw);

    const locBtn = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Check my location");
    const locOut = h("p", { class: "status", role: "status" });
    locBtn.addEventListener("click", async () => {
      locBtn.disabled = true; ctx.setStatus(locOut, "Checking…");
      const loc = await locate();
      locBtn.disabled = false;
      if (loc.confirmed) ctx.setStatus(locOut, `✓ Accepted: at ${loc.station} (${loc.km} km from the airport centre). Clocking in here would be confirmed.`, false, true);
      else ctx.setStatus(locOut, `Not accepted here. ${loc.message} You could still clock in with a reason.`, true);
    });

    // Week: the Timeline. Month: the Calendar with the month's totals beside it.
    let checked = null;
    if (myView === "week") {
      const wc = await db.from("time_week_checks").select("checked_by_name, checked_at").eq("profile_id", state.profile.id).eq("week_start", myWeek);
      checked = !wc.error && (wc.data || [])[0];
    }
    const setView = (v) => { myView = v; try { localStorage.setItem("iaa-hours-view", v); } catch (e) { /* storage off */ } redraw(); };
    const openMin = rows.filter((x) => !x.clock_out).reduce((a, x) => a + minutesSince(x.clock_in), 0);
    const period = myView === "week" ? "This week" : "In " + monthLabel(month).split(" ")[0];
    const nShifts = t.shifts + rows.filter((x) => !x.clock_out).length;
    const sentence = h("p", { class: "hours-sentence" }, `${period} you’ve worked `, h("b", null, hm(t.worked + openMin)), ` over `, h("b", null, `${nShifts} ${nShifts === 1 ? "shift" : "shifts"}`),
      t.extra ? h("span", null, " – ", h("b", { class: "is-warn" }, hm(t.extra) + " additional")) : null, `, ${t.lunches} ${t.lunches === 1 ? "lunch" : "lunches"}.`);
    const visual = myView === "week"
      ? timelineCard(h, [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(myWeek, i)), rows, { title: `${dmy(myWeek).slice(0, 5)} – ${dmy(addDays(myWeek, 6))}`,
          right: checked ? h("span", { class: "chip chip-pass" }, `✓ Checked by ${checked.checked_by_name || "management"}`) : null })
      : h("div", { class: "hc-layout" },
          h("section", { class: "panel" }, calendarGrid(h, month, rows, null)),
          h("section", { class: "panel hc-side" }, h("h2", null, monthLabel(month)),
            h("div", { class: "hc-big" }, hmc(t.worked + openMin)), h("p", { class: "sub" }, "hours worked"),
            h("dl", { class: "hc-dl" }, h("dt", null, "Shifts"), h("dd", null, String(nShifts)), h("dt", null, "Additional hours"), h("dd", { class: t.extra ? "is-warn" : null }, hmc(t.extra)),
              h("dt", null, "Lunches"), h("dd", null, String(t.lunches)), h("dt", null, "To review"), h("dd", null, String(t.flagged)))));

    fill(main, pageHead("Hours", "Your shifts, lunch and hours. Clock in and out on the Home page."),
      tabs(ctx, "me"),
      h("div", { class: "hours-bar" }, viewSwitch(h, [["week", "Week"], ["month", "Month"]], myView, setView),
        myView === "week" ? weekNav(h, myWeek, (ws) => { myWeek = ws; redraw(); }) : monthNav(ctx, redraw)),
      sentence, visual,
      h("section", { class: "panel" }, h("h2", null, "Shift details"), table), status, reqPanel,
      h("div", { class: "row clock-row" }, locBtn), locOut,
      h("p", { class: "fineprint" }, "Worked = clock-out − clock-in. Up to 12 hours on a shift counts as the shift; anything beyond 12 hours is additional hours. Lunches are recorded, not deducted. If something is wrong, ask for a correction – management will fix it and the change is kept in a history."));
  }

  const REQ_STATUS = { pending: ["Waiting for management", "chip-leave-pending"], approved: ["Approved – shift added", "chip-leave-approved"], declined: ["Declined", "chip-leave-declined"], cancelled: ["Cancelled", "chip-leave-cancelled"] };
  const reqChip = (h, r) => h("span", { class: "chip " + (REQ_STATUS[r.status] || ["", ""])[1] }, (REQ_STATUS[r.status] || [r.status])[0]);
  const reqWhen = (r) => { const sameDay = new Date(r.clock_in).toDateString() === new Date(r.clock_out).toDateString();
    return `${dayLabel(r.clock_in)} ${clock(r.clock_in)}–${sameDay ? "" : dayLabel(r.clock_out) + " "}${clock(r.clock_out)} · ${hm((new Date(r.clock_out) - new Date(r.clock_in)) / 60000)}${r.lunches ? " · " + (r.lunches === 1 ? "1 lunch" : r.lunches + " lunches") : ""}`; };

  function requestPanel(ctx, reqs, redraw) {
    const { h, db } = ctx;
    const date = h("input", { type: "date", max: new Date().toLocaleDateString("en-CA", { timeZone: TZ }) });
    const start = h("input", { type: "time", value: "07:00" });
    const end = h("input", { type: "time", value: "19:00" });
    const lunches = h("input", { type: "number", min: "0", max: "5", step: "1", value: "1" });
    const reason = h("input", { type: "text", maxlength: "300", placeholder: "e.g. Phone was flat – forgot to clock in and out" });
    const send = h("button", { class: "btn", type: "button" }, "Send request");
    const msg = h("p", { class: "status", role: "status" });
    const preview = h("p", { class: "clock-result" });
    const times = () => {
      if (!date.value || !start.value || !end.value) return null;
      const ci = new Date(`${date.value}T${start.value}:00Z`);
      let co = new Date(`${date.value}T${end.value}:00Z`);
      if (co <= ci) co = new Date(co.getTime() + 86400000);   // finished after midnight
      return { ci: ci.toISOString(), co: co.toISOString() };
    };
    const show = () => { const t = times(); preview.textContent = t ? reqWhen({ clock_in: t.ci, clock_out: t.co, lunches: Math.max(0, Math.round(+lunches.value || 0)) }) : ""; };
    [date, start, end, lunches].forEach((x) => x.addEventListener("input", show));
    send.addEventListener("click", async () => {
      const t = times();
      if (!t) { ctx.setStatus(msg, "Choose the date and the start and finish times.", true); return; }
      if (reason.value.trim().length < 3) { ctx.setStatus(msg, "Please say briefly why the shift is missing.", true); return; }
      if (new Date(t.co) > new Date()) { ctx.setStatus(msg, "The shift must have finished already.", true); return; }
      send.disabled = true;
      const r = await db.from("time_requests").insert({ clock_in: t.ci, clock_out: t.co, lunches: Math.min(5, Math.max(0, Math.round(+lunches.value || 0))), reason: reason.value.trim() });
      send.disabled = false;
      if (r.error) { ctx.setStatus(msg, r.error.message, true); return; }
      redraw();
    });
    const list = reqs.length ? h("ul", { class: "clock-list" }, reqs.map((r) => {
      const cancel = r.status === "pending" ? h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Cancel") : null;
      if (cancel) cancel.addEventListener("click", async () => { cancel.disabled = true; await db.from("time_requests").update({ status: "cancelled" }).eq("id", r.id); redraw(); });
      return h("li", null, reqChip(h, r), " ", reqWhen(r), h("div", { class: "fineprint" }, `“${r.reason}”` + (r.decision_note ? ` – ${r.decided_by_name}: “${r.decision_note}”` : "")), cancel);
    })) : null;
    // Stay open while something is waiting, and for a week after a decision so the outcome is seen.
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    const waiting = reqs.filter((r) => r.status === "pending").length;
    const recent = reqs.filter((r) => (r.status === "approved" || r.status === "declined") && r.decided_at && r.decided_at > weekAgo);
    const sumText = waiting ? ` (${waiting} waiting)` : recent.length ? ` (${recent.filter((r) => r.status === "approved").length ? "approved" : "declined"} – see below)` : "";
    return h("details", { class: "panel", open: (waiting || recent.length) ? true : null },
      h("summary", null, "Forgot to clock in at all? Request a shift" + sumText),
      h("p", null, "For a day you worked but didn’t clock in or out at all. Management checks it and adds the shift. (If you clocked in but a time is wrong, use “Ask for a correction” on that shift instead.)"),
      h("div", { class: "form-grid" },
        h("label", { class: "field" }, h("span", null, "Date"), date),
        h("label", { class: "field" }, h("span", null, "Started"), start),
        h("label", { class: "field" }, h("span", null, "Finished"), end),
        h("label", { class: "field" }, h("span", null, "Lunches"), lunches),
        h("label", { class: "field field-wide" }, h("span", null, "Reason"), reason)),
      preview, send, msg,
      list ? h("div", null, h("h3", null, "Your requests"), list) : null);
  }

  // ---------------- Team (management) ----------------
  async function teamPage(main, ctx) {
    const { h, fill, pageHead, db } = ctx;
    const redraw = () => teamPage(main, ctx);
    fill(main, pageHead("Hours"), tabs(ctx, "team"), h("p", { class: "empty" }, "Loading…"));
    const [from, to] = monthRange(month);
    const [mr, or, pr, kr, tq] = await Promise.all([
      db.from("time_shift_hours").select("*").gte("clock_in", from).lt("clock_in", to).order("clock_in", { ascending: true }),
      db.from("time_shift_hours").select("*").is("clock_out", null).order("clock_in", { ascending: true }),
      db.from("profiles").select("*").eq("active", true).order("full_name", { ascending: true }),
      db.from("time_kiosks").select("*").order("created_at", { ascending: true }),
      db.from("time_requests").select("*").eq("status", "pending").order("clock_in", { ascending: true })
    ]);
    if (mr.error) { fill(main, pageHead("Hours"), tabs(ctx, "team"), h("p", { class: "notice is-error" }, "The time clock isn’t set up yet (database update 44).")); return; }
    const rows = mr.data || [], openNow = or.data || [], people = pr.data || [];
    const status = h("p", { class: "status", role: "status" });
    const nameOf = (id) => { const p = people.find((x) => x.id === id); return p ? (p.full_name || p.email) : "Former staff"; };

    // On the clock now
    const nowPanel = h("section", { class: "panel", "aria-labelledby": "on-h" }, h("h2", { id: "on-h" }, `On the clock now (${openNow.length})`),
      openNow.length ? h("ul", { class: "clock-list" }, openNow.map((s) => {
        const mins = minutesSince(s.clock_in);
        return h("li", { class: mins > FORGOT_AFTER ? "is-late" : "" },
          personLink(h, s.profile_id, s.person_name), ` since ${clock(s.clock_in)} ${new Date(s.clock_in).toDateString() !== new Date().toDateString() ? "(" + dayLabel(s.clock_in) + ")" : ""} · ${where(s, "in")} · ${hm(mins)}`,
          mins > FORGOT_AFTER ? h("span", { class: "chip chip-sev-high" }, "Forgot to clock out?") : null,
          editButton(s));
      })) : h("p", { class: "empty" }, "Nobody is clocked in."));

    // To review: location not confirmed, or a note from staff
    const review = rows.concat(openNow.filter((s) => s.clock_in < from)).filter((s) => !s.reviewed);
    const reviewPanel = review.length ? h("section", { class: "panel panel-attention", "aria-labelledby": "rev-h" }, h("h2", { id: "rev-h" }, `To review (${review.length})`),
      h("ul", { class: "clock-list" }, review.map((s) => {
        const ok = h("button", { class: "btn btn-small", type: "button" }, "Mark reviewed");
        ok.addEventListener("click", async () => {
          ok.disabled = true;
          const u = await db.from("time_shifts").update({ reviewed: true }).eq("id", s.id);
          if (u.error) { ok.disabled = false; ctx.setStatus(status, u.error.message, true); return; }
          redraw();
        });
        return h("li", null, personLink(h, s.profile_id, s.person_name), ` · ${dayLabel(s.clock_in)} ${clock(s.clock_in)}–${s.clock_out ? clock(s.clock_out) : "…"}`,
          !s.in_confirmed ? h("div", null, "In: " + where(s, "in")) : null,
          s.out_confirmed === false ? h("div", null, "Out: " + where(s, "out")) : null,
          s.staff_note ? h("div", null, "Note: “", h("i", null, s.staff_note), "”") : null,
          h("div", { class: "row" }, ok, editButton(s)));
      }))) : null;

    // Missed-shift requests from staff
    const pendingReqs = tq.error ? [] : (tq.data || []);
    const reqsPanel = pendingReqs.length ? h("section", { class: "panel panel-attention", "aria-labelledby": "rq-h" },
      h("h2", { id: "rq-h" }, `Missed-shift requests (${pendingReqs.length})`),
      h("ul", { class: "clock-list" }, pendingReqs.map((r) => {
        const note = h("input", { type: "text", maxlength: "300", placeholder: "Note to them (optional)" });
        const ok = h("button", { class: "btn btn-small", type: "button" }, "Approve – add the shift");
        const no = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Decline");
        const m = h("span", { class: "status", role: "status" });
        const decide = async (to) => {
          ok.disabled = no.disabled = true;
          const u = await db.from("time_requests").update({ status: to, decision_note: note.value.trim() || null }).eq("id", r.id);
          if (u.error) { ok.disabled = no.disabled = false; ctx.setStatus(m, u.error.message, true); return; }
          redraw();
        };
        ok.addEventListener("click", () => decide("approved"));
        no.addEventListener("click", () => decide("declined"));
        return h("li", null, personLink(h, r.profile_id, r.person_name), " · ", reqWhen(r), h("div", null, "Reason: “", h("i", null, r.reason), "”"),
          h("div", { class: "row" }, note, ok, no), m);
      })),
      h("p", { class: "fineprint" }, "Check it against the roster. Approving adds the shift exactly as asked, marked as added by you."))
      : null;

    // Month summary per person
    const byPerson = {};
    rows.forEach((s) => { (byPerson[s.profile_id] = byPerson[s.profile_id] || []).push(s); });
    const ids = Object.keys(byPerson).sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    const all = totals(rows);

    function editButton(s) {
      const b = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Correct");
      b.addEventListener("click", () => openEditor(s, b));
      return b;
    }

    // Shift editor (correct times and lunch, delete, history)
    async function openEditor(s, anchor) {
      const holder = h("div", { class: "clock-edit panel" });
      const inI = h("input", { type: "datetime-local", value: toLocalInput(s.clock_in) });
      const outI = h("input", { type: "datetime-local", value: toLocalInput(s.clock_out) });
      const lunchI = h("input", { type: "number", min: "0", max: "5", step: "1", value: String(s.lunches || 0) });
      const save = h("button", { class: "btn btn-small", type: "button" }, "Save correction");
      const del = h("button", { class: "btn btn-danger btn-small", type: "button" }, "Delete shift");
      const cancel = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Close");
      const msg = h("p", { class: "status", role: "status" });
      const hist = h("div", { class: "fineprint" });
      const hr = await db.from("time_changes").select("*").eq("shift_id", s.id).order("changed_at", { ascending: true });
      (hr.data || []).forEach((c) => hist.append(h("div", null, `${dayLabel(c.changed_at)} ${clock(c.changed_at)} – ${c.what} by ${c.changed_by_name || "?"}`)));
      save.addEventListener("click", async () => {
        const ci = fromLocalInput(inI.value), co = fromLocalInput(outI.value);
        if (!ci) { ctx.setStatus(msg, "Clock-in is needed.", true); return; }
        if (co && co <= ci) { ctx.setStatus(msg, "Clock-out must be after clock-in.", true); return; }
        save.disabled = true;
        // send the times only if they were changed (the boxes show minutes, not seconds)
        const change = { reviewed: true };
        if (inI.value !== toLocalInput(s.clock_in)) change.clock_in = ci;
        if (outI.value !== toLocalInput(s.clock_out)) change.clock_out = co;
        const u = await db.from("time_shifts").update(change).eq("id", s.id);
        if (u.error) { save.disabled = false; ctx.setStatus(msg, u.error.message, true); return; }
        const want = Math.min(5, Math.max(0, Math.round(+lunchI.value || 0)));
        if (want !== (s.lunches || 0)) {
          await db.from("time_lunches").delete().eq("shift_id", s.id);
          if (want) await db.from("time_lunches").insert(Array.from({ length: want }, () => ({ shift_id: s.id, kind: "correction" })));
        }
        redraw();
      });
      del.addEventListener("click", async () => {
        if (!confirm(`Delete ${s.person_name}’s shift on ${dayLabel(s.clock_in)}? It stays in the history.`)) return;
        const d = await db.from("time_shifts").delete().eq("id", s.id);
        if (d.error) { ctx.setStatus(msg, d.error.message, true); return; }
        redraw();
      });
      cancel.addEventListener("click", () => holder.remove());

      // Why this shift may need fixing: the person's comment and where they clocked in and out.
      const context = h("ul", { class: "clock-context" },
        s.staff_note ? h("li", null, h("b", null, "Comment: "), "“" + s.staff_note + "”") : null,
        h("li", null, h("b", null, "Clocked in: "), `${clock(s.clock_in)} · ${where(s, "in")}`),
        h("li", null, h("b", null, "Clocked out: "), s.clock_out ? `${clock(s.clock_out)} · ${where(s, "out")}` : "not yet – still on the clock"));

      // The result, updated as the times change, so it can be checked before saving.
      const result = h("p", { class: "clock-result" });
      const showResult = () => {
        const ci = fromLocalInput(inI.value), co = fromLocalInput(outI.value);
        if (!ci) { result.textContent = "Enter the clock-in time."; return; }
        if (!co) { result.textContent = `${dayLabel(ci)} ${clock(ci)} → no clock-out yet (the shift stays open).`; return; }
        const mins = Math.round((new Date(co) - new Date(ci)) / 60000);
        if (mins <= 0) { result.textContent = "Clock-out must be after clock-in."; return; }
        const n = Math.max(0, Math.round(+lunchI.value || 0));
        const sameDay = new Date(ci).toDateString() === new Date(co).toDateString();
        result.textContent = `${dayLabel(ci)} ${clock(ci)} → ${sameDay ? "" : dayLabel(co) + " "}${clock(co)} · ${hm(mins)} worked` +
          ` (${hm(Math.min(mins, SHIFT_MIN))} shift + ${hm(Math.max(0, mins - SHIFT_MIN))} additional) · ${n === 1 ? "1 lunch" : n + " lunches"}`;
        result.classList.toggle("is-long", mins > 16 * 60);
      };
      [inI, outI, lunchI].forEach((x) => x.addEventListener("input", showResult));
      showResult();

      holder.append(h("h3", null, personLink(h, s.profile_id, s.person_name), ` – ${dayLabel(s.clock_in)}`), context,
        h("div", { class: "form-grid" },
          h("label", { class: "field" }, h("span", null, "Clock in (Iceland time)"), inI),
          h("label", { class: "field" }, h("span", null, "Clock out (Iceland time)"), outI),
          h("label", { class: "field" }, h("span", null, "Lunches"), lunchI)),
        result,
        h("div", { class: "row" }, save, del, cancel), msg,
        h("p", { class: "fineprint" }, "Set the times the person actually worked, then Save correction. It’s marked reviewed, the person sees “Corrected by " + (ctx.state.profile.full_name || "management") + "”, and the change is kept in the history below."));
      if (hist.childNodes.length) holder.append(h("div", { class: "clock-history" }, h("b", null, "History"), hist));
      const old = main.querySelector(".clock-edit"); if (old) old.remove();
      (anchor.closest(".clock-grid-panel") || anchor.closest("li, tr, section")).after(holder);
      inI.focus();
    }

    const summary = h("section", { class: "panel", "aria-labelledby": "sum-h" }, h("h2", { id: "sum-h" }, "Monthly totals"),
      rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table clock-table cards-on-phone" },
        h("thead", null, h("tr", null, ["Name", "Shifts", "Hours worked", "Shift hours (up to 12 h each)", "Additional hours", "Lunches", ""].map((x) => h("th", null, x)))),
        h("tbody", null, ids.map((id) => {
          const list = byPerson[id], t = totals(list);
          const toggle = h("button", { class: "btn btn-quiet btn-small", type: "button" }, teamOpen[id] ? "Hide shifts" : "Show shifts");
          toggle.addEventListener("click", () => { teamOpen[id] = !teamOpen[id]; redraw(); });
          const rowsOut = [h("tr", null,
            h("td", null, personLink(h, id, nameOf(id))), h("td", null, String(t.shifts) + (list.some((s) => !s.clock_out) ? " (1 on shift)" : "")), h("td", null, hm(t.worked)),
            h("td", null, hm(t.shift)), h("td", null, t.extra ? h("b", null, hm(t.extra)) : "–"), h("td", null, String(t.lunches)), h("td", null, toggle))];
          if (teamOpen[id]) list.forEach((s) => rowsOut.push(h("tr", { class: "clock-sub" + (s.reviewed ? "" : " is-flag") },
            h("td", null, `${dayLabel(s.clock_in)} ${clock(s.clock_in)}–${s.clock_out ? clock(s.clock_out) : "on shift"}`),
            h("td", null, ""),
            h("td", null, s.clock_out ? hm(s.worked_minutes) : "–"),
            h("td", null, s.clock_out ? hm(s.shift_minutes) : "–"),
            h("td", null, s.additional_minutes ? hm(s.additional_minutes) : "–"),
            h("td", null, s.lunches ? (s.lunches === 1 ? "Yes" : String(s.lunches)) : "–"),
            h("td", null, editButton(s)))));
          return rowsOut;
        }),
        h("tr", { class: "clock-total" }, h("td", null, h("b", null, "Total")), h("td", null, String(all.shifts)), h("td", null, hm(all.worked)), h("td", null, hm(all.shift)), h("td", null, hm(all.extra)), h("td", null, String(all.lunches)), h("td", null))))) : h("p", { class: "empty" }, "No shifts this month."));

    // Add a missed shift
    // Add a shift (management): on Month & payroll you choose the person; on a
    // person's hours profile the person is already set (fixedId).
    function shiftAdder(fixedId) {
      const who = fixedId ? null : h("select", null, people.map((p) => h("option", { value: p.id }, p.full_name || p.email)));
      const aIn = h("input", { type: "datetime-local" }), aOut = h("input", { type: "datetime-local" });
      const aLunch = h("input", { type: "number", min: "0", max: "5", step: "1", value: "1" });
      const aWhy = h("input", { type: "text", maxlength: "300", placeholder: "e.g. phone was flat" });
      const aBtn = h("button", { class: "btn", type: "button" }, "Add shift");
      const aMsg = h("p", { class: "status", role: "status" });
      aBtn.addEventListener("click", async () => {
        const ci = fromLocalInput(aIn.value), co = fromLocalInput(aOut.value);
        if (!ci || !co || co <= ci) { ctx.setStatus(aMsg, "Give a clock-in and a later clock-out.", true); return; }
        aBtn.disabled = true;
        const ins = await db.from("time_shifts").insert({ profile_id: fixedId || who.value, clock_in: ci, clock_out: co, in_reason: aWhy.value.trim() || "Added by management" }).select("id");
        if (ins.error) { aBtn.disabled = false; ctx.setStatus(aMsg, ins.error.message, true); return; }
        const id = ins.data && ins.data[0] && ins.data[0].id;
        const nL = Math.min(5, Math.max(0, Math.round(+aLunch.value || 0)));
        if (id && nL) await db.from("time_lunches").insert(Array.from({ length: nL }, () => ({ shift_id: id, kind: "correction" })));
        redraw();
      });
      return h("details", { class: "panel add-shift" }, h("summary", null, fixedId ? "＋ Add a shift for " + personName(fixedId).split(/\s+/)[0] : "Add a missed shift"),
        h("div", { class: "form-grid" },
          who ? h("label", { class: "field" }, h("span", null, "Person"), who) : null,
          h("label", { class: "field" }, h("span", null, "Clock in"), aIn),
          h("label", { class: "field" }, h("span", null, "Clock out"), aOut),
          h("label", { class: "field" }, h("span", null, "Lunches"), aLunch),
          h("label", { class: "field field-wide" }, h("span", null, "Reason"), aWhy)),
        aBtn, aMsg);
    }
    const addPanel = shiftAdder(null);

    const kioskPanel = kr.error ? null : ipadPanel(ctx, kr.data || [], redraw);
    const payPanel = payrollPanel(ctx, nameOf);

    // Month overview: one row per person, one column per day (hours worked that day).
    const nDays = daysIn(month);
    const dayNames = Array.from({ length: nDays }, (_, i) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, i + 1)));
    const isWeekend = (d) => d.getUTCDay() === 0 || d.getUTCDay() === 6;
    const dayTotals = new Array(nDays + 1).fill(0);
    const gridRows = ids.map((id) => {
      const list = byPerson[id], t = totals(list);
      const cells = dayNames.map((d, i) => {
        const day = i + 1;
        const shifts = list.filter((s) => dayOf(s.clock_in) === day);
        if (!shifts.length) return h("td", { class: isWeekend(d) ? "is-wkd" : "" }, "");
        const worked = shifts.reduce((a, s) => a + (s.worked_minutes || 0), 0);
        dayTotals[day] += worked;
        const open = shifts.some((s) => !s.clock_out), over = shifts.some((s) => s.additional_minutes > 0), flag = shifts.some((s) => !s.reviewed);
        const tip = shifts.map((s) => `${clock(s.clock_in)}–${s.clock_out ? clock(s.clock_out) : "on shift"}${s.lunches ? ", lunch" : ""}`).join("; ");
        const b = h("button", { type: "button", class: "clock-cell", title: `${nameOf(id)}, ${dayLabel(shifts[0].clock_in)}: ${tip}` }, open ? "on" : hrs(worked));
        b.addEventListener("click", () => openEditor(shifts[0], b));
        return h("td", { class: [isWeekend(d) ? "is-wkd" : "", over ? "is-over" : "", flag ? "is-flag" : ""].join(" ").trim() }, b);
      });
      return h("tr", null, h("th", { scope: "row" }, personLink(h, id, nameOf(id))), cells,
        h("td", { class: "tot" }, String(t.shifts)), h("td", { class: "tot" }, hrs(t.worked)), h("td", { class: "tot" }, t.extra ? hrs(t.extra) : "–"), h("td", { class: "tot" }, String(t.lunches)));
    });
    const grid = h("section", { class: "panel clock-grid-panel", "aria-labelledby": "grid-h" },
      h("h2", { id: "grid-h" }, "Month overview"),
      rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "clock-grid" },
        h("thead", null, h("tr", null, h("th", null, "Name"),
          dayNames.map((d, i) => h("th", { class: isWeekend(d) ? "is-wkd" : "", title: d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) },
            String(i + 1), h("span", null, d.toLocaleDateString("en-GB", { weekday: "narrow", timeZone: "UTC" })))),
          h("th", { class: "tot" }, "Shifts"), h("th", { class: "tot" }, "Hours"), h("th", { class: "tot" }, "Additional"), h("th", { class: "tot" }, "Lunches"))),
        h("tbody", null, gridRows,
          h("tr", { class: "clock-total" }, h("th", { scope: "row" }, "Total"),
            dayNames.map((d, i) => h("td", { class: isWeekend(d) ? "is-wkd" : "" }, dayTotals[i + 1] ? hrs(dayTotals[i + 1]) : "")),
            h("td", { class: "tot" }, String(all.shifts)), h("td", { class: "tot" }, hrs(all.worked)), h("td", { class: "tot" }, all.extra ? hrs(all.extra) : "–"), h("td", { class: "tot" }, String(all.lunches))))))
        : h("p", { class: "empty" }, "No shifts this month."),
      rows.length ? h("p", { class: "fineprint" }, "Hours worked each day (by clock-in date). Orange: over 12 hours. Yellow edge: to review. Tap a day to correct that shift.") : null);

    const exportBtn = h("button", { class: "btn", type: "button" }, "Download Excel for " + monthLabel(month));
    exportBtn.addEventListener("click", () => exportMonth(rows, ids, byPerson, nameOf));

    const guide = h("details", { class: "panel clock-guide" }, h("summary", null, "How to fix shifts"),
      h("table", { class: "mgmt-table" },
        h("thead", null, h("tr", null, h("th", null, "Problem"), h("th", null, "Where you’ll see it"), h("th", null, "What to do"))),
        h("tbody", null,
          [["Forgot to clock out", "On the clock now – “Forgot to clock out?” after 13 hours", "Correct → set Clock out to when they finished → Save correction"],
           ["Clocked in late or out early by mistake (often with a comment)", "To review, or a day in the Month overview", "Correct → change the time → Save correction"],
           ["Didn’t clock in or out at all", "Missed-shift requests (staff can ask), or a blank day in the Month overview", "Approve the request – or Add a missed shift (below) → person, times, lunches, reason → Add shift"],
           ["Location not confirmed", "To review – shows the distance and their reason", "Reason fine? Mark reviewed. Times wrong? Correct"],
           ["Lunch missing or recorded by mistake", "The Lunches column, or the shift itself", "Correct → set Lunches → Save correction"],
           ["A shift that shouldn’t exist", "The Month overview or Show shifts", "Correct → Delete shift"]
          ].map((r) => h("tr", null, h("td", null, h("b", null, r[0])), h("td", null, r[1]), h("td", null, r[2]))))),
      h("p", { class: "fineprint" }, "Month end: when On the clock now and To review are both empty, the month is clean – download the Excel."));

    // ==================================================================
    // Team tabs (December 2026): To review · Week grid · Today – all staff · People · Month & payroll
    // ==================================================================
    const sub = (location.hash.match(/^#\/hours\/team\/([a-z]+)/) || [])[1] || "review";
    const personId = (location.hash.match(/^#\/hours\/team\/person\/([^/?#]+)/) || [])[1] || null;
    const go = (path) => { location.hash = "#/hours/team/" + path; };
    const personName = (id) => { const p = people.find((x) => x.id === id); return p ? (p.full_name || p.email) : "Former staff"; };
    const scrollToEditor = () => setTimeout(() => { const e = main.querySelector(".clock-edit"); if (e) e.scrollIntoView({ behavior: "smooth", block: "center" }); }, 80);
    const openFrom = (s, anchor) => { openEditor(s, anchor); scrollToEditor(); };
    const notSetUp = (r) => r && r.error && /time_week_checks|time_checks|relation|schema cache/i.test(r.error.message || "");

    // ---- Staff: choose a person to see their hours (top of the front page) ----
    function staffPanel() {
      const ids = people.filter((p) => p.active !== false).map((p) => p.id).sort((a, b) => personName(a).localeCompare(personName(b)));
      const find = h("input", { type: "search", placeholder: "Find a person", "aria-label": "Find a person", class: "staff-find" });
      const list = h("div", { class: "staff-picks" }, ids.map((id) => {
        const p = people.find((x) => x.id === id) || {};
        const open = openNow.find((s) => s.profile_id === id);
        const a = h("a", { class: "staff-pick", href: "#/hours/team/person/" + id, title: "Open " + personName(id) + "’s hours" },
          h("span", { class: "staff-dot" + (open ? " is-on" : ""), "aria-hidden": "true" }),
          h("span", { class: "staff-text" }, h("b", null, personName(id)),
            h("span", { class: "sub" }, open ? `On the clock since ${clock(open.clock_in)}` : ((p.station_codes || []).join(" · ") || ROLE_NAME(p.role)))));
        a.dataset.name = personName(id).toLowerCase();
        return a;
      }));
      find.addEventListener("input", () => {
        const q = find.value.trim().toLowerCase();
        list.querySelectorAll(".staff-pick").forEach((a) => { a.hidden = !!q && a.dataset.name.indexOf(q) === -1; });
      });
      return h("section", { class: "panel staff-panel", "aria-labelledby": "staff-pick-h" },
        h("div", { class: "staff-head" }, h("h2", { id: "staff-pick-h" }, "Staff – choose a person to see their hours"), find), list);
    }

    // ---- To review: only what needs a decision ----
    async function reviewView() {
      const since = new Date(Date.now() - 45 * 86400000).toISOString();
      const [rr, cr, wr] = await Promise.all([
        db.from("time_shift_hours").select("*").gte("clock_in", since).order("clock_in", { ascending: false }),
        db.from("time_checks").select("shift_id, checked_by_name"),
        db.from("time_week_checks").select("profile_id, week_start")]);
      const recent = rr.data || [];
      const checkedShift = new Set(cr.error ? [] : (cr.data || []).map((x) => x.shift_id));
      const checkedWeek = new Set(wr.error ? [] : (wr.data || []).map((x) => x.profile_id + "|" + x.week_start));
      const items = [];
      openNow.filter((s) => minutesSince(s.clock_in) > FORGOT_AFTER && !stillWorking.has(s.id)).forEach((s) => items.push({ s, kind: "Still on the clock", tone: "chip-sev-high",
        detail: `${hm(minutesSince(s.clock_in))} on the clock – forgot to clock out?`, acts: (row) => [
          h("button", { class: "btn btn-small", type: "button", onclick: () => openFrom(s, row) }, "Set clock-out"),
          h("button", { class: "btn btn-quiet btn-small", type: "button", onclick: () => { stillWorking.add(s.id); redraw(); } }, "Still working")] }));
      recent.filter((s) => !s.reviewed && s.clock_out).forEach((s) => {
        const why = reviewReasons(s);
        items.push({ s, kind: why.some((w) => /location/.test(w)) ? "Location not confirmed" : "Comment from staff", tone: why.some((w) => /location/.test(w)) ? "chip-sev-high" : "chip-status-under_review",
          detail: why.join(" · ") || "Marked to review", acts: (row) => [
            h("button", { class: "btn btn-small", type: "button", onclick: async (e) => { e.target.disabled = true; const u = await db.from("time_shifts").update({ reviewed: true }).eq("id", s.id); if (u.error) { e.target.disabled = false; ctx.setStatus(status, u.error.message, true); return; } redraw(); } }, "Looks right"),
            h("button", { class: "btn btn-quiet btn-small", type: "button", onclick: () => openFrom(s, row) }, "Correct")] });
      });
      recent.filter((s) => s.clock_out && s.reviewed && (s.additional_minutes || 0) >= REVIEW_EXTRA_MIN && !checkedShift.has(s.id) && !checkedWeek.has(s.profile_id + "|" + weekStartOf(isoDay(s.clock_in))))
        .forEach((s) => items.push({ s, kind: "Over 12 hours", tone: "chip-status-new",
          detail: `${hm(s.worked_minutes)}: 12 h shift + ${hm(s.additional_minutes)} additional`, acts: (row) => [
            h("button", { class: "btn btn-small", type: "button", disabled: cr.error ? true : null, title: cr.error ? "Needs database update 51" : null, onclick: async (e) => { e.target.disabled = true; const u = await db.from("time_checks").insert({ shift_id: s.id }); if (u.error) { e.target.disabled = false; ctx.setStatus(status, u.error.message, true); return; } redraw(); } }, "Looks right"),
            h("button", { class: "btn btn-quiet btn-small", type: "button", onclick: () => openFrom(s, row) }, "Correct")] }));
      const total = items.length + pendingReqs.length;
      const list = h("section", { class: "panel review-list" }, items.length ? items.map((it) => {
        const row = h("div", { class: "review-item" });
        row.append(h("span", { class: "chip " + it.tone }, it.kind),
          h("div", { class: "review-what" }, h("div", null, personLink(h, it.s.profile_id, it.s.person_name), ` · ${dayShort(isoDay(it.s.clock_in))}/${isoDay(it.s.clock_in).slice(0, 4)} · ${clock(it.s.clock_in)} → ${it.s.clock_out ? clock(it.s.clock_out) : "now"}`),
            h("div", { class: "sub" }, it.detail)),
          h("div", { class: "review-acts" }, it.acts(row)));
        return row;
      }) : h("p", { class: "empty" }, pendingReqs.length ? "No shifts to check – see the missed-shift requests below." : "Nothing to check – the hours are ready for payroll. ✓"));
      const count = h("section", { class: "panel review-count" + (total ? "" : " is-clear") }, h("span", { class: "review-n" }, total ? String(total) : "✓"), h("span", null, total ? (total === 1 ? "thing to check" : "things to check") : "Nothing to check – the hours are ready for payroll"),
          h("span", { class: "sub" }, ["Still on the clock", "Location not confirmed", "Comment from staff", "Over 12 hours"].map((k) => { const n = items.filter((i) => i.kind === k).length; return n ? `${n} ${k.toLowerCase()}` : null; }).filter(Boolean).concat(pendingReqs.length ? [`${pendingReqs.length} missed-shift ${pendingReqs.length === 1 ? "request" : "requests"}`] : []).join(" · ")));
      // Front page: what needs a decision first, the staff list beside it.
      return [h("div", { class: "front-layout" },
        h("div", { class: "front-main" },
          count,
          notSetUp(cr) ? h("p", { class: "notice" }, "Run database update 51 to use “Looks right” on long shifts and the weekly Checked sign-off.") : null,
          items.length ? list : null, reqsPanel,
          h("p", { class: "fineprint" }, "Looks right marks the shift checked; corrections keep their history and the person sees who corrected it. Shifts 15 minutes or more over 12 hours are listed; they leave this list once checked here, or when the person’s week is ticked Checked in the Week grid. The last 45 days are shown.")),
        staffPanel()),
        kioskPanel];
    }

    // ---- Week grid: the whole team's week, ticked off person by person ----
    async function weekView() {
      if (!teamWeek) teamWeek = weekStartOf(todayIso());
      const [wf, wt] = weekRange(teamWeek);
      const [wr, kr] = await Promise.all([
        db.from("time_shift_hours").select("*").gte("clock_in", wf).lt("clock_in", wt).order("clock_in", { ascending: true }),
        db.from("time_week_checks").select("*").eq("week_start", teamWeek)]);
      const wrows = wr.data || [], checks = kr.error ? [] : (kr.data || []);
      const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(teamWeek, i));
      const ids = Array.from(new Set(people.map((p) => p.id).concat(wrows.map((s) => s.profile_id))));
      const withShifts = new Set(wrows.map((s) => s.profile_id));
      ids.sort((a, b) => (withShifts.has(b) - withShifts.has(a)) || personName(a).localeCompare(personName(b)));
      const section = h("section", { class: "panel week-grid-panel" });
      const tbl = h("table", { class: "week-grid" },
        h("thead", null, h("tr", null, h("th", null, "Person"), days.map((d) => h("th", { class: /^(Sat|Sun)/.test(dayShort(d)) ? "is-weekend" : null }, dayShort(d))), h("th", { class: "num" }, "Week"), h("th", null, "Checked"))),
        h("tbody", null, ids.map((id) => {
          const mine = wrows.filter((s) => s.profile_id === id);
          const tot = mine.reduce((t, s) => t + workedNow(s), 0), extra = mine.reduce((t, s) => t + (s.additional_minutes || 0), 0);
          const chk = checks.find((c) => c.profile_id === id);
          const cells = days.map((d) => {
            const list = mine.filter((s) => isoDay(s.clock_in) === d);
            if (!list.length) return h("td", { class: "wg-off" }, "–");
            const mins = list.reduce((t, s) => t + workedNow(s), 0);
            const flag = list.some((s) => !s.reviewed) ? "is-review" : list.some((s) => !s.clock_out) ? "is-open" : list.some((s) => (s.additional_minutes || 0) > 0) ? "is-extra" : "";
            const b = h("button", { class: "wg-cell " + flag, type: "button", title: list.map((s) => `${clock(s.clock_in)} – ${s.clock_out ? clock(s.clock_out) : "now"}${s.reviewed ? "" : " · to review"}`).join(", ") + " – click to open" },
              list.some((s) => !s.clock_out) ? "On now" : hmc(mins), flag === "is-extra" ? "+" : flag === "is-review" ? " !" : "");
            b.addEventListener("click", () => list.forEach((s) => openFrom(s, section)));
            return h("td", null, b);
          });
          const mark = chk
            ? h("span", { class: "wg-checked" }, "✓ " + (chk.checked_by_name || "Checked"), h("button", { class: "linkish", type: "button", title: "Undo", onclick: async () => { const u = await db.from("time_week_checks").delete().eq("profile_id", id).eq("week_start", teamWeek); if (u.error) { ctx.setStatus(status, u.error.message, true); return; } redraw(); } }, "undo"))
            : mine.length ? h("button", { class: "btn btn-quiet btn-small", type: "button", disabled: kr.error ? true : null, title: kr.error ? "Needs database update 51" : null,
                onclick: async (e) => { e.target.disabled = true; const u = await db.from("time_week_checks").insert({ profile_id: id, week_start: teamWeek }); if (u.error) { e.target.disabled = false; ctx.setStatus(status, u.error.message, true); return; } redraw(); } }, "Mark checked") : h("span", { class: "sub" }, "–");
          return h("tr", { class: mine.length ? null : "is-quiet" },
            h("td", null, h("a", { href: "#/hours/team/person/" + id, class: "wg-name" }, personName(id))), cells,
            h("td", { class: "num" }, mine.length ? h("b", null, hmc(tot)) : "–", extra ? h("span", { class: "wg-x" }, "+" + hmc(extra)) : null), h("td", null, mark));
        })));
      section.append(h("div", { class: "table-wrap" }, tbl));
      const nChecked = ids.filter((id) => withShifts.has(id) && checks.some((c) => c.profile_id === id)).length;
      return [
        h("div", { class: "hours-bar" }, weekNav(h, teamWeek, (ws) => { teamWeek = ws; redraw(); }), h("span", null, h("b", null, `${nChecked} of ${withShifts.size}`), " checked")),
        notSetUp(kr) ? h("p", { class: "notice" }, "Run database update 51 to tick weeks as Checked.") : null,
        section,
        h("p", { class: "tl-legend" }, h("span", null, h("b", { class: "wg-cell is-extra" }, "13:25+"), " over 12 h"), h("span", null, h("b", { class: "wg-cell is-review" }, "11:55 !"), " to review"),
          h("span", null, h("b", { class: "wg-cell is-open" }, "On now"), " on the clock"), h("span", null, "Click a box to open that shift · click a name for their full breakdown"))];
    }

    // ---- Today – all staff: rostered against clocked, grouped by airport ----
    async function todayView() {
      if (!teamDay) teamDay = todayIso();
      const df = teamDay + "T00:00:00Z", dt = addDays(teamDay, 1) + "T00:00:00Z";
      const [dr, rr] = await Promise.all([
        db.from("time_shift_hours").select("*").gte("clock_in", df).lt("clock_in", dt).order("clock_in", { ascending: true }),
        db.from("rosters").select("sheets").order("uploaded_at", { ascending: false }).limit(1)]);
      const shifts = (dr.data || []).concat(teamDay === todayIso() ? openNow.filter((s) => s.clock_in < df) : []);
      // Rostered shifts with times (e.g. "0700-1900") from the published roster.
      const rostered = [];
      const P = window.IAARosterParse, R = window.IAARoster;
      const sheets = !rr.error && rr.data && rr.data[0] ? (rr.data[0].sheets || []) : [];
      if (P && R && R.nameMatcher) {
        const matchers = people.map((p) => ({ p, m: R.nameMatcher(p) }));
        sheets.forEach((sh) => (P.day(sh.blocks || [], teamDay) || []).forEach((e) => {
          const t = String(e.label || "").match(/(\d{2})(\d{2})\s*-\s*(\d{2})(\d{2})/);
          if (!t) return;
          matchers.forEach(({ p, m }) => { if (m(e.value) && !rostered.some((x) => x.id === p.id)) rostered.push({ id: p.id, a: (+t[1]) * 60 + (+t[2]), b: (+t[3]) * 60 + (+t[4]), label: e.label }); });
        }));
      }
      const ids = Array.from(new Set(rostered.map((r) => r.id).concat(shifts.map((s) => s.profile_id))));
      const stationOf = (id) => { const s = shifts.find((x) => x.profile_id === id && x.in_station); if (s) return s.in_station; const p = people.find((x) => x.id === id); return p && p.station_codes && p.station_codes[0] ? p.station_codes[0] : "Other"; };
      const isToday = teamDay === todayIso(), nowM = minsOfDay(Date.now());
      const pct = (m) => (Math.max(0, Math.min(1440, m)) / 1440 * 100).toFixed(2) + "%";
      let onNow = 0, finished = 0, missing = 0, over12 = 0;
      const rowFor = (id) => {
        const mine = shifts.filter((s) => s.profile_id === id), ros = rostered.find((r) => r.id === id);
        const track = h("div", { class: "tl-track" }, [0, 6, 12, 18, 24].map((hh) => h("span", { class: "tl-tick", style: `left:${hh / 24 * 100}%` })));
        if (ros) track.append(h("span", { class: "tl-ghost", style: `left:${pct(ros.a)};width:${pct(ros.b - ros.a)}`, title: "Rostered " + ros.label }));
        mine.forEach((s) => {
          const a = isoDay(s.clock_in) === teamDay ? minsOfDay(s.clock_in) : 0;
          let b = s.clock_out ? minsOfDay(s.clock_out) : (isToday ? nowM : 1440); if (b <= a) b = Math.min(1440, a + 1);
          track.append(h("span", { class: "tl-bar" + (s.clock_out ? "" : " is-open"), style: `left:${pct(a)};width:${pct(Math.min(b, a + SHIFT_MIN) - a)}` }));
          if (b > a + SHIFT_MIN) track.append(h("span", { class: "tl-extra", style: `left:${pct(a + SHIFT_MIN)};width:${pct(b - a - SHIFT_MIN)}` }));
        });
        if (isToday) track.append(h("span", { class: "tl-now", style: `left:${pct(nowM)}` }));
        let right;
        const open = mine.find((s) => !s.clock_out);
        if (open) { onNow++; right = h("span", { class: "td-on" }, "● On since " + clock(open.clock_in)); }
        else if (mine.length) { finished++; const w = mine.reduce((t, s) => t + (s.worked_minutes || 0), 0); if (w > SHIFT_MIN) over12++; right = h("span", null, mine.map((s) => `${clock(s.clock_in)} – ${clock(s.clock_out)}`).join(", "), " · ", h("b", null, hmc(w))); }
        else if (ros && isToday && nowM > ros.a + 15) { missing++; right = h("span", { class: "chip chip-sev-high" }, "Rostered – not clocked in"); }
        else right = h("span", { class: "sub" }, ros ? `Rostered ${pad(Math.floor(ros.a / 60))}:${pad(ros.a % 60)} – ${pad(Math.floor(ros.b / 60))}:${pad(ros.b % 60)}` : "");
        return h("div", { class: "tl-row td-row" }, h("a", { class: "tl-day wg-name", href: "#/hours/team/person/" + id }, personName(id)), track, h("div", { class: "td-right" }, right));
      };
      const groups = {};
      ids.forEach((id) => { const st = stationOf(id); (groups[st] = groups[st] || []).push(id); });
      const order = ["BIRK", "BIKF", "BIAR"].concat(Object.keys(groups).filter((k) => ["BIRK", "BIKF", "BIAR"].indexOf(k) === -1));
      const body = [];
      order.filter((st) => groups[st] && (teamStation === "All" || teamStation === st)).forEach((st) => {
        body.push(h("div", { class: "td-group" }, st));
        groups[st].sort((a, b) => personName(a).localeCompare(personName(b))).forEach((id) => body.push(rowFor(id)));
      });
      const dayNav = h("div", { class: "row clock-month" },
        h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Previous day", onclick: () => { teamDay = addDays(teamDay, -1); redraw(); } }, "‹"),
        h("b", null, new Date(teamDay + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })),
        h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Next day", disabled: teamDay >= todayIso() ? true : null, onclick: () => { teamDay = addDays(teamDay, 1); redraw(); } }, "›"),
        !isToday ? h("button", { class: "btn btn-quiet btn-small", type: "button", onclick: () => { teamDay = todayIso(); redraw(); } }, "Today") : null);
      const card = h("section", { class: "panel tl-card" },
        h("div", { class: "tl-row tl-scale td-row" }, h("span"), h("div", { class: "tl-track tl-labels" }, [0, 6, 12, 18, 24].map((hh) => h("span", { style: `left:${hh / 24 * 100}%` }, pad(hh) + ":00"))), h("span")),
        body.length ? body : h("p", { class: "empty" }, "Nobody rostered or clocked in on this day."),
        h("p", { class: "tl-legend" }, h("span", null, h("i", { class: "tl-key is-ghost" }), "Rostered shift"), h("span", null, h("i", { class: "tl-key" }), "Clocked"),
          h("span", null, h("i", { class: "tl-key is-open" }), "On the clock now"), isToday ? h("span", null, h("i", { class: "tl-key is-now" }), "Now") : null));
      return [
        h("div", { class: "hours-bar" }, dayNav, viewSwitch(h, [["All", "All"], ["BIRK", "BIRK"], ["BIKF", "BIKF"], ["BIAR", "BIAR"]], teamStation, (v) => { teamStation = v; redraw(); })),
        h("div", { class: "stat-grid" }, stat(h, onNow, "On the clock now"), stat(h, finished, "Finished"), stat(h, missing, "Rostered but not clocked in", missing ? "is-bad" : ""), stat(h, over12, "Over 12 h", over12 ? "is-warn" : "")),
        card];
    }

    // ---- People: everyone, click a person ----
    async function peopleView() {
      const ws = weekStartOf(todayIso()), [wf, wt] = weekRange(ws);
      const wr = await db.from("time_shift_hours").select("*").gte("clock_in", wf).lt("clock_in", wt);
      const wrows = wr.data || [];
      const ids = Array.from(new Set(people.map((p) => p.id).concat(rows.map((s) => s.profile_id))));
      ids.sort((a, b) => personName(a).localeCompare(personName(b)));
      const mLabel = monthLabel(month).split(" ")[0];
      return [
        monthNav(ctx, redraw),
        h("section", { class: "panel panel-table" }, h("div", { class: "table-wrap" }, h("table", { class: "people-hours" },
          h("thead", null, h("tr", null, h("th", null, "Person"), h("th", null, "Right now"), h("th", { class: "num" }, "This week"), h("th", { class: "num" }, mLabel), h("th", { class: "num" }, "Additional"), h("th", null, "To review"), h("th", null, ""))),
          h("tbody", null, ids.map((id) => {
            const p = people.find((x) => x.id === id) || {};
            const open = openNow.find((s) => s.profile_id === id);
            const mo = rows.filter((s) => s.profile_id === id), wk = wrows.filter((s) => s.profile_id === id);
            const tm = totals(mo), flagged = mo.filter((s) => !s.reviewed).length;
            return h("tr", null,
              h("td", null, h("a", { class: "wg-name", href: "#/hours/team/person/" + id }, personName(id)), h("span", { class: "sub" }, (p.station_codes || []).join(" · "))),
              h("td", null, open ? h("span", { class: "td-on" }, `● On the clock since ${clock(open.clock_in)}${open.in_station ? " · " + open.in_station : ""}`) : h("span", { class: "sub" }, "Off")),
              h("td", { class: "num" }, h("b", null, hmc(wk.reduce((t, s) => t + workedNow(s), 0)))),
              h("td", { class: "num" }, hmc(tm.worked)),
              h("td", { class: "num" + (tm.extra ? " is-warn" : "") }, hmc(tm.extra)),
              h("td", null, flagged ? h("span", { class: "chip chip-sev-high" }, String(flagged)) : h("span", { class: "sub" }, "–")),
              h("td", { class: "num" }, h("a", { class: "btn btn-quiet btn-small", href: "#/hours/team/person/" + id }, "View hours ›")));
          })))))];
    }

    // ---- One person: their hours as Timeline (week) or Calendar (month), with Correct ----
    async function personView_() {
      const p = people.find((x) => x.id === personId) || { id: personId, full_name: personName(personId) };
      if (!personWeek) personWeek = weekStartOf(todayIso());
      const [pf, pt] = personView === "week" ? weekRange(personWeek) : monthRange(month);
      const [pr2, kr] = await Promise.all([
        db.from("time_shift_hours").select("*").eq("profile_id", personId).gte("clock_in", pf).lt("clock_in", pt).order("clock_in", { ascending: true }),
        personView === "week" ? db.from("time_week_checks").select("*").eq("profile_id", personId).eq("week_start", personWeek) : Promise.resolve({ data: [] })]);
      const prow = pr2.data || [], t = totals(prow), chk = !kr.error && (kr.data || [])[0];
      const flagged = prow.filter((s) => !s.reviewed).length;
      const openMin = prow.filter((x) => !x.clock_out).reduce((a, x) => a + minutesSince(x.clock_in), 0);
      const first = String(p.full_name || p.email || "").split(/\s+/)[0];
      const initials = String(p.full_name || p.email || "?").split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
      const open = openNow.find((s) => s.profile_id === personId);
      const head = h("section", { class: "panel person-head" },
        h("div", { class: "person-top" }, h("span", { class: "person-avatar", "aria-hidden": "true" }, initials),
          h("div", null, h("h2", null, p.full_name || p.email || "Person"), h("span", { class: "sub" }, [ROLE_NAME(p.role), (p.station_codes || []).join(" · ")].filter(Boolean).join(" · "))),
          open ? h("span", { class: "chip chip-status-under_review" }, `On the clock since ${clock(open.clock_in)}${open.in_station ? " · " + open.in_station : ""}`) : null),
        h("p", { class: "hours-sentence" }, `${personView === "week" ? "This week" : "In " + monthLabel(month).split(" ")[0]} ${first} has worked `, h("b", null, hm(t.worked + openMin)), " over ", h("b", null, `${t.shifts + prow.filter((x) => !x.clock_out).length} ${t.shifts + prow.filter((x) => !x.clock_out).length === 1 ? "shift" : "shifts"}`),
          t.extra ? h("span", null, ": ", h("b", { class: "is-warn" }, hm(t.extra) + " additional")) : null, `, ${t.lunches} ${t.lunches === 1 ? "lunch" : "lunches"}`,
          flagged ? h("span", null, ", and ", h("b", { class: "is-bad" }, `${flagged} to review`)) : null, "."));
      const correct = (s) => { const b = h("button", { class: "btn btn-quiet btn-small", type: "button" }, s.reviewed ? "Correct" : "Check"); b.addEventListener("click", () => openFrom(s, b.closest("section"))); return b; };
      const visual = personView === "week"
        ? timelineCard(h, [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(personWeek, i)), prow, { title: `${dmy(personWeek).slice(0, 5)} – ${dmy(addDays(personWeek, 6))}`, action: correct, showReasons: true,
            right: chk ? h("span", { class: "chip chip-pass" }, "✓ Checked by " + (chk.checked_by_name || "management")) : null })
        : (function () { const sec = h("section", { class: "panel" }); sec.append(calendarGrid(h, month, prow, { onDay: (iso, list) => list.forEach((s) => openFrom(s, sec)) }), h("p", { class: "fineprint" }, "Click a day to correct its shift.")); return sec; })();
      return [
        h("p", null, h("a", { href: "#/hours/team/people" }, "‹ People")),
        head,
        shiftAdder(personId),
        h("div", { class: "hours-bar" }, viewSwitch(h, [["week", "Week (timeline)"], ["month", "Month (calendar)"]], personView, (v) => { personView = v; redraw(); }),
          personView === "week" ? weekNav(h, personWeek, (ws) => { personWeek = ws; redraw(); }) : monthNav(ctx, redraw)),
        visual];
    }

    const teamTabs = h("nav", { class: "tabs team-tabs", "aria-label": "Team hours" },
      [["review", "To review"], ["today", "Today – all staff"], ["week", "Week grid"], ["people", "People"], ["month", "Month & payroll"]].map(([k, label]) =>
        h("a", { href: "#/hours/team/" + k, "aria-current": (sub === k || (sub === "person" && k === "people")) ? "page" : null }, label)));
    let body;
    if (sub === "month") body = [guide, nowPanel, monthNav(ctx, redraw),
      h("div", { class: "stat-grid" },
        stat(h, all.shifts, "Shifts"), stat(h, hm(all.worked), "Hours worked"),
        stat(h, hm(all.extra), "Additional hours", all.extra ? "is-warn" : ""), stat(h, all.lunches, "Lunches"), stat(h, review.length, "To review", review.length ? "is-warn" : "")),
      summary, grid, h("div", { class: "row" }, exportBtn), payPanel, addPanel];
    else if (sub === "week") body = await weekView();
    else if (sub === "today") body = await todayView();
    else if (sub === "people") body = await peopleView();
    else if (sub === "person" && personId) body = await personView_();
    else body = await reviewView();
    fill(main, pageHead("Hours", "Review the team’s hours: what needs a decision, the week, today, and each person."),
      tabs(ctx, "team"), teamTabs, body, status);
  }

  // ---------------- Payroll report (management) ----------------
  // Shifts and shift hours: the calendar month. Additional hours (over 12 h on a
  // shift) and lunches: the 26th of the previous month to the 25th of this month.
  // A shift belongs to the day it started.
  const PAY_CUTOFF = 25;
  function payPeriods(m) {
    const prev = shiftMonth(m, -1);
    return {
      shifts: { from: m + "-01T00:00:00Z", to: shiftMonth(m, 1) + "-01T00:00:00Z", label: `1–${daysIn(m)} ${monthName(m)}` },
      extra: { from: `${prev}-${PAY_CUTOFF + 1}T00:00:00Z`, to: `${m}-${PAY_CUTOFF + 1}T00:00:00Z`, label: `${PAY_CUTOFF + 1} ${monthName(prev)} – ${PAY_CUTOFF} ${monthName(m)}` }
    };
  }
  function monthName(m) { return new Date(m + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" }); }
  // The payroll month: from the 26th on, this month's report is the one to run.
  function payMonth() { return thisMonth(); }

  function payrollPanel(ctx, nameOf) {
    const { h, db } = ctx;
    let pm = payMonth();
    const out = h("div");
    const label = h("b");
    const gen = h("button", { class: "btn", type: "button" });
    const setLabel = () => { label.textContent = monthLabel(pm); gen.textContent = "Generate payroll report for " + monthLabel(pm); out.replaceChildren(); };
    const prev = h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Previous month" }, "‹");
    const next = h("button", { class: "btn btn-quiet btn-small", type: "button", "aria-label": "Next month" }, "›");
    prev.addEventListener("click", () => { pm = shiftMonth(pm, -1); setLabel(); });
    next.addEventListener("click", () => { pm = shiftMonth(pm, 1); setLabel(); });
    setLabel();

    gen.addEventListener("click", async () => {
      gen.disabled = true;
      out.replaceChildren(h("p", { class: "empty" }, "Working it out…"));
      const per = payPeriods(pm);
      const from = per.extra.from < per.shifts.from ? per.extra.from : per.shifts.from;
      const r = await db.from("time_shift_hours").select("*").gte("clock_in", from).lt("clock_in", per.shifts.to).order("clock_in", { ascending: true });
      gen.disabled = false;
      if (r.error) { out.replaceChildren(h("p", { class: "notice is-error" }, r.error.message)); return; }
      const report = buildPayroll(r.data || [], per, nameOf);
      out.replaceChildren(renderPayroll(h, report, pm, per));
    });

    return h("section", { class: "panel clock-pay", "aria-labelledby": "pay-h" },
      h("h2", { id: "pay-h" }, "Payroll report"),
      h("p", null, "Shifts count for the calendar month. Additional hours (over 12 h on a shift) and lunches count from the 26th of the previous month to the 25th. Run it on the 26th, or any time after."),
      h("div", { class: "row clock-month" }, prev, label, next), gen, out);
  }

  function buildPayroll(rows, per, nameOf) {
    const inP = (s, p) => s.clock_in >= p.from && s.clock_in < p.to;
    const people = {};
    const get = (id) => (people[id] = people[id] || { id, name: nameOf(id), shifts: 0, shiftMin: 0, workedMin: 0, extraMin: 0, longShifts: 0, lunches: 0 });
    const issues = { open: [], review: [] };
    const now = new Date().toISOString();
    rows.forEach((s) => {
      const inShifts = inP(s, per.shifts), inExtra = inP(s, per.extra);
      if (!inShifts && !inExtra) return;
      if (!s.clock_out) { issues.open.push(s); return; }
      if (!s.reviewed) issues.review.push(s);
      const p = get(s.profile_id);
      if (inShifts) { p.shifts++; p.shiftMin += s.shift_minutes || 0; p.workedMin += s.worked_minutes || 0; }
      if (inExtra) { p.extraMin += s.additional_minutes || 0; if (s.additional_minutes > 0) p.longShifts++; p.lunches += s.lunches || 0; }
    });
    const list = Object.values(people).sort((a, b) => a.name.localeCompare(b.name));
    const total = list.reduce((t, p) => ({ shifts: t.shifts + p.shifts, shiftMin: t.shiftMin + p.shiftMin, workedMin: t.workedMin + p.workedMin, extraMin: t.extraMin + p.extraMin, longShifts: t.longShifts + p.longShifts, lunches: t.lunches + p.lunches }),
      { shifts: 0, shiftMin: 0, workedMin: 0, extraMin: 0, longShifts: 0, lunches: 0 });
    const complete = now >= per.shifts.to;
    return { list, total, issues, complete, generated: now };
  }

  function renderPayroll(h, rep, pm, per) {
    const warn = [];
    if (!rep.complete) warn.push(`The month isn’t over yet – shifts after ${dayLabel(rep.generated)} aren’t included. Additional hours and lunches up to the 25th are ${rep.generated >= per.extra.to ? "complete" : "not complete yet either"}.`);
    if (rep.issues.open.length) warn.push(`${rep.issues.open.length} ${rep.issues.open.length === 1 ? "shift is" : "shifts are"} still open (not clocked out) and not counted: ` + rep.issues.open.map((s) => `${s.person_name} ${dayLabel(s.clock_in)}`).join(", ") + ". Fix them first.");
    if (rep.issues.review.length) warn.push(`${rep.issues.review.length} ${rep.issues.review.length === 1 ? "shift is" : "shifts are"} still to review: ` + rep.issues.review.map((s) => `${s.person_name} ${dayLabel(s.clock_in)}`).join(", ") + ".");
    const dl = h("button", { class: "btn", type: "button" }, "Download as Excel");
    dl.addEventListener("click", () => exportPayroll(rep, pm, per));
    return h("div", { class: "clock-pay-out" },
      h("p", { class: "fineprint" }, `Generated ${dayLabel(rep.generated)} ${clock(rep.generated)}. Shifts: ${per.shifts.label}. Additional hours and lunches: ${per.extra.label}.`),
      warn.length ? h("div", { class: "notice" }, h("ul", null, warn.map((w) => h("li", null, w)))) : h("p", { class: "status is-ok" }, "✓ No open shifts and nothing left to review in these periods."),
      rep.list.length ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table clock-table cards-on-phone" },
        h("thead", null,
          h("tr", null, h("th", null, ""), h("th", { colspan: "3" }, `Shifts · ${per.shifts.label}`), h("th", { colspan: "3" }, `${per.extra.label}`)),
          h("tr", null, ["Name", "Shifts", "Shift hours (up to 12 h)", "Hours worked", "Additional hours", "Long shifts", "Lunches"].map((x) => h("th", null, x)))),
        h("tbody", null, rep.list.map((p) => h("tr", null,
            h("td", null, personLink(h, p.id, p.name)), h("td", null, String(p.shifts)), h("td", null, hm(p.shiftMin)), h("td", null, hm(p.workedMin)),
            h("td", null, p.extraMin ? h("b", null, hm(p.extraMin)) : "–"), h("td", null, p.longShifts ? String(p.longShifts) : "–"), h("td", null, String(p.lunches)))),
          h("tr", { class: "clock-total" }, h("td", null, h("b", null, "Total")), h("td", null, String(rep.total.shifts)), h("td", null, hm(rep.total.shiftMin)), h("td", null, hm(rep.total.workedMin)),
            h("td", null, hm(rep.total.extraMin)), h("td", null, String(rep.total.longShifts)), h("td", null, String(rep.total.lunches))))))
        : h("p", { class: "empty" }, "No shifts in these periods."),
      rep.list.length ? h("div", { class: "row" }, dl) : null);
  }

  // The Excel tool loads on first use (lazy.js).
  function exportPayroll(rep, pm, per) { return window.IAALoad.run("excel", () => exportPayrollNow(rep, pm, per)); }
  function exportPayrollNow(rep, pm, per) {
    if (!window.XLSX) { alert("The Excel library didn’t load – reload the page."); return; }
    const aoa = [
      [`Iceland Aero Agents – payroll report – ${monthLabel(pm)}`],
      [`Shifts and shift hours: ${per.shifts.label}`],
      [`Additional hours and lunches: ${per.extra.label}`],
      [`Generated ${new Date(rep.generated).toLocaleString("en-GB", { timeZone: TZ })}${rep.complete ? "" : " – the month isn’t over yet, later shifts aren’t included"}`],
      [],
      ["Name", "Shifts", "Shift hours (up to 12 h)", "Hours worked", "Additional hours", "Long shifts (over 12 h)", "Lunches"]
    ];
    rep.list.forEach((p) => aoa.push([p.name, p.shifts, dec(p.shiftMin), dec(p.workedMin), dec(p.extraMin), p.longShifts, p.lunches]));
    aoa.push(["Total", rep.total.shifts, dec(rep.total.shiftMin), dec(rep.total.workedMin), dec(rep.total.extraMin), rep.total.longShifts, rep.total.lunches]);
    if (rep.issues.open.length || rep.issues.review.length) {
      aoa.push([]);
      rep.issues.open.forEach((s) => aoa.push(["Not counted – still open", `${s.person_name}, ${new Date(s.clock_in).toLocaleDateString("en-CA", { timeZone: TZ })}`]));
      rep.issues.review.forEach((s) => aoa.push(["Still to review", `${s.person_name}, ${new Date(s.clock_in).toLocaleDateString("en-CA", { timeZone: TZ })}`]));
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws["!cols"] = [{ wch: 28 }, { wch: 8 }, { wch: 22 }, { wch: 13 }, { wch: 16 }, { wch: 22 }, { wch: 9 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Payroll " + pm);
    XLSX.writeFile(wb, `IAA payroll ${pm}.xlsx`);
  }

  // ---------------- Time clock iPads (management) ----------------
  function ipadPanel(ctx, kiosks, redraw) {
    const { h, db } = ctx;
    const msg = h("p", { class: "status", role: "status" });
    const list = kiosks.length ? h("ul", { class: "clock-list" }, kiosks.map((k) => {
      const toggle = h("button", { class: "btn btn-quiet btn-small", type: "button" }, k.active ? "Switch off" : "Switch on");
      toggle.addEventListener("click", async () => {
        if (k.active && !confirm(`Switch off “${k.name}”? It will stop working until switched on again.`)) return;
        toggle.disabled = true;
        const u = await db.from("time_kiosks").update({ active: !k.active }).eq("id", k.id);
        if (u.error) { toggle.disabled = false; ctx.setStatus(msg, u.error.message, true); return; }
        redraw();
      });
      return h("li", { class: k.active ? "" : "is-off" }, h("b", null, k.name), ` · ${k.kind === "computer" ? "Ops computer" : "iPad"} · ${k.station} · `,
        k.active ? (k.last_used_at ? `last used ${dayLabel(k.last_used_at)} ${clock(k.last_used_at)}` : "not used yet") : "switched off",
        ` · set up by ${k.created_by_name || "?"}`, toggle);
    })) : h("p", { class: "empty" }, "No iPads or computers set up yet.");
    const st = h("select", null, ["BIRK", "BIKF", "BIAR"].map((c) => h("option", { value: c }, c)));
    const nm = h("input", { type: "text", maxlength: "60", placeholder: "e.g. BIRK front desk iPad" });
    const go = h("button", { class: "btn", type: "button" }, "Set up this device as a time clock");
    go.addEventListener("click", async () => {
      if (!confirm(`Make THIS device the ${st.value} time clock?\n\nYou’ll be signed out of the portal on this device, and it will show the kennitala number pad from then on.`)) return;
      go.disabled = true;
      const r = await db.rpc("register_kiosk", { p_station: st.value, p_name: nm.value.trim() || st.value + " iPad" });
      if (r.error) { go.disabled = false; ctx.setStatus(msg, r.error.message, true); return; }
      try { localStorage.setItem("iaa-kiosk-token", r.data); } catch (e) { go.disabled = false; ctx.setStatus(msg, "This browser can’t store the iPad key – check it isn’t in private browsing.", true); return; }
      try { await db.auth.signOut(); } catch (e) { /* carry on */ }
      location.href = "/kiosk.html";
    });
    // Trust this computer: staff sign in as themselves and clock in without a location check.
    const mine = trustedLocal();
    const st2 = h("select", null, ["BIRK", "BIKF", "BIAR"].map((c) => h("option", { value: c, selected: mine && mine.station === c }, c)));
    const nm2 = h("input", { type: "text", maxlength: "60", placeholder: "e.g. BIRK ops computer" });
    const trust = h("button", { class: "btn", type: "button" }, "Trust this computer");
    trust.addEventListener("click", async () => {
      const name = nm2.value.trim() || st2.value + " ops computer";
      if (!confirm(`Trust THIS computer as “${name}” at ${st2.value}?\n\nAnyone signed in to the portal in this browser will clock in and out as being at ${st2.value}, without a location check.`)) return;
      trust.disabled = true;
      const r = await db.rpc("register_trusted_computer", { p_station: st2.value, p_name: name });
      if (r.error) { trust.disabled = false; ctx.setStatus(msg, /function|schema cache/i.test(r.error.message) ? "Run database update 55 first." : r.error.message, true); return; }
      try { localStorage.setItem(TRUSTED_KEY, JSON.stringify({ token: r.data, station: st2.value, name: name })); }
      catch (e) { trust.disabled = false; ctx.setStatus(msg, "This browser can’t store the key – check it isn’t in private browsing.", true); return; }
      redraw();
    });
    const untrust = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Stop trusting this computer");
    untrust.addEventListener("click", () => {
      if (!confirm("Stop trusting this computer? Clock-ins here will check location again. Switch it off in the list above too.")) return;
      try { localStorage.removeItem(TRUSTED_KEY); } catch (e) { /* nothing stored */ }
      redraw();
    });
    const computers = h("div", { class: "trusted-computer" },
      h("h3", null, "Ops computers"),
      h("p", null, "Office computers often can’t find their location, so staff get asked for a reason every time. Trust a station’s ops computer and clock-ins on it are saved as at that station, with no location check. Set it up on the computer itself, in the browser staff use – you stay signed in."),
      mine
        ? h("p", { class: "notice" }, `This computer is trusted as ${mine.name} (${mine.station}). `, untrust)
        : h("div", null,
            h("div", { class: "form-grid" },
              h("label", { class: "field" }, h("span", null, "Station"), st2),
              h("label", { class: "field" }, h("span", null, "Name"), nm2)),
            trust));

    return h("details", { class: "panel" }, h("summary", null, `Time clock iPads and ops computers (${kiosks.filter((k) => k.active).length})`),
      list,
      h("h3", null, "iPads"),
      h("p", null, "A station iPad where staff clock in and out by typing their kennitala. Set it up on the iPad itself: sign in there, open this page and press the button. Kennitölur are added on the People page."),
      h("div", { class: "form-grid" },
        h("label", { class: "field" }, h("span", null, "Station"), st),
        h("label", { class: "field" }, h("span", null, "Name"), nm)),
      go,
      computers,
      msg,
      h("p", { class: "fineprint" }, "Lost or replaced iPad or computer? Switch it off in the list – it stops working straight away."));
  }

  // ---------------- Excel export ----------------
  function exportMonth(rows, ids, byPerson, nameOf) { return window.IAALoad.run("excel", () => exportMonthNow(rows, ids, byPerson, nameOf)); }
  function exportMonthNow(rows, ids, byPerson, nameOf) {
    if (!window.XLSX) { alert("The Excel library didn’t load – reload the page."); return; }
    const done = rows.filter((s) => s.clock_out);
    const summary = ids.filter((id) => totals(byPerson[id]).shifts).map((id) => {
      const t = totals(byPerson[id]);
      return { "Name": nameOf(id), "Shifts": t.shifts, "Hours worked": dec(t.worked), "Shift hours (up to 12 h each)": dec(t.shift), "Additional hours (beyond 12 h)": dec(t.extra), "Lunches": t.lunches };
    });
    const all = totals(rows);
    summary.push({ "Name": "Total", "Shifts": all.shifts, "Hours worked": dec(all.worked), "Shift hours (up to 12 h each)": dec(all.shift), "Additional hours (beyond 12 h)": dec(all.extra), "Lunches": all.lunches });
    const shifts = done.map((s) => ({
      "Name": nameOf(s.profile_id), "Date": new Date(s.clock_in).toLocaleDateString("en-CA", { timeZone: TZ }), "Clock in": clock(s.clock_in), "Clock out": clock(s.clock_out),
      "Clock-out date": new Date(s.clock_out).toLocaleDateString("en-CA", { timeZone: TZ }),
      "Lunches": s.lunches || 0, "Hours worked": dec(s.worked_minutes), "Shift hours": dec(s.shift_minutes), "Additional hours": dec(s.additional_minutes),
      "Location in": where(s, "in"), "Location out": where(s, "out"),
      "Corrected by": s.edited_by_name || "", "Note": s.staff_note || ""
    }));
    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.json_to_sheet(summary); ws1["!cols"] = [{ wch: 28 }, { wch: 8 }, { wch: 14 }, { wch: 28 }, { wch: 28 }, { wch: 10 }];
    const ws2 = XLSX.utils.json_to_sheet(shifts); ws2["!cols"] = [{ wch: 26 }, { wch: 11 }, { wch: 9 }, { wch: 9 }, { wch: 13 }, { wch: 11 }, { wch: 12 }, { wch: 11 }, { wch: 15 }, { wch: 30 }, { wch: 30 }, { wch: 16 }, { wch: 40 }];
    XLSX.utils.book_append_sheet(wb, ws1, "Monthly totals");
    XLSX.utils.book_append_sheet(wb, ws2, "Shifts");

    // Month overview: people down, days across, hours worked each day.
    const n = daysIn(month);
    const head = ["Name"].concat(Array.from({ length: n }, (_, i) => String(i + 1)), ["Shifts", "Hours worked", "Additional hours", "Lunches"]);
    const dayTot = new Array(n).fill(0);
    const grid = [head];
    ids.filter((id) => totals(byPerson[id]).shifts).forEach((id) => {
      const list = byPerson[id].filter((s) => s.clock_out), t = totals(list);
      const days = Array.from({ length: n }, (_, i) => {
        const m = list.filter((s) => dayOf(s.clock_in) === i + 1).reduce((a, s) => a + (s.worked_minutes || 0), 0);
        dayTot[i] += m;
        return m ? dec(m) : "";
      });
      grid.push([nameOf(id)].concat(days, [t.shifts, dec(t.worked), dec(t.extra), t.lunches]));
    });
    grid.push(["Total"].concat(dayTot.map((m) => (m ? dec(m) : "")), [all.shifts, dec(all.worked), dec(all.extra), all.lunches]));
    const ws3 = XLSX.utils.aoa_to_sheet(grid);
    ws3["!cols"] = [{ wch: 24 }].concat(Array.from({ length: n }, () => ({ wch: 5 })), [{ wch: 8 }, { wch: 13 }, { wch: 16 }, { wch: 9 }]);
    ws3["!freeze"] = { xSplit: 1, ySplit: 1 };
    XLSX.utils.book_append_sheet(wb, ws3, "Month overview");
    XLSX.writeFile(wb, `IAA hours ${month}.xlsx`);
  }

  // ---------------- Needs attention (management Home) ----------------
  async function attention(db) {
    const out = [];
    const r = await db.from("time_shifts").select("id, clock_in, clock_out, reviewed").or("clock_out.is.null,reviewed.eq.false");
    if (r.error) return out;
    const rows = r.data || [];
    const forgot = rows.filter((s) => !s.clock_out && minutesSince(s.clock_in) > FORGOT_AFTER).length;
    const review = rows.filter((s) => !s.reviewed).length;
    if (forgot) out.push(`${forgot} ${forgot === 1 ? "person has" : "people have"} been clocked in for over 13 hours – forgot to clock out?`);
    if (review) out.push(`${review} ${review === 1 ? "shift" : "shifts"} to review (location not confirmed or a correction request)`);
    const rq = await db.from("time_requests").select("id").eq("status", "pending");
    const nReq = rq.error ? 0 : (rq.data || []).length;
    if (nReq) out.push(`${nReq} missed-shift ${nReq === 1 ? "request" : "requests"} to approve`);
    return out;
  }

  window.IAAClock = { render, homePanel, attention };
})();
