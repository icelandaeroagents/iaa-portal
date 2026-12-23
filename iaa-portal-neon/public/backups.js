/* Iceland Aero Agents – Staff Portal
   Management → Backups (#/backups): the weekly Notion backup to Google Drive.
   Shows whether it is set up (with a step-by-step guide if not), lets
   management check what is included or back up now, and lists every run.
   The work is done by api/notion-backup.js. Needs database update 48.

   Also "Training records and reports in Drive": each person's training
   record and a copy of each report, filed by api/drive-files.js every
   10 minutes (database update 54). */
(function () {
  "use strict";

  const STATUS = {
    queued: ["Waiting to start", "chip-leave-pending"],
    running: ["Running", "chip-leave-pending"],
    done: ["Done", "chip-leave-approved"],
    done_with_problems: ["Done – with problems", "chip-leave-declined"],
    failed: ["Failed", "chip-leave-declined"]
  };
  let poll = null;
  const when = (ts) => ts ? new Date(ts).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Atlantic/Reykjavik" }) : "–";
  const many = (n, one, more) => `${n} ${n === 1 ? one : more}`;
  const kick = () => fetch("/api/notion-backup", { method: "POST" }).then((r) => r.json()).catch(() => ({}));
  const fileNow = () => fetch("/api/drive-files", { method: "POST" }).then((r) => r.json()).catch(() => ({}));

  async function render(main, ctx) {
    const { h, fill, pageHead, db, setStatus } = ctx;
    const redraw = () => render(main, ctx);
    if (poll) { clearTimeout(poll); poll = null; }
    fill(main, pageHead("Backups"), h("p", { class: "empty" }, "Loading…"));
    const [cfg, rr, df, dfo] = await Promise.all([
      fetch("/api/notion-backup?status", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
      db.from("backup_runs").select("*").order("created_at", { ascending: false }).limit(30),
      db.from("drive_files").select("kind, item_key, title, file_url, filed_at, tries, error, updated_at"),
      db.from("drive_folders").select("path, folder_id")
    ]);
    if (rr.error) { fill(main, pageHead("Backups"), h("p", { class: "notice is-error" }, "Backups aren’t set up yet (database update 48).")); return; }
    const runs = rr.data || [];
    const active = runs.find((r) => r.status === "queued" || r.status === "running");
    const ready = cfg && cfg.notion && cfg.google && cfg.folder;
    const status = h("p", { class: "status", role: "status" });

    async function start(kind) {
      const r = await db.rpc("queue_backup", { p_kind: kind });
      if (r.error) { setStatus(status, r.error.message, true); return; }
      setStatus(status, kind === "check" ? "Checking what the Notion connection can see…" : "Backup started. It carries on in the background – you can leave this page.");
      kick().then(redraw);
      setTimeout(redraw, 1500);
    }

    // ---- setup ----
    const step = (done, text) => h("li", { class: done ? "is-done" : "" }, done ? "✓ " : "", text);
    const setup = h("section", { class: "panel" + (ready ? "" : " panel-attention"), "aria-labelledby": "bk-setup" },
      h("h2", { id: "bk-setup" }, ready ? "Set up ✓" : "Setting up"),
      ready
        ? h("p", null, `Every Sunday from 02:00 Notion is copied to your Google Shared drive (as ${cfg.service_account}), using the Notion connection “${cfg.connection || "?"}”. The 8 newest backups are kept (8 weeks), as the Data Protection Policy says.`)
        : h("div", null,
            h("p", null, "A one-time setup in Google, then three settings in Vercel. Until then you can still use “Check what’s included”."),
            h("ol", { class: "bk-steps" },
              step(cfg && cfg.own_token, h("span", null, "A read-only Notion connection: in Notion, Settings → Connections → Develop or manage integrations → New integration “IAA Notion Backup” (Internal, capability ", h("b", null, "Read content"), " only). Copy its secret and add it in Vercel as ", h("code", null, "NOTION_BACKUP_TOKEN"), ". Then add the connection (••• → Connections) to the databases and the top page of each section to back up.",
                cfg && cfg.notion && !cfg.own_token ? " (Until then the portal’s own connection" + (cfg.connection ? " “" + cfg.connection + "”" : "") + " is used.)" : "")),
              step(cfg && cfg.google, h("span", null, "Google service account: in ", h("b", null, "console.cloud.google.com"), " create a project (e.g. “IAA Portal”), turn on the ", h("b", null, "Google Drive API"), ", then IAM & Admin → Service accounts → Create (e.g. “notion-backup”) → Keys → Add key → JSON. In Vercel add ", h("code", null, "GOOGLE_SERVICE_ACCOUNT_JSON"), " and paste the whole downloaded file as its value.")),
              step(cfg && cfg.folder, h("span", null, "Shared drive: in Google Drive create a Shared drive “IAA Notion backups”, add only management, and add the service account’s email as ", h("b", null, "Content manager"), ". Open it and copy the ID from the address (after /folders/). In Vercel add ", h("code", null, "GOOGLE_DRIVE_FOLDER_ID"), " with that ID.")),
              h("li", null, "Redeploy in Vercel, come back here and press “Back up now” to try it.")),
            cfg && cfg.service_account ? h("p", { class: "fineprint" }, "Service account: ", h("code", null, cfg.service_account)) : null),
      h("p", { class: "fineprint" }, `Only pages and databases shared with the Notion connection “${(cfg && cfg.connection) || "IAA Notion Backup"}” are included (••• → Connections on each page – sub-pages come with it). The backup holds personal data, so keep the Shared drive to management only.`));

    // ---- training records and reports filed in Drive ----
    const filed = documentsPanel(ctx, cfg, df, dfo, redraw);

    // ---- actions ----
    const chk = h("button", { class: "btn btn-quiet", type: "button", disabled: !!active || null }, "Check what’s included");
    const go = h("button", { class: "btn", type: "button", disabled: !!active || !ready || null }, "Back up now");
    chk.addEventListener("click", () => { chk.disabled = go.disabled = true; start("check"); });
    go.addEventListener("click", () => { chk.disabled = go.disabled = true; start("backup"); });

    // ---- what's included (latest check or backup) ----
    const latest = runs.find((r) => r.found);
    const found = latest ? h("details", { class: "panel", open: latest.kind === "check" || null },
      h("summary", null, `What’s included (${many((latest.found.databases || []).length, "database", "databases")}, ${many((latest.found.pages || []).length, "page", "pages")} – as of ${when(latest.started_at)})`),
      h("div", { class: "bk-found" },
        h("div", null, h("h3", null, "Databases"), h("ul", null, (latest.found.databases || []).map((d) => h("li", null, d.title)))),
        h("div", null, h("h3", null, "Pages"), (latest.found.pages || []).length ? h("ul", null, latest.found.pages.map((p) => h("li", null, p.title))) : h("p", { class: "empty" }, "None"))),
      h("p", { class: "fineprint" }, `Missing something? In Notion, open it, then ••• → Connections → add “${(cfg && cfg.connection) || "IAA Notion Backup"}”. Sub-pages are included with their page.`)) : null;

    // Blank (untitled) pages sitting inside flights or other database rows – to tidy up in Notion.
    const blank = latest && latest.found && latest.found.blank || [];
    const day = (ts) => ts ? new Date(ts).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Atlantic/Reykjavik" }) : "–";
    const blanks = blank.length ? h("details", { class: "panel" },
      h("summary", null, `Blank pages inside database rows (${blank.length})`),
      h("p", null, "Untitled pages sitting inside flights or other database rows. They’re backed up with their row, but are usually created by accident or by a script. To remove one: open it, then ••• → Delete (it stays in Notion’s Trash for 30 days)."),
      (function () {
        const btn = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Copy list for Claude");
        btn.addEventListener("click", async () => {
          const text = "Blank Notion pages to clean up (" + blank.length + "):\n" +
            blank.map((b) => `${b.id} | inside: ${b.inside || "?"} | created ${b.created || "?"}`).join("\n");
          try { await navigator.clipboard.writeText(text); btn.textContent = "Copied ✓ – paste it to Claude"; }
          catch (e) { window.prompt("Copy this list:", text); }
        });
        return h("div", { class: "row" }, btn);
      })(),
      h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table" },
        h("thead", null, h("tr", null, ["Inside", "Created", "Last edited", ""].map((x) => h("th", null, x)))),
        h("tbody", null, blank.map((b) => h("tr", null,
          h("td", null, b.inside_url ? h("a", { href: b.inside_url, target: "_blank", rel: "noopener" }, b.inside || "?") : (b.inside || "?")),
          h("td", null, day(b.created)), h("td", null, day(b.edited)),
          h("td", null, b.url ? h("a", { href: b.url, target: "_blank", rel: "noopener" }, "Open blank page") : "–"))))))) : null;

    // ---- history ----
    const hist = h("section", { class: "panel", "aria-labelledby": "bk-hist" },
      h("h2", { id: "bk-hist" }, "History"),
      runs.length ? h("div", { class: "table-wrap" }, h("table", { class: "mgmt-table" },
        h("thead", null, h("tr", null, ["Started", "What", "Status", "Copied", "Folder"].map((x) => h("th", null, x)))),
        h("tbody", null, runs.map((r) => {
          const c = r.counts || {};
          const copied = r.kind === "check" ? `${many(c.databases || 0, "database", "databases")}, ${many(c.pages || 0, "page", "pages")} found`
            : [c.databases != null ? `${c.databases} databases` : null, c.rows != null ? `${c.rows} rows` : null, c.page_texts != null ? `${c.page_texts} page texts` : null, c.files != null ? `${c.files} files` : null].filter(Boolean).join(", ") || "–";
          const probs = (r.problems || []).length || r.error
            ? h("details", null, h("summary", null, r.error ? "What went wrong" : `${r.problems.length} ${r.problems.length === 1 ? "problem" : "problems"}`),
                h("ul", null, (r.error ? [r.error] : r.problems).map((p) => h("li", null, p)))) : null;
          return h("tr", null,
            h("td", null, when(r.started_at || r.created_at)),
            h("td", null, r.kind === "check" ? "Check" : "Backup", h("div", { class: "fineprint" }, r.requested_by_name || "")),
            h("td", null, h("span", { class: "chip " + (STATUS[r.status] || ["", ""])[1] }, (STATUS[r.status] || [r.status])[0]), probs),
            h("td", null, copied),
            h("td", null, r.drive_folder_url ? h("a", { href: r.drive_folder_url, target: "_blank", rel: "noopener" }, "Open in Drive") : "–"));
        })))) : h("p", { class: "empty" }, "No backups yet."));

    fill(main, pageHead("Backups", "Notion, training records and reports, in your Google Drive."),
      active ? h("p", { class: "notice" }, active.kind === "check" ? "Checking what’s included…" : `A backup is running (started ${when(active.started_at || active.created_at)}). It carries on in the background, in steps of a few minutes.`) : null,
      filed, setup, h("div", { class: "row" }, chk, go), status, found, blanks, hist);

    // While something runs: keep it moving and refresh the page.
    if (active) poll = setTimeout(async () => { if (!document.body.contains(main.firstChild)) return; await kick(); if (location.hash.startsWith("#/backups")) redraw(); }, 8000);
  }

  // Training records (one per person, updated at each sign-off) and a copy of each report.
  function documentsPanel(ctx, cfg, df, dfo, redraw) {
    const { h, db, setStatus } = ctx;
    if (df.error) {
      return h("section", { class: "panel", "aria-labelledby": "bk-docs" },
        h("h2", { id: "bk-docs" }, "Training records and reports in Drive"),
        h("p", { class: "fineprint" }, "Not set up yet – run database update 54."));
    }
    const rows = df.data || [];
    const folders = {}; (dfo.data || []).forEach((f) => { folders[f.path] = f.folder_id; });
    const link = (path, label) => folders[path] ? h("a", { class: "btn btn-quiet btn-small", href: "https://drive.google.com/drive/folders/" + folders[path], target: "_blank", rel: "noopener" }, label) : null;
    const done = (kind) => rows.filter((r) => r.kind === kind && r.file_url);
    const latest = (list) => list.reduce((m, r) => (!m || String(r.filed_at) > String(m) ? r.filed_at : m), null);
    const training = done("training"), reports = done("report"), manuals = done("manual");
    const problems = rows.filter((r) => r.error && r.tries > 0);
    const ready = cfg && cfg.google && cfg.folder;
    const msg = h("p", { class: "status", role: "status" });

    const now = h("button", { class: "btn btn-quiet btn-small", type: "button", disabled: !ready || null }, "File now");
    now.addEventListener("click", async () => {
      now.disabled = true; setStatus(msg, "Filing… this can take a minute the first time.");
      const r = await fileNow();
      if (r.error) { setStatus(msg, r.error, true); now.disabled = false; return; }
      const n = (r.training || []).length + (r.reports || []).length + (r.manuals || []).length;
      setStatus(msg, r.skipped ? r.skipped : n ? `Filed ${many(n, "document", "documents")}.` + (r.waiting ? ` ${r.waiting} still waiting – the next run carries on.` : "") : "Nothing new to file.");
      setTimeout(redraw, 1200);
    });
    const retry = h("button", { class: "btn btn-quiet btn-small", type: "button" }, "Try again");
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      const r = await db.rpc("drive_retry");
      if (r.error) { setStatus(msg, r.error.message, true); retry.disabled = false; return; }
      await fileNow(); redraw();
    });

    const recent = rows.filter((r) => r.file_url).sort((a, b) => String(b.filed_at).localeCompare(String(a.filed_at))).slice(0, 12);
    return h("section", { class: "panel", "aria-labelledby": "bk-docs" },
      h("h2", { id: "bk-docs" }, "Training records and reports in Drive"),
      h("p", null, "Every 10 minutes, in the same Google Drive folder as the Notion backups:"),
      h("ul", null,
        h("li", null, h("b", null, "Training records / <name>"), " – each person’s training record as a PDF, updated each time they are signed off (Drive keeps earlier versions under File → Version history)."),
        h("li", null, h("b", null, "Reports / <year>"), " – a PDF copy of each report with its photos, made a few minutes after it is submitted. Confidential and anonymous reporters are never named."),
        h("li", null, h("b", null, "Manuals – approved / <reference and revision>"), " – each manual approved on the Manuals page: the approved Word file and its approval record PDF.")),
      ready ? null : h("p", { class: "notice" }, "This uses the same Google service account and Shared drive as the Notion backup – finish “Setting up” below first."),
      h("div", { class: "stat-grid" },
        h("div", { class: "stat" }, h("span", { class: "stat-n" }, String(training.length)), h("span", { class: "stat-label" }, "Training records" + (latest(training) ? " · last " + when(latest(training)) : ""))),
        h("div", { class: "stat" }, h("span", { class: "stat-n" }, String(reports.length)), h("span", { class: "stat-label" }, "Reports" + (latest(reports) ? " · last " + when(latest(reports)) : ""))),
        manuals.length ? h("div", { class: "stat" }, h("span", { class: "stat-n" }, String(manuals.length)), h("span", { class: "stat-label" }, "Approved manuals" + (latest(manuals) ? " · last " + when(latest(manuals)) : ""))) : null,
        problems.length ? h("div", { class: "stat is-bad" }, h("span", { class: "stat-n" }, String(problems.length)), h("span", { class: "stat-label" }, "Couldn’t be filed")) : null),
      h("div", { class: "row" }, link("Training records", "Open Training records"), link("Reports", "Open Reports"), link("Manuals – approved", "Open approved manuals"), now, problems.length ? retry : null),
      msg,
      problems.length ? h("details", { open: true },
        h("summary", null, `Problems (${problems.length})`),
        h("ul", null, problems.map((p) => h("li", null, h("b", null, p.title || p.item_key), `: ${p.error} (tried ${p.tries} ${p.tries === 1 ? "time" : "times"})`))),
        h("p", { class: "fineprint" }, "Each is tried again every 10 minutes, up to 12 times. Fix the cause (for example the service account’s access to the Shared drive), then press Try again.")) : null,
      recent.length ? h("details", null,
        h("summary", null, "Recently filed"),
        h("ul", null, recent.map((r) => h("li", null, h("a", { href: r.file_url, target: "_blank", rel: "noopener" }, (r.kind === "training" ? "Training record – " : r.kind === "manual" ? "Approved manual – " : "Report ") + (r.title || r.item_key)), " · " + when(r.filed_at))))) : null);
  }

  window.IAABackups = { render };
})();
