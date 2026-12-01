/* Iceland Aero Agents – Staff Portal
   Header display: the next arrival and next departure at each of your airports,
   rotating every few seconds (December 2026). Same rules as the old ops board:
   only flights with Ready to Sync ticked; cancelled (red X) and other agents'
   flights (pink X) are left out; flights the icon says have landed or departed
   are skipped. Data comes from the portal's flights table (synced from Notion
   every 10 minutes) and is re-read every 5 minutes. Click a line to open the
   flight on the Ramp page. */
(function () {
  const TZ = "Atlantic/Reykjavik";
  const ROTATE_MS = 6000, REFRESH_MS = 5 * 60 * 1000, WINDOW_H = 36;
  const STATIONS = ["BIRK", "BIKF", "BIAR"];
  // What each icon says about the flight (names as the Notion sync stores them).
  const PHASE = { arrivals_green: "expected", "first-aid_red": "expected", departures_red: "landed", temple_red: "landed",
    "circle-dashed_orange": "landed", circle_red: "departed", verified_green: "departed" };
  const TAGS = { fuel: "Fuel stop", "first-aid": "Ambulance", "circle-dashed": "AOG", temple: "Hangar" };
  const HIDDEN = ["close_pink"];                                   // handled by another agent

  let flights = null, loadedAt = 0, loading = null, index = 0, timer = null, refreshTimer = null, paused = false;

  const isCancelled = (icon) => !!icon && /^close_/.test(icon) && HIDDEN.indexOf(icon) === -1;
  const icao = (s) => { const m = String(s || "").toUpperCase().match(/\b[A-Z]{4}\b/); return m ? m[0] : String(s || "").trim().slice(0, 6); };
  const dayIso = (d) => d.toLocaleDateString("en-CA", { timeZone: TZ });
  const hhmm = (d) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: TZ });
  function when(d) {
    const today = dayIso(new Date()), tomorrow = dayIso(new Date(Date.now() + 86400000));
    const day = dayIso(d);
    if (day === today) return hhmm(d);
    if (day === tomorrow) return "tomorrow " + hhmm(d);
    return d.toLocaleDateString("en-GB", { weekday: "short", timeZone: TZ }) + " " + hhmm(d);
  }
  function rel(d) {
    const m = Math.round((d.getTime() - Date.now()) / 60000);
    if (Math.abs(m) <= 5) return "now";
    if (m < 0) return "due " + Math.abs(m) + " min ago";
    if (m < 60) return "in " + m + " min";
    const h = Math.floor(m / 60), r = m % 60;
    return h < 24 ? `in ${h} h${r ? " " + String(r).padStart(2, "0") : ""}` : "";
  }

  async function load(ctx) {
    if (loading) return loading;
    loading = (async () => {
      const from = new Date(Date.now() - 60 * 60000).toISOString(), to = new Date(Date.now() + WINDOW_H * 3600000).toISOString();
      const range = `and(arrival.gte."${from}",arrival.lte."${to}"),and(departure.gte."${from}",departure.lte."${to}")`;
      let r = await ctx.db.from("flights").select("id, station, name, registration, aircraft_type, origin, destination, arrival, departure, ready, icon").or(range);
      if (r.error) r = await ctx.db.from("flights").select("id, station, name, registration, aircraft_type, origin, destination, arrival, departure").or(range);  // before update 52
      if (!r.error) { flights = r.data || []; loadedAt = Date.now(); }
      loading = null;
    })();
    return loading;
  }

  // The next arrival and next departure at each station, in station order.
  function items(stations) {
    const now = Date.now(), out = [];
    const usable = (f) => f.ready !== false && HIDDEN.indexOf(f.icon) === -1 && !isCancelled(f.icon);
    stations.forEach((st) => {
      const here = (flights || []).filter((f) => f.station === st && usable(f));
      const phase = (f) => PHASE[f.icon] || null;
      const arr = here.filter((f) => f.arrival && new Date(f.arrival).getTime() >= now - 3600000 && phase(f) !== "landed" && phase(f) !== "departed")
        .sort((a, b) => new Date(a.arrival) - new Date(b.arrival))[0];
      const dep = here.filter((f) => f.departure && new Date(f.departure).getTime() >= now - 3600000 && phase(f) !== "departed")
        .sort((a, b) => new Date(a.departure) - new Date(b.departure))[0];
      if (arr) out.push({ st, kind: "arr", f: arr, t: new Date(arr.arrival) });
      if (dep) out.push({ st, kind: "dep", f: dep, t: new Date(dep.departure) });
    });
    return out;
  }

  function line(h, it) {
    const f = it.f, reg = f.registration || String(f.name || "Flight").split("/")[0].trim();
    const tagName = String(f.icon || "").replace(/_[a-z]+$/, "");
    const tag = TAGS[tagName] || "";
    const place = it.kind === "arr" ? (icao(f.origin) ? "from " + icao(f.origin) : "") : (icao(f.destination) ? "to " + icao(f.destination) : "");
    const onGround = it.kind === "dep" && PHASE[f.icon] === "landed";
    const r = rel(it.t);
    return h("a", { class: "ticker-line", href: "#/ramp/" + f.id, title: "Open " + reg + " on the Ramp page" },
      h("span", { class: "ticker-st" }, it.st),
      h("span", { class: "ticker-kind ticker-" + it.kind }, it.kind === "arr" ? "↓ Next arrival" : "↑ Next departure"),
      h("b", { class: "ticker-time" }, when(it.t)),
      h("span", { class: "ticker-what" }, [reg, f.aircraft_type].filter(Boolean).join(" "), place ? " " + place : ""),
      tag ? h("span", { class: "ticker-tag" }, tag) : null,
      onGround ? h("span", { class: "ticker-tag is-ground" }, "On ground") : null,
      r ? h("span", { class: "ticker-rel" }, r) : null);
  }

  function draw(el, ctx) {
    const mine = (ctx.state.profile.station_codes || []).filter((s) => STATIONS.indexOf(s) !== -1);
    const list = items(mine.length ? mine : STATIONS);
    el.replaceChildren();
    if (!flights) return;
    if (!list.length) { el.append(ctx.h("span", { class: "ticker-line is-empty" }, "No upcoming flights")); return; }
    index = index % list.length;
    const node = line(ctx.h, list[index]);
    node.classList.add("is-in");
    el.append(node);
    if (list.length > 1) el.append(ctx.h("span", { class: "ticker-dots", "aria-hidden": "true" }, list.map((x, i) => ctx.h("i", { class: i === index ? "is-on" : null }))));
  }

  function mount(el, ctx) {
    if (!el || !ctx || !ctx.db) return;
    clearInterval(timer); clearInterval(refreshTimer);
    el.addEventListener("mouseenter", () => { paused = true; });
    el.addEventListener("mouseleave", () => { paused = false; });
    el.addEventListener("focusin", () => { paused = true; });
    el.addEventListener("focusout", () => { paused = false; });
    const show = () => {
      if (!document.body.contains(el)) { if (el.dataset.mounted) { clearInterval(timer); clearInterval(refreshTimer); } return; }
      el.dataset.mounted = "1"; draw(el, ctx);
    };
    if (flights) draw(el, ctx);
    if (!flights || Date.now() - loadedAt > REFRESH_MS) load(ctx).then(() => draw(el, ctx));
    timer = setInterval(() => { if (!paused && document.visibilityState === "visible") { index++; show(); } }, ROTATE_MS);
    refreshTimer = setInterval(() => { if (document.visibilityState === "visible") load(ctx).then(show); }, REFRESH_MS);
  }

  // A card for Home on phones: every airport's next arrival and departure at once.
  function card(ctx) {
    const h = ctx.h;
    const body = h("div", { class: "nf-list" }, h("p", { class: "empty" }, "Loading flights…"));
    const sec = h("section", { class: "panel phone-only next-flights", "aria-labelledby": "nf-h" },
      h("div", { class: "nf-head" }, h("h2", { id: "nf-h" }, "Next flights"), h("a", { href: "#/ramp" }, "Ramp ›")), body);
    const draw = () => {
      const mine = (ctx.state.profile.station_codes || []).filter((s) => STATIONS.indexOf(s) !== -1);
      const list = items(mine.length ? mine : STATIONS);
      body.replaceChildren();
      if (!list.length) { body.append(h("p", { class: "empty" }, "No upcoming flights.")); return; }
      list.forEach((it) => {
        const f = it.f, reg = f.registration || String(f.name || "Flight").split("/")[0].trim();
        const place = it.kind === "arr" ? (icao(f.origin) ? "from " + icao(f.origin) : "") : (icao(f.destination) ? "to " + icao(f.destination) : "");
        const r = rel(it.t), onGround = it.kind === "dep" && PHASE[f.icon] === "landed";
        body.append(h("a", { class: "nf-row", href: "#/ramp/" + f.id },
          h("span", { class: "ticker-st" }, it.st),
          h("b", { class: "nf-time ticker-" + it.kind }, (it.kind === "arr" ? "↓ " : "↑ ") + when(it.t)),
          h("span", { class: "nf-what" }, h("b", null, reg), " ", [f.aircraft_type, place].filter(Boolean).join(" ")),
          onGround ? h("span", { class: "ticker-tag is-ground" }, "On ground") : r ? h("span", { class: "ticker-rel" }, r) : null));
      });
    };
    if (flights) draw();
    load(ctx).then(draw);
    return sec;
  }

  window.IAATicker = { mount: mount, card: card };
})();
