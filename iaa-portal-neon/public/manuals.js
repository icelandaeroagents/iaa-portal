/* Iceland Aero Agents – Staff Portal
   Manuals (#/manuals): the company's controlled documents (Ground Handling
   Manual parts, SMS Manual, policies and programmes). Management imports
   the Word files from the Manuals folder in Google Drive, or uploads them.
   Each is shown as a readable page with a download of the original, and is
   visible either to management only or to all staff.

   Approval (database update 58): each version is signed in three steps –
   owner review, compliance check (Quality & Compliance Manager), approval
   (Accountable Manager, which sets the issue date). A changed file is a new
   draft and is signed again. Approved versions are filed in Google Drive
   with an approval record. */

(function () {
  "use strict";

  let notice = null;
  window.IAAManuals = { render: render };

  function go(hash) {
    if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
    else location.hash = hash;
  }
  function fmt(v) { return new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function takeNotice(h) {
    if (!notice) return null;
    const n = h("p", { class: notice.isError ? "notice is-error" : "notice" }, notice.text);
    notice = null;
    return n;
  }
  const AUDIENCE = { management: "Management only", all: "All staff" };
  const STEPS = [
    { key: "owner", label: "Owner review", who: "Document owner", button: "Sign owner review",
      statement: "Reviewed by the document owner: the content is correct, complete and matches how we work." },
    { key: "compliance", label: "Compliance check", who: "Quality & Compliance Manager", button: "Sign compliance check",
      statement: "Checked by the Quality & Compliance Manager against Regulation (EU) 2025/20 and Icelandic Regulation 75/2016." },
    { key: "approval", label: "Approval", who: "Accountable Manager", button: "Approve and issue",
      statement: "Approved for issue by the Accountable Manager. The issue date is the date of approval." }
  ];
  const STATUS = { draft: "Draft", in_review: "In review", changes: "Changes requested", approved: "Approved" };
  const STATUS_CHIP = { draft: "chip-none", in_review: "chip-status-under_review", changes: "chip-fail", approved: "chip-pass" };
  const SHARED = ["admin@iaa.is", "ops@iaa.is"];
  const nameOf = (p) => (p ? (p.full_name || p.email) : null);

  // Approval data for a set of manuals (management only; quietly empty before update 58).
  async function approvalData(ctx, ids) {
    const [sg, rl, pp] = await Promise.all([
      ids && ids.length === 1
        ? ctx.db.from("manual_signatures").select("*").eq("manual_id", ids[0]).order("signed_at")
        : ctx.db.from("manual_signatures").select("*").order("signed_at"),
      ctx.db.from("manual_roles").select("post, profile_id"),
      ctx.db.from("profiles").select("id, email, full_name, job_title, role, active").eq("role", "management")
    ]);
    const roles = {};
    (rl.error ? [] : rl.data || []).forEach((r) => { roles[r.post] = r.profile_id; });
    const people = (pp.error ? [] : pp.data || []).filter((p) => p.active !== false);
    return { ready: !sg.error && !rl.error, sigs: sg.error ? [] : sg.data || [], roles: roles, people: people };
  }
  // Where a manual's current version stands: what is signed, and who signs next.
  function progress(m, ad) {
    const live = ad.sigs.filter((x) => x.manual_id === m.id && x.content_hash === m.content_hash && !x.void_at && x.step !== "changes");
    const signed = {};
    live.forEach((x) => { signed[x.step] = x; });
    const holder = { owner: m.owner_id || null, compliance: ad.roles.compliance || null, approval: ad.roles.accountable || null };
    const next = m.status === "approved" ? null : STEPS.find((st) => !signed[st.key]) || null;
    return { signed: signed, holder: holder, next: next, count: STEPS.filter((st) => signed[st.key]).length };
  }
  const canSign = (me, pr) => !!(pr.next && SHARED.indexOf(String(me.email).toLowerCase()) === -1 &&
    (pr.holder[pr.next.key] ? pr.holder[pr.next.key] === me.id : pr.next.key === "owner"));
  function statusChip(h, m, pr) {
    const st = m.status || "draft";
    const label = st === "approved" ? "Approved" + (m.issue_date ? " " + fmt(m.issue_date) : "")
      : st === "in_review" && pr ? `In review · ${pr.count} of 3 signed` : STATUS[st] || st;
    return h("span", { class: "chip " + (STATUS_CHIP[st] || "chip-none") }, label);
  }

  // Keep only ordinary document formatting from the converted Word file.
  const ALLOWED = new Set(["P", "BR", "STRONG", "B", "EM", "I", "U", "S", "SUP", "SUB", "A", "UL", "OL", "LI",
    "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "IMG", "BLOCKQUOTE", "SPAN"]);
  function safeFragment(html) {
    const doc = new DOMParser().parseFromString("<div>" + html + "</div>", "text/html");
    const root = doc.body.firstChild;
    (function walk(node) {
      Array.from(node.childNodes).forEach(function (child) {
        if (child.nodeType === 1) {
          if (!ALLOWED.has(child.tagName)) {
            if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED"].indexOf(child.tagName) !== -1) { child.remove(); return; }
            walk(child);
            child.replaceWith.apply(child, Array.from(child.childNodes));
            return;
          }
          Array.from(child.attributes).forEach(function (a) {
            const n = a.name.toLowerCase();
            const keep =
              (n === "href" && child.tagName === "A" && /^(https?:|mailto:|tel:)/i.test(a.value)) ||
              (n === "src" && child.tagName === "IMG" && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(a.value)) ||
              (n === "alt" && child.tagName === "IMG") ||
              ((n === "colspan" || n === "rowspan") && /^\d+$/.test(a.value));
            if (!keep) child.removeAttribute(a.name);
          });
          if (child.tagName === "A") { child.setAttribute("target", "_blank"); child.setAttribute("rel", "noopener"); }
          walk(child);
        } else if (child.nodeType !== 3) {
          child.remove();
        }
      });
    })(root);
    const frag = document.createDocumentFragment();
    while (root.firstChild) frag.appendChild(root.firstChild);
    Array.from(frag.querySelectorAll("table")).forEach(function (t) {
      const wrap = document.createElement("div");
      wrap.className = "table-wrap";
      t.replaceWith(wrap);
      wrap.appendChild(t);
    });
    return frag;
  }

  async function render(main, ctx) {
    const isManagement = ctx.state.profile.role === "management";
    const part = (location.hash.match(/^#\/manuals\/([^/?]+)/) || [])[1];
    if (part === "upload" && isManagement) return showUpload(main, ctx, null);
    if (part === "hazards") return showHazards(main, ctx);
    if (part && /^\d+$/.test(part)) return showManual(main, ctx, parseInt(part, 10));
    return showList(main, ctx);
  }

  async function showList(main, ctx) {
    const { h, fill, pageHead, state, setStatus } = ctx;
    const me = state.profile;
    const isManagement = me.role === "management";
    fill(main, pageHead("Manuals"), h("p", { class: "empty" }, "Loading…"));
    let res = await ctx.db.from("manuals").select("id, title, reference, revision, audience, updated_at, sort_order, status, content_hash, owner_id, owner_post, issue_date, approved_revision").order("sort_order").order("title");
    if (res.error && /status|content_hash|owner/.test(res.error.message || "")) {
      res = await ctx.db.from("manuals").select("id, title, reference, revision, audience, updated_at, sort_order").order("sort_order").order("title");
    }
    if (res.error) throw res.error;
    const list = res.data || [];
    const ad = isManagement ? await approvalData(ctx) : { ready: false, sigs: [], roles: {}, people: [] };
    const prog = {};
    list.forEach((m) => { prog[m.id] = ad.ready ? progress(m, ad) : null; });

    let approvals = null, importPanel = null;
    if (isManagement && ad.ready) {
      const mine = list.filter((m) => prog[m.id] && canSign(me, prog[m.id]));
      const approved = list.filter((m) => m.status === "approved").length;
      const pick = (post) => h("select", { id: "mn-role-" + post },
        h("option", { value: "" }, "Choose…"),
        ad.people.filter((p) => SHARED.indexOf(String(p.email).toLowerCase()) === -1)
          .map((p) => h("option", { value: p.id, selected: ad.roles[post] === p.id }, nameOf(p))));
      const am = pick("accountable"), qc = pick("compliance");
      const rStatus = h("p", { class: "status", role: "status" });
      const saveRoles = h("button", { class: "btn btn-small btn-quiet", type: "button", onclick: async function () {
        for (const [post, sel] of [["accountable", am], ["compliance", qc]]) {
          if (!sel.value || sel.value === (ad.roles[post] || "")) continue;
          const r = await ctx.db.rpc("set_manual_role", { p_post: post, p_profile_id: sel.value });
          if (r.error) { setStatus(rStatus, r.error.message, true); return; }
        }
        notice = { text: "Approvers saved." };
        showList(main, ctx);
      } }, "Save");
      approvals = h("section", { class: "panel panel-management", "aria-labelledby": "mn-appr" },
        h("h2", { id: "mn-appr" }, mine.length ? `Waiting for your signature: ${mine.length}` : "Approvals"),
        h("p", null, `${approved} of ${list.length} manuals approved. Each version is signed in order: owner review, compliance check, then approval by the Accountable Manager, which sets the issue date.`),
        mine.length ? h("ul", { class: "module-list is-ref is-cards" }, mine.map((m) => h("li", null, h("a", { href: "#/manuals/" + m.id },
          h("span", { class: "module-code" }, m.reference || "–"),
          h("span", { class: "module-text" }, h("span", { class: "section-title" }, m.title),
            h("span", { class: "section-desc" }, "Next: " + prog[m.id].next.label + (m.revision ? " · revision " + m.revision : ""))),
          statusChip(h, m, prog[m.id]))))) : null,
        h("details", null,
          h("summary", null, "Who approves"),
          h("div", { class: "form-grid" },
            h("div", { class: "field" }, h("label", { for: "mn-role-accountable" }, "Accountable Manager"), am),
            h("div", { class: "field" }, h("label", { for: "mn-role-compliance" }, "Quality & Compliance Manager"), qc)),
          h("p", { class: "fineprint" }, "The document owner of each manual is set on the manual’s page. Shared accounts can’t sign."),
          h("div", { class: "row" }, saveRoles), rStatus));

      const iStatus = h("p", { class: "status", role: "status" });
      const importBtn = h("button", { class: "btn btn-quiet", type: "button", onclick: async function () {
        importBtn.disabled = true;
        setStatus(iStatus, "Reading the Manuals folder in Google Drive… this can take a minute.");
        const req = await ctx.db.rpc("request_manual_import");
        if (req.error) { setStatus(iStatus, req.error.message, true); importBtn.disabled = false; return; }
        const job = Array.isArray(req.data) ? req.data[0] : req.data;
        await fetch("/api/manual-import", { method: "POST" }).then((r) => r.json()).catch(() => ({}));
        let row = null;
        for (let i = 0; i < 40; i++) {
          const r = await ctx.db.from("manual_imports").select("*").eq("id", job.id);
          row = (r.data || [])[0];
          if (row && (row.status === "done" || row.status === "failed")) break;
          if (i % 5 === 4) fetch("/api/manual-import", { method: "POST" }).catch(() => {});
          await new Promise((ok) => setTimeout(ok, 3000));
        }
        importBtn.disabled = false;
        if (!row || row.status === "waiting" || row.status === "running") { setStatus(iStatus, "Still importing – come back in a minute."); return; }
        if (row.status === "failed") { setStatus(iStatus, "Import failed: " + (row.error || "unknown problem"), true); return; }
        const x = row.result || {};
        const parts = [];
        if ((x.added || []).length) parts.push(`Added: ${x.added.join(", ")}.`);
        if ((x.updated || []).length) parts.push(`Updated (now drafts to sign again): ${x.updated.join(", ")}.`);
        if (!parts.length) parts.push("Everything is up to date.");
        if ((x.problems || []).length) parts.push(`Problems: ${x.problems.join("; ")}`);
        await ctx.logEvent("manuals_imported", { added: (x.added || []).length, updated: (x.updated || []).length });
        notice = { text: parts.join(" "), isError: !!(x.problems || []).length };
        showList(main, ctx);
      } }, "Import from Google Drive");
      importPanel = h("div", null, h("div", { class: "row" }, importBtn), iStatus);
    }

    fill(main,
      h("div", { class: "page-head page-head-row" },
        h("div", null, h("h1", null, "Manuals"),
          h("p", null, isManagement
            ? "The company’s controlled documents. Import them from the Manuals folder in Google Drive, sign them off here, and choose who can see each one."
            : "Company manuals shared with staff. The policies you need to confirm are under Policies.")),
        isManagement ? h("a", { class: "btn", href: "#/manuals/upload" }, "Upload manual") : null),
      takeNotice(h),
      importPanel,
      approvals,
      h("section", { class: "panel panel-plain" },
        h("ul", { class: "module-list is-ref is-cards" }, h("li", null, h("a", { href: "#/manuals/hazards" },
          h("span", { class: "module-code" }, "Live"),
          h("span", { class: "module-text" }, h("span", { class: "section-title" }, "Hazards and controls"),
            h("span", { class: "section-desc" }, "The hazards in our work and the controls you must follow, from the risk register")))))),
      h("section", { class: "panel panel-plain" },
        list.length
          ? h("ul", { class: "module-list is-ref is-cards" }, list.map((m) => h("li", null, h("a", { href: "#/manuals/" + m.id },
              h("span", { class: "module-code" }, m.reference || "–"),
              h("span", { class: "module-text" }, h("span", { class: "section-title" }, m.title),
                h("span", { class: "section-desc" }, [m.revision ? "Revision " + m.revision : null,
                  isManagement ? AUDIENCE[m.audience] : null, "updated " + fmt(m.updated_at)].filter(Boolean).join(" · "))),
              m.status ? statusChip(h, m, prog[m.id]) : isManagement ? h("span", { class: "chip " + (m.audience === "all" ? "chip-pass" : "chip-none") }, AUDIENCE[m.audience]) : null))))
          : h("p", { class: "empty" }, isManagement ? "No manuals yet. Use Import from Google Drive, or Upload manual for a single Word file." : "No manuals have been shared with staff yet.")));
  }

  async function showManual(main, ctx, id) {
    const { h, fill, state, setStatus } = ctx;
    const me = state.profile;
    const isManagement = me.role === "management";
    fill(main, h("p", { class: "empty" }, "Loading…"));
    let res = await ctx.db.from("manuals").select("id, title, reference, revision, audience, html, file_name, updated_at, updated_by_name, status, content_hash, owner_id, owner_post, issue_date, approved_at, approved_by_name, approved_by_title, approved_revision, approved_hash, drive_name").eq("id", id);
    if (res.error && /status|content_hash|owner/.test(res.error.message || "")) {
      res = await ctx.db.from("manuals").select("id, title, reference, revision, audience, html, file_name, updated_at, updated_by_name").eq("id", id);
    }
    const m = (res.data || [])[0];
    if (!m) { notice = { text: "That manual isn’t available.", isError: true }; return go("#/manuals"); }

    const status = h("p", { class: "status", role: "status" });
    const download = h("button", { class: "btn btn-quiet", type: "button", onclick: async function () {
      download.disabled = true;
      const r = await ctx.db.from("manuals").select("docx, file_name").eq("id", m.id);
      download.disabled = false;
      const row = (r.data || [])[0];
      if (!row || !row.docx) { setStatus(status, "The Word file isn’t available.", true); return; }
      const bytes = Uint8Array.from(atob(row.docx), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
      const a = document.createElement("a");
      a.href = url; a.download = row.file_name || (m.title + ".docx");
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } }, "Download Word file");

    const ad = isManagement && m.status ? await approvalData(ctx, [m.id]) : { ready: false, sigs: [], roles: {}, people: [] };
    const pr = ad.ready ? progress(m, ad) : null;
    const person = (pid) => ad.people.find((p) => p.id === pid) || null;

    // What staff see about approval.
    let approvalLine = null;
    if (m.status === "approved") {
      approvalLine = h("p", { class: "fineprint" }, `Approved by ${m.approved_by_name}${m.approved_by_title ? ", " + m.approved_by_title : ""}. Issue date ${fmt(m.issue_date || m.approved_at)}.`);
    } else if (m.status) {
      approvalLine = h("p", { class: "notice" }, "Draft – this version is not approved yet." +
        (m.approved_revision ? ` Revision ${m.approved_revision} was approved on ${fmt(m.approved_at)}.` : ""));
    }

    // Approval panel (management).
    let approval = null;
    if (pr) {
      const aStatus = h("p", { class: "status", role: "status" });
      const note = h("input", { id: "mn-sign-note", type: "text", placeholder: "Optional note, e.g. what you checked" });
      const stepRows = STEPS.map(function (st, i) {
        const sig = pr.signed[st.key];
        const holder = person(pr.holder[st.key]);
        const isNext = pr.next && pr.next.key === st.key;
        return h("li", { class: "approval-step" + (sig ? " is-done" : isNext ? " is-next" : "") },
          h("span", { class: "approval-num", "aria-hidden": "true" }, sig ? "✓" : String(i + 1)),
          h("div", null,
            h("b", null, st.label), " – ", st.who + (holder ? ": " + nameOf(holder) : st.key === "owner" ? " (not set – any member of management)" : " (not set)"),
            sig ? h("div", { class: "fineprint" }, `Signed by ${sig.signer_name}${sig.signer_title ? ", " + sig.signer_title : ""}, ${new Date(sig.signed_at).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}` + (sig.note ? ` – “${sig.note}”` : ""))
                : isNext ? h("div", { class: "fineprint" }, "Next to sign.") : null));
      });
      let action = null;
      if (pr.next && canSign(me, pr)) {
        const st = pr.next;
        action = h("div", { class: "approval-action" },
          h("p", null, h("b", null, st.button + ": "), st.statement),
          h("div", { class: "field" }, h("label", { for: "mn-sign-note" }, "Note"), note),
          h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: async function (e) {
            const btn = e.currentTarget;
            const conf = st.key === "approval"
              ? `Approve ${m.title}${m.revision ? " revision " + m.revision : ""} for issue as Accountable Manager? Today becomes the issue date, and the approved copy is filed in Google Drive.`
              : `${st.button} for ${m.title}${m.revision ? " revision " + m.revision : ""}?\n\n${st.statement}`;
            if (!confirm(conf)) return;
            btn.disabled = true;
            const r = await ctx.db.rpc("manual_sign", { p_manual_id: m.id, p_step: st.key, p_note: note.value.trim() || null });
            btn.disabled = false;
            if (r.error) { setStatus(aStatus, r.error.message, true); return; }
            await ctx.logEvent("manual_signed", { id: m.id, title: m.title, step: st.key });
            if (st.key === "approval") fetch("/api/drive-files", { method: "POST" }).catch(() => {});
            notice = { text: st.key === "approval" ? "Approved. The approved copy and its approval record are being filed in Google Drive." : st.label + " signed." };
            showManual(main, ctx, id);
          } }, st.button)));
      } else if (pr.next) {
        const holder = person(pr.holder[pr.next.key]);
        action = h("p", { class: "fineprint" }, SHARED.indexOf(String(me.email).toLowerCase()) !== -1
          ? "Sign in with your own account to sign."
          : `Waiting for ${holder ? nameOf(holder) : "the " + pr.next.who} to sign the ${pr.next.label.toLowerCase()}.`);
      }

      let changes = null;
      if (m.status !== "approved" && SHARED.indexOf(String(me.email).toLowerCase()) === -1) {
        const cNote = h("textarea", { id: "mn-changes", rows: 3, placeholder: "What needs changing, and where" });
        changes = h("details", null, h("summary", null, "Request changes"),
          h("div", { class: "field" }, h("label", { for: "mn-changes" }, "What needs changing"), cNote),
          h("p", { class: "fineprint" }, "This clears the signatures on this version. Change the Word file in Drive (or upload it again), then import – the new version is signed from the start."),
          h("div", { class: "row" }, h("button", { class: "btn btn-quiet", type: "button", onclick: async function () {
            if (!cNote.value.trim()) { setStatus(aStatus, "Say what needs changing.", true); return; }
            const r = await ctx.db.rpc("manual_request_changes", { p_manual_id: m.id, p_note: cNote.value.trim() });
            if (r.error) { setStatus(aStatus, r.error.message, true); return; }
            await ctx.logEvent("manual_changes_requested", { id: m.id, title: m.title });
            notice = { text: "Changes requested. The signatures on this version were cleared." };
            showManual(main, ctx, id);
          } }, "Request changes")));
      }

      const current = ad.sigs.filter((x) => x.content_hash === m.content_hash);
      const openChanges = current.filter((x) => x.step === "changes");
      const history = ad.sigs.filter((x) => x.content_hash !== m.content_hash || x.void_at || x.step === "changes");
      let filed = null;
      if (m.status === "approved") {
        const d = await ctx.db.from("drive_files").select("file_url, filed_at, error").eq("kind", "manual").eq("item_key", m.id + ":" + m.approved_hash);
        const row = (d.data || [])[0];
        filed = row && row.file_url
          ? h("p", null, h("a", { href: row.file_url, target: "_blank", rel: "noopener" }, "Approved copy and approval record in Google Drive"))
          : h("p", { class: "fineprint" }, row && row.error ? "Couldn’t be filed in Google Drive yet: " + row.error : "The approved copy is filed in Google Drive within 10 minutes.");
      }
      approval = h("section", { class: "panel panel-management", "aria-labelledby": "mn-approval-h" },
        h("h2", { id: "mn-approval-h" }, "Approval", " ", statusChip(h, m, pr)),
        h("p", { class: "fineprint" }, (m.revision ? "Revision " + m.revision + ". " : "") + "Signatures apply to this exact file. If it changes, it is signed again."),
        m.status === "changes" && openChanges.length
          ? h("p", { class: "notice" }, "Changes requested by " + openChanges[openChanges.length - 1].signer_name + ": " + openChanges[openChanges.length - 1].note) : null,
        h("ol", { class: "approval-steps" }, stepRows),
        action, filed, changes, aStatus,
        history.length ? h("details", null, h("summary", null, `Earlier signatures and requests (${history.length})`),
          h("ul", null, history.map((x) => h("li", null,
            `${fmt(x.signed_at)} – ${x.step === "changes" ? "Changes requested" : (STEPS.find((st) => st.key === x.step) || {}).label}` +
            ` by ${x.signer_name}` + (x.revision ? `, revision ${x.revision}` : "") + (x.void_at ? " (cleared)" : "") + (x.note ? ` – “${x.note}”` : ""))))) : null);
    }

    let manage = null;
    if (isManagement) {
      const audience = h("select", { id: "mn-aud" },
        h("option", { value: "management", selected: m.audience === "management" }, AUDIENCE.management),
        h("option", { value: "all", selected: m.audience === "all" }, AUDIENCE.all));
      const owner = pr ? h("select", { id: "mn-owner" },
        h("option", { value: "" }, "Not set"),
        ad.people.filter((p) => SHARED.indexOf(String(p.email).toLowerCase()) === -1)
          .map((p) => h("option", { value: p.id, selected: m.owner_id === p.id }, nameOf(p)))) : null;
      const mStatus = h("p", { class: "status", role: "status" });
      manage = h("section", { class: "panel panel-management" },
        h("h2", null, "Manage"),
        h("p", { class: "fineprint" }, "Only management can see this section."),
        h("div", { class: "form-grid" },
          h("div", { class: "field" }, h("label", { for: "mn-aud" }, "Who can see it"), audience),
          owner ? h("div", { class: "field" }, h("label", { for: "mn-owner" }, "Document owner" + (m.owner_post ? " (" + m.owner_post + ")" : "")), owner) : null),
        h("div", { class: "row" },
          h("button", { class: "btn btn-small", type: "button", onclick: async function () {
            const change = { audience: audience.value };
            if (owner) change.owner_id = owner.value || null;
            const { error } = await ctx.db.from("manuals").update(change).eq("id", m.id);
            if (error) { setStatus(mStatus, error.message, true); return; }
            await ctx.logEvent("manual_settings_changed", { id: m.id, title: m.title, audience: audience.value, owner_id: change.owner_id });
            notice = { text: "Saved." };
            showManual(main, ctx, id);
          } }, "Save")),
        h("div", { class: "row" },
          h("a", { class: "btn btn-quiet", href: "#/manuals/upload?replace=" + m.id }, "Upload a new version"),
          h("button", { class: "btn btn-danger", type: "button", onclick: async function () {
            if (!confirm(`Remove “${m.title}” from the portal? Its signatures are removed too. Approved copies already filed in Google Drive stay there.`)) return;
            const { error } = await ctx.db.from("manuals").delete().eq("id", m.id);
            if (error) { setStatus(mStatus, error.message, true); return; }
            await ctx.logEvent("manual_removed", { id: m.id, title: m.title });
            notice = { text: "Manual removed." };
            go("#/manuals");
          } }, "Remove")),
        mStatus);
    }

    const body = h("div", { class: "briefing-body manual-body" });
    body.appendChild(safeFragment(m.html));
    fill(main,
      h("a", { class: "back-link", href: "#/manuals" }, "All manuals"),
      h("div", { class: "page-head page-head-row" },
        h("div", null, h("p", { class: "briefing-kicker" }, [m.reference, m.revision ? "Revision " + m.revision : null].filter(Boolean).join(" · ")),
          h("h1", null, m.title),
          h("p", null, "Updated " + fmt(m.updated_at) + (m.updated_by_name ? " by " + m.updated_by_name : ""))),
        m.status ? statusChip(h, m, pr) : isManagement ? h("span", { class: "chip " + (m.audience === "all" ? "chip-pass" : "chip-none") }, AUDIENCE[m.audience]) : null),
      takeNotice(h),
      approval && m.status !== "approved" ? null : approvalLine,
      approval,
      h("div", { class: "row" }, download), status,
      h("article", { class: "panel briefing-article" }, body),
      manage);
  }

  // ------------------------------------------------------------------
  // Hazards and controls (everyone): read-only, from the risk register
  // ------------------------------------------------------------------
  async function showHazards(main, ctx) {
    const { h, fill } = ctx;
    fill(main, h("p", { class: "empty" }, "Loading…"));
    const res = await ctx.db.from("risk_controls").select("*").order("ref");
    const list = res.error ? [] : res.data || [];
    const CATS = { aviation: "Aviation safety", workplace: "Workplace (health and safety)", security: "Security" };
    const mine = ctx.state.profile.station_codes || [];
    const relevant = list.filter((r) => !(r.stations || []).length || (r.stations || []).some((c) => mine.indexOf(c) !== -1) || ctx.state.profile.role === "management");
    fill(main,
      h("a", { class: "back-link", href: "#/manuals" }, "Manuals"),
      h("div", { class: "page-head" }, h("h1", null, "Hazards and controls"),
        h("p", null, "The main hazards in our work and the controls everyone must follow. They come from our risk register and change when reports show something new. If you spot a hazard that isn’t here, report it.")),
      relevant.length
        ? Object.keys(CATS).map(function (cat) {
            const rows = relevant.filter((r) => r.category === cat);
            if (!rows.length) return null;
            return h("section", { class: "panel" }, h("h2", null, CATS[cat]),
              h("div", { class: "hazard-list" }, rows.map((r) => h("article", { class: "hazard-item" },
                h("h3", null, r.activity, (r.stations || []).length ? h("span", { class: "chip chip-none" }, r.stations.join(", ")) : null),
                r.hazard ? h("p", { class: "sub" }, "Hazard: " + r.hazard) : null,
                h("p", null, h("b", null, "Controls: "), [r.current_controls, r.extra_controls].filter(Boolean).join(". "))))));
          })
        : h("section", { class: "panel" }, h("p", { class: "empty" }, "The hazards will appear here once management has assessed them.")),
      h("div", { class: "row" }, h("a", { class: "btn", href: "#/reports/new" }, "Report a hazard")));
  }

  // ------------------------------------------------------------------
  // Upload (management): a new manual, or a new version of one
  // ------------------------------------------------------------------
  async function showUpload(main, ctx) {
    const { h, fill, pageHead, setStatus } = ctx;
    const replaceId = parseInt((location.hash.match(/replace=(\d+)/) || [])[1] || "0", 10) || null;
    let existing = null;
    if (replaceId) {
      const r = await ctx.db.from("manuals").select("id, title, reference, revision, audience").eq("id", replaceId);
      existing = (r.data || [])[0] || null;
    }
    const input = h("input", { id: "mn-file", type: "file", accept: ".docx", class: "file-input" });
    const title = h("input", { id: "mn-title", type: "text", value: existing ? existing.title : "" });
    const ref = h("input", { id: "mn-ref", type: "text", value: existing ? existing.reference || "" : "", placeholder: "e.g. GH-SMS-001" });
    const rev = h("input", { id: "mn-rev", type: "text", value: existing ? existing.revision || "" : "", placeholder: "e.g. 2.0" });
    const audience = h("select", { id: "mn-aud" },
      h("option", { value: "management", selected: !existing || existing.audience === "management" }, AUDIENCE.management),
      h("option", { value: "all", selected: existing && existing.audience === "all" }, AUDIENCE.all));
    const status = h("p", { class: "status", role: "status" });
    const save = h("button", { class: "btn", type: "button", disabled: true }, existing ? "Publish new version" : "Add manual");
    let prepared = null;

    input.addEventListener("change", async function () {
      const file = (input.files || [])[0];
      if (!file) return;
      if (!/\.docx$/i.test(file.name)) { setStatus(status, "Choose a Word (.docx) file.", true); return; }
      try {
        setStatus(status, "Reading " + file.name + "…");
        const buf = await file.arrayBuffer();
        await window.IAALoad.load("word");      // the Word converter loads on first use
        const result = await window.mammoth.convertToHtml({ arrayBuffer: buf });
        const html = result.value.replace(/<p>(\s|&nbsp;)*<\/p>/g, "");
        const text = html.replace(/<[^>]+>/g, " ");
        if (!existing) {
          const m1 = text.match(/\bGH-[A-Z]{2,4}-\d{3}\b/);
          if (m1 && !ref.value) ref.value = m1[0];
          const m2 = text.match(/Revision\s+(\d+(?:\.\d+)?)/);
          if (m2 && !rev.value) rev.value = m2[1];
          if (!title.value) title.value = file.name.replace(/\.docx$/i, "").replace(/^\d+[_\s-]*/, "").replace(/_/g, " ");
          if (/^GH-(SMS|HS)-/.test(ref.value)) audience.value = "all";
        } else {
          const m2 = text.match(/Revision\s+(\d+(?:\.\d+)?)/);
          if (m2) rev.value = m2[1];
        }
        const data = await new Promise(function (resolve, reject) {
          const fr = new FileReader();
          fr.onerror = () => reject(new Error("The file couldn’t be read"));
          fr.onload = () => resolve(String(fr.result).split(",")[1]);
          fr.readAsDataURL(file);
        });
        prepared = { html: html, docx: data, file_name: file.name };
        save.disabled = false;
        setStatus(status, "Ready. Check the details, then " + (existing ? "publish." : "add it."));
      } catch (err) {
        setStatus(status, "This file couldn’t be read: " + err.message, true);
      }
    });

    save.addEventListener("click", async function () {
      if (!prepared) return;
      if (!title.value.trim()) { setStatus(status, "Give it a title.", true); return; }
      save.disabled = true;
      const row = Object.assign({ title: title.value.trim(), reference: ref.value.trim() || null, revision: rev.value.trim() || null, audience: audience.value }, prepared);
      const res = existing
        ? await ctx.db.from("manuals").update(row).eq("id", existing.id)
        : await ctx.db.from("manuals").insert(row);
      save.disabled = false;
      if (res.error) { setStatus(status, res.error.message, true); return; }
      await ctx.logEvent(existing ? "manual_replaced" : "manual_added", { title: row.title, reference: row.reference, audience: row.audience });
      notice = { text: existing ? "New version published." : `${row.title} added – visible to ${AUDIENCE[row.audience].toLowerCase()}.` };
      go(existing ? "#/manuals/" + existing.id : "#/manuals");
    });

    fill(main,
      h("a", { class: "back-link", href: existing ? "#/manuals/" + existing.id : "#/manuals" }, "Back"),
      pageHead(existing ? "New version: " + existing.title : "Upload manual", "Choose the Word file. The reference and revision are read from the document." + (existing ? " A changed file becomes a draft and is signed again." : "")),
      h("section", { class: "panel" },
        h("label", { for: "mn-file", class: "btn btn-quiet file-label" }, "Choose Word file"), input,
        h("div", { class: "form-grid" },
          h("div", { class: "field" }, h("label", { for: "mn-title" }, "Title"), title),
          h("div", { class: "field" }, h("label", { for: "mn-ref" }, "Reference"), ref),
          h("div", { class: "field" }, h("label", { for: "mn-rev" }, "Revision"), rev),
          h("div", { class: "field" }, h("label", { for: "mn-aud" }, "Who can see it"), audience)),
        h("p", { class: "fineprint" }, "Keep restricted documents, such as the Security Programme, to management only."),
        h("div", { class: "row" }, save),
        status));
  }
})();
