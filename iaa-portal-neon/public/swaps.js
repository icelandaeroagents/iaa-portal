/* Iceland Aero Agents – Staff Portal
   Requests → Shift swaps (#/requests/swaps).
   1. Someone asks a colleague to swap shifts (their date for the colleague's
      date) or to cover a shift (no date in return).
   2. The colleague accepts or declines.
   3. Management approves or declines. On approval the database swaps the two
      people in the roster editor; management then publishes the roster.
   Needs database update 47. */
(function () {
  "use strict";

  const STATUS = {
    waiting_colleague: ["Waiting for colleague", "chip-leave-pending"],
    colleague_declined: ["Colleague declined", "chip-leave-declined"],
    waiting_management: ["Waiting for management", "chip-leave-pending"],
    approved: ["Approved", "chip-leave-approved"],
    declined: ["Declined by management", "chip-leave-declined"],
    cancelled: ["Cancelled", "chip-leave-cancelled"]
  };
  let notice = null;
  let histShow = "approved";   // management history: "approved" or "all"
  let histSince = 3;           // months back, or 0 for all time

  const fmt = (d) => new Date(String(d).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Atlantic/Reykjavik" });
  const first = (n) => String(n || "").split(" ")[0];
  function what(s) {
    return s.colleague_date
      ? `${first(s.requester_name)} works ${fmt(s.colleague_date)} instead of ${first(s.colleague_name)} · ${first(s.colleague_name)} works ${fmt(s.requester_date)} instead of ${first(s.requester_name)}`
      : `${first(s.colleague_name)} covers ${first(s.requester_name)}’s shift on ${fmt(s.requester_date)}`;
  }

  async function render(main, ctx, tabsNode) {
    const { h, fill, pageHead, db, state, setStatus } = ctx;
    const me = state.profile.id, isMgmt = state.profile.role === "management";
    const redraw = () => render(main, ctx, tabsNode);
    fill(main, pageHead("Requests"), tabsNode, h("p", { class: "empty" }, "Loading…"));
    const [sr, cr] = await Promise.all([
      db.from("shift_swaps").select("*").order("created_at", { ascending: false }).limit(isMgmt ? 2000 : 200),
      db.rpc("colleagues")
    ]);
    if (sr.error) { fill(main, pageHead("Requests"), tabsNode, h("p", { class: "notice is-error" }, "Shift swaps aren’t set up yet (database update 47).")); return; }
    const swaps = sr.data || [], colleagues = (cr.data || []).filter((c) => c.id !== me);
    const status = h("p", { class: "status", role: "status" });

    async function setTo(s, to, extra, okText) {
      const r = await db.from("shift_swaps").update(Object.assign({ status: to }, extra || {})).eq("id", s.id).select("*");
      if (r.error) { setStatus(status, r.error.message, true); return; }
      const row = (r.data || [])[0] || {};
      if (to === "approved") {
        notice = row.roster_changes
          ? { text: `Approved. The roster editor has been updated (${row.roster_changes} ${row.roster_changes === 1 ? "entry" : "entries"}) – publish the roster so staff see it.`, link: true }
          : { text: "Approved. These dates weren’t found in the roster editor (for example an uploaded Excel roster), so please update the roster by hand.", link: true };
      } else notice = { text: okText };
      redraw();
    }
    const chip = (s) => h("span", { class: "chip " + (STATUS[s.status] || ["", ""])[1] }, (STATUS[s.status] || [s.status])[0]);

    // ---- ask for a swap ----
    const myDate = h("input", { type: "date", min: today(), required: true });
    const who = h("select", { required: true }, h("option", { value: "" }, "Choose a colleague…"), colleagues.map((c) => h("option", { value: c.id }, c.name)));
    const theirDate = h("input", { type: "date", min: today() });
    const msg = h("input", { type: "text", maxlength: "300", placeholder: "e.g. Family event on the 3rd" });
    const send = h("button", { class: "btn", type: "button" }, "Send request");
    const formMsg = h("p", { class: "status", role: "status" });
    send.addEventListener("click", async () => {
      if (!myDate.value) { setStatus(formMsg, "Choose the date of your shift.", true); return; }
      if (!who.value) { setStatus(formMsg, "Choose a colleague.", true); return; }
      send.disabled = true;
      const r = await db.from("shift_swaps").insert({ requester_date: myDate.value, colleague_id: who.value, colleague_date: theirDate.value || null, message: msg.value.trim() || null });
      send.disabled = false;
      if (r.error) { setStatus(formMsg, r.error.message, true); return; }
      notice = { text: `Request sent to ${who.options[who.selectedIndex].text}. They’ll see it on their Home page and here.` };
      redraw();
    });
    const askPanel = h("details", { class: "panel", open: !swaps.length || null },
      h("summary", null, "Ask to swap or cover a shift"),
      h("p", null, "Your colleague accepts first, then management approves. Once approved, the roster is updated."),
      h("div", { class: "form-grid" },
        h("label", { class: "field" }, h("span", null, "Your shift (date)"), myDate),
        h("label", { class: "field" }, h("span", null, "Colleague"), who),
        h("label", { class: "field" }, h("span", null, "Their shift you’ll work (date)"), theirDate, h("span", { class: "sub" }, "Leave empty if they’re just covering your shift")),
        h("label", { class: "field field-wide" }, h("span", null, "Message (optional)"), msg)),
      send, formMsg);

    // ---- waiting for me (as the colleague) ----
    const forMe = swaps.filter((s) => s.colleague_id === me && s.status === "waiting_colleague");
    const forMePanel = forMe.length ? h("section", { class: "panel panel-attention", "aria-labelledby": "sw-me" },
      h("h2", { id: "sw-me" }, `Waiting for your answer (${forMe.length})`),
      h("ul", { class: "clock-list" }, forMe.map((s) => {
        const yes = h("button", { class: "btn btn-small", type: "button" }, "Accept");
        const no = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Decline");
        yes.addEventListener("click", () => setTo(s, "waiting_management", null, "Accepted – it now goes to management for approval."));
        no.addEventListener("click", () => setTo(s, "colleague_declined", null, `Declined – ${first(s.requester_name)} can see your answer.`));
        return h("li", null, h("b", null, s.requester_name), " asks: ", what(s),
          s.message ? h("div", null, "“", h("i", null, s.message), "”") : null, h("div", { class: "row" }, yes, no));
      }))) : null;

    // ---- management: waiting for approval ----
    let mgmtPanel = null;
    if (isMgmt) {
      const waiting = swaps.filter((s) => s.status === "waiting_management" || s.status === "waiting_colleague");
      mgmtPanel = h("section", { class: "panel panel-management", "aria-labelledby": "sw-mg" },
        h("h2", { id: "sw-mg" }, `To approve (${waiting.filter((s) => s.status === "waiting_management").length})`),
        waiting.length ? h("ul", { class: "clock-list" }, waiting.map((s) => {
          const note = h("input", { type: "text", maxlength: "300", placeholder: "Note (optional)" });
          const ok = h("button", { class: "btn btn-small", type: "button", disabled: s.status !== "waiting_management" || null }, "Approve");
          const no = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Decline");
          ok.addEventListener("click", () => { if (confirm(`Approve? ${what(s)}.`)) setTo(s, "approved", { decision_note: note.value.trim() || null }); });
          no.addEventListener("click", () => setTo(s, "declined", { decision_note: note.value.trim() || null }, "Declined."));
          return h("li", null, h("b", null, `${s.requester_name} ↔ ${s.colleague_name}`), " ", chip(s),
            h("div", null, what(s)), s.message ? h("div", null, "“", h("i", null, s.message), "”") : null,
            s.status === "waiting_colleague" ? h("div", { class: "fineprint" }, `${first(s.colleague_name)} hasn’t answered yet.`) : null,
            h("div", { class: "row" }, note, ok, no));
        })) : h("p", { class: "empty" }, "Nothing waiting."));
    }

    // ---- history: mine (or everyone's for management) ----
    const shown = swaps.filter((s) => isMgmt || s.requester_id === me || s.colleague_id === me)
      .filter((s) => !(s.colleague_id === me && s.status === "waiting_colleague"))
      .filter((s) => !(isMgmt && (s.status === "waiting_management" || s.status === "waiting_colleague")));
    const list = isMgmt ? historyPanel(ctx, swaps, redraw) : h("section", { class: "panel", "aria-labelledby": "sw-all" },
      h("h2", { id: "sw-all" }, "Your swaps"),
      shown.length ? h("ul", { class: "clock-list" }, shown.map((s) => {
        const cancel = s.requester_id === me && (s.status === "waiting_colleague" || s.status === "waiting_management")
          ? h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Cancel request") : null;
        if (cancel) cancel.addEventListener("click", () => { if (confirm("Cancel this request?")) setTo(s, "cancelled", null, "Request cancelled."); });
        return h("li", null, chip(s), " ", what(s),
          s.decision_note ? h("div", { class: "fineprint" }, `${s.decided_by_name}: “${s.decision_note}”`) : (s.decided_by_name ? h("div", { class: "fineprint" }, `By ${s.decided_by_name}`) : null),
          cancel);
      })) : h("p", { class: "empty" }, "No swaps yet."));

    const n = notice; notice = null;
    fill(main, pageHead("Requests"), tabsNode,
      n ? h("p", { class: "notice" }, n.text, n.link && isMgmt ? [" ", h("a", { href: "#/roster/edit" }, "Open the roster editor")] : null) : null,
      forMePanel, mgmtPanel, askPanel, list, status);
  }

  // ---- management: history of every swap ----
  const stamp = (ts) => ts ? new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Atlantic/Reykjavik" }) : "–";
  function historyPanel(ctx, swaps, redraw) {
    const { h } = ctx;
    const since = histSince ? new Date(Date.now() - histSince * 31 * 86400000).toISOString() : "";
    const rows = swaps
      .filter((s) => histShow === "all" || s.status === "approved")
      .filter((s) => !since || (s.decided_at || s.created_at) >= since);
    const show = h("select", { "aria-label": "Which swaps" },
      h("option", { value: "approved", selected: histShow === "approved" || null }, "Approved swaps"),
      h("option", { value: "all", selected: histShow === "all" || null }, "All requests"));
    const period = h("select", { "aria-label": "Period" },
      [[3, "Last 3 months"], [12, "Last 12 months"], [0, "All time"]].map(([v, t]) => h("option", { value: String(v), selected: histSince === v || null }, t)));
    show.addEventListener("change", () => { histShow = show.value; redraw(); });
    period.addEventListener("change", () => { histSince = +period.value; redraw(); });
    const dl = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Download as Excel");
    dl.addEventListener("click", () => exportHistory(rows));
    return h("section", { class: "panel", "aria-labelledby": "sw-hist" },
      h("h2", { id: "sw-hist" }, `Swap history (${rows.length})`),
      h("div", { class: "row" }, show, period, rows.length ? dl : null),
      rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table sw-history cards-on-phone" },
        h("thead", null, h("tr", null, ["Asked", "Swap", "What changed", "Status", "Colleague answered", "Decided", "Roster editor"].map((x) => h("th", null, x)))),
        h("tbody", null, rows.map((s) => h("tr", null,
          h("td", null, stamp(s.created_at)),
          h("td", null, h("b", null, window.IAAPersonLink ? window.IAAPersonLink(h, s.requester_id, s.requester_name) : s.requester_name), " ↔ ", h("b", null, window.IAAPersonLink ? window.IAAPersonLink(h, s.colleague_id, s.colleague_name) : s.colleague_name), s.message ? h("div", { class: "fineprint" }, "“" + s.message + "”") : null),
          h("td", null, what(s)),
          h("td", null, h("span", { class: "chip " + (STATUS[s.status] || ["", ""])[1] }, (STATUS[s.status] || [s.status])[0])),
          h("td", null, stamp(s.colleague_answered_at)),
          h("td", null, s.decided_at ? `${s.decided_by_name || "?"}, ${stamp(s.decided_at)}` : "–", s.decision_note ? h("div", { class: "fineprint" }, "“" + s.decision_note + "”") : null),
          h("td", null, s.status !== "approved" ? "–" : s.roster_changes ? `Updated (${s.roster_changes})` : "Not found – update by hand"))))))
        : h("p", { class: "empty" }, histShow === "approved" ? "No approved swaps in this period." : "No swap requests in this period."));
  }

  // The Excel tool loads on first use (lazy.js).
  function exportHistory(rows) { return window.IAALoad.run("excel", () => exportHistoryNow(rows)); }
  function exportHistoryNow(rows) {
    if (!window.XLSX) { alert("The Excel library didn’t load – reload the page."); return; }
    const day = (d) => (d ? String(d).slice(0, 10) : "");
    const data = rows.map((s) => ({
      "Asked": stamp(s.created_at), "Asked by": s.requester_name, "Their shift": day(s.requester_date),
      "Colleague": s.colleague_name, "Colleague’s shift": s.colleague_date ? day(s.colleague_date) : "(cover)",
      "Message": s.message || "", "Status": (STATUS[s.status] || [s.status])[0],
      "Colleague answered": s.colleague_answered_at ? stamp(s.colleague_answered_at) : "",
      "Decided by": s.decided_by_name || "", "Decided": s.decided_at ? stamp(s.decided_at) : "", "Note": s.decision_note || "",
      "Roster editor": s.status !== "approved" ? "" : s.roster_changes ? `Updated (${s.roster_changes})` : "Not found – updated by hand"
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    ws["!cols"] = [{ wch: 20 }, { wch: 22 }, { wch: 12 }, { wch: 22 }, { wch: 16 }, { wch: 30 }, { wch: 22 }, { wch: 20 }, { wch: 20 }, { wch: 20 }, { wch: 30 }, { wch: 24 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Shift swaps");
    XLSX.writeFile(wb, `IAA shift swaps ${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  // For Home: swaps waiting for this person, and (management) waiting for approval.
  async function attention(ctx) {
    const me = ctx.state.profile.id;
    const r = await ctx.db.from("shift_swaps").select("id, colleague_id, status").in("status", ["waiting_colleague", "waiting_management"]);
    if (r.error) return [];
    const rows = r.data || [], out = [];
    const mine = rows.filter((s) => s.colleague_id === me && s.status === "waiting_colleague").length;
    if (mine) out.push(`${mine} shift swap ${mine === 1 ? "request is" : "requests are"} waiting for your answer`);
    if (ctx.state.profile.role === "management") {
      const m = rows.filter((s) => s.status === "waiting_management").length;
      if (m) out.push(`${m} shift ${m === 1 ? "swap" : "swaps"} to approve`);
    }
    return out;
  }

  window.IAASwaps = { render, attention };
})();
