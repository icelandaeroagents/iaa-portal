/* Iceland Aero Agents – Staff Portal
   Training section: lessons, quizzes, certificates, records and sign-off.
   Content lives in training-content.js. The portal shell (app.js) calls
   IAATraining.render(main, ctx) whenever the Training section is shown. */

(function () {
  "use strict";

  const T = window.TRAINING || { modules: [], passMark: 0.8, manual: "" };
  const MODULES = T.modules;
  const PASS = T.passMark;

  // Station modules (those with a "stations" list) are only for people who
  // work at one of those stations. Everyone takes the others.
  function appliesTo(m, codes) {
    return !m.stations || (codes || []).some((c) => m.stations.indexOf(c) !== -1);
  }

  let quiz = null;            // the quiz in progress (kept while navigating)
  let notice = null;          // one-off message for the next page shown
  let recordsStation = "All"; // station filter on the Records page

  window.IAATraining = { render: render, renewalsDue: renewalsDue, attention: attention };

  // Home page (management): certificates this person can countersign.
  async function attention(ctx) {
    if (ctx.state.profile.role !== "management") return [];
    const r = await ctx.db.from("training_signoffs").select("*").is("revoked_at", null);
    if (r.error) return [];
    const n = (r.data || []).filter((c) => needsCountersign(c) && canCountersign(ctx.state, c)).length;
    return n ? [`${n} training ${n === 1 ? "certificate needs" : "certificates need"} your countersignature`] : [];
  }

  // For the Management page: active people with modules due (or due within 30 days).
  async function renewalsDue(ctx) {
    const data = await loadAll(ctx);
    const out = [];
    data.people.filter((p) => p.active).forEach(function (p) {
      const atts = data.attempts.filter((a) => a.profile_id === p.id);
      const certs = data.certs.filter((c) => c.profile_id === p.id);
      MODULES.filter((m) => appliesTo(m, p.station_codes || [])).forEach(function (m) {
        const c = cycleFor(atts, certs, m);
        if (c.status === "due" || c.status === "soon") out.push({ name: p.full_name || p.email, module: m, due: c.due, overdue: c.status === "due" });
      });
      practicalState((data.practical || []).filter((r) => r.profile_id === p.id)).forEach(function (s) {
        if (s.status === "due" || s.status === "soon") out.push({ name: p.full_name || p.email, module: { code: "Practical", title: s.skill }, due: s.due, overdue: s.status === "due" });
      });
    });
    return out.sort((a, b) => a.due.localeCompare(b.due));
  }

  // ------------------------------------------------------------------
  // Entry point
  // ------------------------------------------------------------------
  async function render(main, ctx) {
    const parts = location.hash.replace(/^#\/training\/?/, "").split("/").filter(Boolean);
    const view = parts[0] || "";
    const canSeeRecords = ctx.state.profile.role === "management" || ctx.state.profile.role === "station_lead";

    if (view === "quiz") return showQuiz(main, ctx);
    if (view === "result") return showResult(main, ctx);
    if (view === "records" && canSeeRecords) return showRecords(main, ctx);
    if (view === "practical" && isTrainer(ctx)) return showPractical(main, ctx);
    if (view === "cert" && parts[1]) return showCert(main, ctx, parts[1]);
    if (view === "record") return showTranscript(main, ctx, parts[1] ? decodeURIComponent(parts[1]) : null);
    if (MODULES.some((m) => m.id === view)) return showModule(main, ctx, view);
    return showHome(main, ctx);
  }

  // ------------------------------------------------------------------
  // Data
  // ------------------------------------------------------------------
  async function loadMine(ctx) {
    const me = ctx.state.profile.id;
    const [a, s, pr] = await Promise.all([
      ctx.db.from("training_attempts").select("*").eq("profile_id", me).order("attempted_at"),
      ctx.db.from("training_signoffs").select("*").eq("profile_id", me).is("revoked_at", null),
      ctx.db.from("practical_signoffs").select("*").eq("profile_id", me).order("assessed_on")
    ]);
    if (a.error) throw a.error;
    if (s.error) throw s.error;
    return { attempts: a.data || [], certs: s.data || [], practical: pr.error ? [] : pr.data || [] };
  }

  async function loadAll(ctx) {
    const [a, s, p, pr] = await Promise.all([
      ctx.db.from("training_attempts").select("*").order("attempted_at"),
      ctx.db.from("training_signoffs").select("*").is("revoked_at", null),
      ctx.db.from("profiles").select("id, email, full_name, job_title, station_codes, role, active").order("full_name", { nullsFirst: false }),
      ctx.db.from("practical_signoffs").select("*").order("assessed_on")
    ]);
    if (a.error) throw a.error;
    if (s.error) throw s.error;
    if (p.error) throw p.error;
    return { attempts: a.data || [], certs: s.data || [], people: p.data || [], practical: pr.error ? [] : pr.data || [] };
  }

  function bestFor(atts, modId) {
    const list = atts.filter((a) => a.module === modId);
    if (!list.length) return null;
    const passed = list.filter((a) => a.passed).sort((x, y) => x.attempted_at.localeCompare(y.attempted_at));
    const best = list.reduce((m, a) => (a.pct > m.pct ? a : m), list[0]);
    return {
      best: best.pct,
      passedAt: passed.length ? passed[0].attempted_at : null,
      tries: list.length,
      last: list.map((a) => a.attempted_at).sort().pop()
    };
  }

  // ------------------------------------------------------------------
  // Renewal cycles. Each module stays valid until T.dueDate(): 6 months after
  // passing for P1–P5, and each 1 October for the winter modules. A pass after
  // the latest certificate was signed is a new completion, which needs its own
  // sign-off and certificate. Earlier certificates are "previous completions".
  // ------------------------------------------------------------------
  const DAY = 86400000;
  function todayIso() { return new Date().toISOString().slice(0, 10); }
  function cycleFor(atts, certs, m) {
    const mine = atts.filter((a) => a.module === m.id);
    const passes = mine.filter((a) => a.passed).map((a) => a.attempted_at).sort();
    const cs = certs.filter((c) => c.module === m.id && !c.revoked_at)
      .sort((x, y) => String(x.signed_at || x.passed_at).localeCompare(String(y.signed_at || y.passed_at)));
    const lastCert = cs.length ? cs[cs.length - 1] : null;
    const lastPass = passes.length ? passes[passes.length - 1] : null;
    const certTime = lastCert ? String(lastCert.signed_at || lastCert.passed_at) : "";
    const awaiting = !!(lastPass && (!lastCert || lastPass > certTime));
    const completedAt = awaiting ? lastPass : lastCert ? lastCert.passed_at : lastPass;
    const due = completedAt ? T.dueDate(completedAt, m) : null;
    const daysLeft = due ? Math.round((Date.parse(due) - Date.parse(todayIso())) / DAY) : null;
    const status = !completedAt ? (mine.length ? "failed" : "none") : daysLeft <= 0 ? "due" : daysLeft <= 30 ? "soon" : "current";
    return {
      status: status, due: due, daysLeft: daysLeft, completedAt: completedAt, awaiting: awaiting,
      cert: awaiting ? null : lastCert,
      previous: cs.filter((c) => c !== (awaiting ? null : lastCert)),
      best: mine.length ? Math.max.apply(null, mine.map((a) => a.pct)) : null,
      tries: mine.length
    };
  }
  function shortDate(iso) { return new Date(iso + (iso.length === 10 ? "T12:00:00Z" : "")).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); }
  function cycleChip(ctx, c) {
    const { h } = ctx;
    if (c.status === "none") return h("span", { class: "chip chip-none" }, "Not started");
    if (c.status === "failed") return h("span", { class: "chip chip-fail" }, `Best ${c.best}%, retake`);
    if (c.status === "due") return h("span", { class: "chip chip-sev-high" }, "Due – retake");
    const until = "until " + shortDate(c.due);
    if (c.awaiting) return h("span", { class: "chip chip-pass" }, "Passed, awaiting sign-off");
    if (c.status === "soon") return h("span", { class: "chip chip-status-new" }, "Due soon – " + until);
    return h("span", { class: "chip chip-cert" }, (c.cert ? "Certified " : "Current ") + until);
  }
  const isCurrent = (c) => c.status === "current" || c.status === "soon";

  // Practical sign-offs: the newest assessment of each skill counts and is
  // renewed every year. Older assessments are kept as history.
  function practicalState(list) {
    const bySkill = {};
    list.slice().sort((x, y) => String(x.assessed_on).localeCompare(String(y.assessed_on)) || x.id - y.id)
      .forEach((r) => { (bySkill[r.skill] = bySkill[r.skill] || []).push(r); });
    return Object.keys(bySkill).sort().map(function (skill) {
      const rows = bySkill[skill];
      const latest = rows[rows.length - 1];
      const due = latest.result === "competent" ? T.dueDate(latest.assessed_on, { renewal: T.practicalRenewal || { months: 12 } }) : null;
      const daysLeft = due ? Math.round((Date.parse(due) - Date.parse(todayIso())) / DAY) : null;
      const status = latest.result !== "competent" ? "not_yet" : daysLeft <= 0 ? "due" : daysLeft <= 30 ? "soon" : "current";
      return { skill: skill, latest: latest, due: due, status: status, previous: rows.slice(0, -1).reverse() };
    });
  }
  function practicalChip(ctx, p) {
    const { h } = ctx;
    if (p.status === "not_yet") return h("span", { class: "chip chip-fail" }, "Not yet competent");
    if (p.status === "due") return h("span", { class: "chip chip-sev-high" }, "Due since " + shortDate(p.due));
    if (p.status === "soon") return h("span", { class: "chip chip-status-new" }, "Due soon – until " + shortDate(p.due));
    return h("span", { class: "chip chip-cert" }, "Competent until " + shortDate(p.due));
  }

  // ------------------------------------------------------------------
  // Shared pieces
  // ------------------------------------------------------------------
  // ----- Countersignatures (database update 57)
  // A certificate signed by the learner themselves, or by a shared account
  // (admin@iaa.is, ops@iaa.is – "IAA Management"), is countersigned by another named manager.
  const SHARED_SIGNERS = ["admin@iaa.is", "ops@iaa.is"];
  function needsCountersign(c) {
    if (!c || c.revoked_at || c.countersigned_at || !("countersigned_at" in c)) return false;
    return (!!c.signer_profile_id && c.signer_profile_id === c.profile_id) ||
      SHARED_SIGNERS.indexOf(String(c.signer_email || "").toLowerCase()) !== -1 || c.signer_name === "IAA Management";
  }
  function canCountersign(state, c) {
    return state.profile.role === "management" && SHARED_SIGNERS.indexOf(String(state.profile.email || "").toLowerCase()) === -1 &&
      c.profile_id !== state.profile.id && c.signer_profile_id !== state.profile.id;
  }
  function counterText(c) {
    return c && c.countersigned_at ? "countersigned by " + c.countersigned_by_name + ", " + fmtDate(c.countersigned_at) : null;
  }

  // Short column names for the practical assessments matrix.
  const PRACTICAL_SHORT = {
    "Marshalling and wing-walking": "Marshal", "Towing and pushback": "Tow", "GPU operation": "GPU", "Air stairs": "Stairs",
    "Aircraft doors and baggage hold doors": "Doors", "Lavatory servicing": "Lav", "Potable water servicing": "Water",
    "Aircraft interior cleaning": "Cleaning", "Baggage loading and safe lifting": "Baggage", "Airside driving (company check)": "Driving",
    "Fire safety and extinguisher use": "Fire", "Turnaround coordination": "Turnaround"
  };

  // A ramp trainer who isn't management gets the practical assessments page.
  function isTrainer(ctx) {
    const p = ctx.state.profile;
    return !!p.ramp_trainer && p.role !== "management" && SHARED_SIGNERS.indexOf(String(p.email || "").toLowerCase()) === -1;
  }
  function tabs(ctx, active) {
    const { h, state } = ctx;
    const canSeeRecords = state.profile.role === "management" || state.profile.role === "station_lead";
    const trainer = isTrainer(ctx);
    if (!canSeeRecords && !trainer) return null;
    return h(
      "nav",
      { class: "tabs", "aria-label": "Training views" },
      h("a", { href: "#/training", "aria-current": active === "mine" ? "page" : null }, "My training"),
      canSeeRecords ? h("a", { href: "#/training/records", "aria-current": active === "records" ? "page" : null }, "Records") : null,
      trainer ? h("a", { href: "#/training/practical", "aria-current": active === "practical" ? "page" : null }, "Practical assessments") : null
    );
  }

  function noticeBox(ctx) {
    if (!notice) return null;
    const n = ctx.h("p", { class: notice.isError ? "notice is-error" : "notice" }, notice.text);
    notice = null;
    return n;
  }

  function chip(ctx, b, cert) {
    const { h } = ctx;
    if (cert) return h("span", { class: "chip chip-cert" }, "Certified");
    if (!b) return h("span", { class: "chip chip-none" }, "Not started");
    if (b.passedAt) return h("span", { class: "chip chip-pass" }, "Passed, awaiting sign-off");
    return h("span", { class: "chip chip-fail" }, `Best ${b.best}%, retake`);
  }

  function progressBar(ctx, fraction) {
    const bar = ctx.h("span", { class: "bar" }, ctx.h("i"));
    bar.firstChild.style.width = Math.round(fraction * 100) + "%";
    return bar;
  }

  function fmtDate(iso) {
    try {
      return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    } catch (e) {
      return "";
    }
  }

  function shuffle(a) {
    a = a.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function go(hash) {
    if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange"));
    else location.hash = hash;
  }

  // ------------------------------------------------------------------
  // My training
  // ------------------------------------------------------------------
  async function showHome(main, ctx) {
    const { h, fill, pageHead } = ctx;
    fill(main, pageHead("Training", "Operations Officer SOP Manual v" + T.manual + ". Pass mark " + PASS * 100 + "%."), tabs(ctx, "mine"), h("p", { class: "empty" }, "Loading your training record…"));

    const { attempts, certs, practical } = await loadMine(ctx);
    const myCodes = ctx.state.profile.station_codes || [];
    const mine = MODULES.filter((m) => appliesTo(m, myCodes));
    const others = MODULES.filter((m) => !appliesTo(m, myCodes));
    const cycles = {};
    MODULES.forEach((m) => { cycles[m.id] = cycleFor(attempts, certs, m); });
    const done = mine.filter((m) => isCurrent(cycles[m.id])).length;
    const dueNow = mine.filter((m) => cycles[m.id].status === "due");

    // One compact row per module, as in the new design: name, result, action.
    function resultPill(c) {
      const pct = c.cert && c.cert.pct ? c.cert.pct : c.best;
      if (c.status === "none") return h("span", { class: "chip chip-none" }, "Not started");
      if (c.status === "failed") return h("span", { class: "chip chip-fail" }, `Best ${c.best}% – retake`);
      if (c.status === "due") return h("span", { class: "chip chip-sev-high" }, "Due – retake");
      if (c.awaiting) return h("span", { class: "chip chip-pass" }, `Passed ${pct}%, awaiting sign-off`);
      if (c.status === "soon") return h("span", { class: "chip chip-status-new" }, `Passed ${pct}% · renew by ${shortDate(c.due)}`);
      return h("span", { class: "chip chip-cert" }, `Passed ${pct}% · until ${shortDate(c.due)}`);
    }
    function actionFor(m, c) {
      const go = "#/training/" + m.id;
      if (c.status === "none") return h("a", { class: "btn btn-small", href: go }, "Start");
      if (c.status === "failed" || c.status === "due") return h("a", { class: "btn btn-small", href: go }, "Retake");
      if (c.status === "soon") return h("a", { class: "btn btn-quiet btn-small", href: go }, "Renew");
      if (c.cert) return h("a", { class: "btn btn-quiet btn-small", href: "#/training/cert/" + c.cert.id }, "Certificate");
      return h("a", { class: "btn btn-quiet btn-small", href: go }, "Open");
    }

    function moduleItem(m) {
      const c = cycles[m.id];
      return h("li", { class: "train-row" },
        h("a", { class: "train-name", href: "#/training/" + m.id, title: m.summary }, h("b", null, m.code), " · ", m.title),
        resultPill(c),
        actionFor(m, c));
    }

    // Management and station leads can open other stations' modules to review them.
    const showOthers = others.length && ctx.state.profile.role !== "staff";
    const othersPanel = showOthers
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "other-h" },
          h("h2", { id: "other-h" }, "Other stations' modules"),
          h("p", { class: "fineprint" }, "Not required for you. Open them to review what staff at those stations learn."),
          h("ul", { class: "train-list" }, others.map(moduleItem))
        )
      : null;
    const noStationNote = !myCodes.length && others.length
      ? h("p", { class: "fineprint" }, "Station winter modules appear here once management has set your station.")
      : null;

    const list = h("ul", { class: "train-list" }, mine.map(moduleItem));

    // Earlier completions, kept separately from the current cycle.
    const previous = [];
    MODULES.forEach((m) => cycles[m.id].previous.forEach((c) => previous.push({ m: m, c: c })));
    previous.sort((a, b) => String(b.c.passed_at).localeCompare(String(a.c.passed_at)));
    const previousPanel = previous.length
      ? h("section", { class: "panel", "aria-labelledby": "prev-h" },
          h("h2", { id: "prev-h" }, "Previous completions"),
          h("p", { class: "fineprint" }, "Earlier completions and their certificates, kept for your record. Only your current completions count as valid."),
          h("div", { class: "table-wrap" }, h("table", null,
            h("thead", null, h("tr", null, h("th", null, "Module"), h("th", null, "Completed"), h("th", null, "Certificate"), h("th", null, "Signed off by"))),
            h("tbody", null, previous.map((x) => h("tr", null,
              h("td", null, h("b", null, x.m.code + " "), x.m.title),
              h("td", null, fmtDate(x.c.passed_at)),
              h("td", null, h("a", { class: "mono", href: "#/training/cert/" + x.c.id }, x.c.cert_no)),
              h("td", null, x.c.signer_name || "–")))))))
      : null;

    fill(
      main,
      pageHead("Training", "Operations Officer SOP Manual v" + T.manual + ". Pass mark " + PASS * 100 + "%."),
      tabs(ctx, "mine"),
      noticeBox(ctx),
      h("section", { class: "panel training-progress", "aria-labelledby": "prog-h" },
        h("div", { class: "training-progress-head" }, h("h2", { id: "prog-h" }, "Your progress"),
          h("span", { class: "sub" }, `${done} of ${mine.length} modules current`)),
        progressBar(ctx, mine.length ? done / mine.length : 0),
        dueNow.length ? h("p", { class: "notice is-error" }, `${dueNow.length === 1 ? "1 module is" : dueNow.length + " modules are"} due for renewal: ${dueNow.map((m) => m.code).join(", ")}. Open each one and retake the quiz.`) : null),
      h(
        "section",
        { class: "panel", "aria-labelledby": "rec-h" },
        h("h2", { id: "rec-h" }, "Your training record"),
        h("p", { class: "fineprint" }, "Most modules are retaken every 6 months, the winter modules every year before 1 October and Quality Awareness every 36 months. Each module shows its own due date, and you’ll get an email when one is due."),
        list,
        noStationNote,
        h("div", { class: "row" }, h("a", { class: "btn btn-quiet", href: "#/training/record" }, "View my training record"))
      ),
      practical.length
        ? h("section", { class: "panel", "aria-labelledby": "prac-h" },
            h("h2", { id: "prac-h" }, "Practical sign-offs"),
            h("p", { class: "fineprint" }, "Practical assessments signed off by management. Each is renewed every year."),
            h("ul", { class: "train-list" }, practicalState(practical).map((p) => h("li", { class: "train-row is-practical" },
              h("span", { class: "train-name" }, h("b", null, p.skill),
                h("span", { class: "sub" }, "Assessed " + shortDate(p.latest.assessed_on) + (p.latest.assessor_name ? " by " + p.latest.assessor_name : ""))),
              practicalChip(ctx, p)))))
        : null,
      previousPanel,
      othersPanel,
      h("p", { class: "fineprint" }, "Each module summarises the manual. The manual itself remains the reference: if anything here differs from a newer instruction, follow the newer one and tell management.")
    );
  }

  async function showModule(main, ctx, modId) {
    const { h, fill, pageHead } = ctx;
    const m = MODULES.find((x) => x.id === modId);
    fill(main, h("p", { class: "empty" }, "Loading…"));
    const { attempts, certs } = await loadMine(ctx);
    const b = bestFor(attempts, m.id);
    const cyc = cycleFor(attempts, certs, m);
    const cert = cyc.cert;
    const needed = Math.ceil(m.quiz.length * PASS);

    const sections = m.lesson.map(function (s) {
      const body = document.createElement("div");
      body.className = "lesson-body";
      body.innerHTML = s.html; // fixed content from training-content.js
      return h("section", { class: "panel lesson" + (s.key ? " is-key" : "") }, h("h2", null, s.h), body);
    });

    fill(
      main,
      h("a", { class: "back-link", href: "#/training" }, "All modules"),
      pageHead(m.title, m.part),
      h("p", { class: "lede" }, m.summary),
      cyc.completedAt
        ? h("p", { class: cyc.status === "due" ? "notice is-error" : "notice" },
            cyc.status === "due"
              ? `Your completion from ${fmtDate(cyc.completedAt)} has expired. Retake the quiz below to renew it.`
              : `Completed ${fmtDate(cyc.completedAt)}. Valid until ${shortDate(cyc.due)} (${T.renewalText(m).toLowerCase()}).`)
        : h("p", { class: "fineprint" }, T.renewalText(m) + "."),
      sections,
      h(
        "section",
        { class: "panel", "aria-labelledby": "quiz-h" },
        h("h2", { id: "quiz-h" }, `Quiz: ${m.quiz.length} questions`),
        h("p", null, `Answer each question, then check it. You need ${needed} correct (${PASS * 100}%) to pass.` + (b ? ` Your best so far is ${b.best}%.` : "")),
        h(
          "div",
          { class: "row" },
          h("button", { class: "btn", type: "button", onclick: function () { startQuiz(m.id); } }, "Start quiz"),
          cert ? h("a", { class: "btn btn-quiet", href: "#/training/cert/" + cert.id }, "View certificate") : null
        )
      )
    );
  }

  // ------------------------------------------------------------------
  // Quiz
  // ------------------------------------------------------------------
  function startQuiz(modId) {
    const m = MODULES.find((x) => x.id === modId);
    const qs = shuffle(m.quiz).map(function (q) {
      const order = shuffle(q.o.map((_, i) => i));
      return Object.assign({}, q, { order: order, ans: order.indexOf(q.a) });
    });
    quiz = { mod: modId, qs: qs, i: 0, pick: null, checked: false, right: 0, missed: [], result: null, saveMsg: "" };
    go("#/training/quiz");
  }

  function showQuiz(main, ctx) {
    const { h, fill } = ctx;
    if (!quiz || quiz.result) return go("#/training");
    const m = MODULES.find((x) => x.id === quiz.mod);
    const q = quiz.qs[quiz.i];
    const last = quiz.i === quiz.qs.length - 1;

    const opts = q.order.map(function (oi, k) {
      let cls = "opt";
      if (quiz.checked && k === q.ans) cls += " is-right";
      else if (quiz.checked && k === quiz.pick) cls += " is-wrong";
      else if (!quiz.checked && k === quiz.pick) cls += " is-picked";
      return h(
        "button",
        {
          class: cls,
          type: "button",
          "aria-pressed": quiz.pick === k ? "true" : "false",
          disabled: quiz.checked,
          onclick: function () { quiz.pick = k; showQuiz(main, ctx); }
        },
        h("span", { class: "opt-key" }, "ABCD"[k]),
        h("span", null, q.o[oi])
      );
    });

    const ok = quiz.pick === q.ans;
    const feedback = quiz.checked
      ? h(
          "div",
          { class: "feedback " + (ok ? "is-ok" : "is-no") },
          h("b", null, ok ? "Correct. " : "Not quite: the answer is " + "ABCD"[q.ans] + ". "),
          q.e + " ",
          h("span", { class: "ref" }, "§" + q.r)
        )
      : null;

    const action = quiz.checked
      ? h(
          "button",
          {
            class: "btn",
            type: "button",
            onclick: function () {
              if (last) finishQuiz(ctx);
              else { quiz.i += 1; quiz.pick = null; quiz.checked = false; showQuiz(main, ctx); }
            }
          },
          last ? "See result" : "Next question"
        )
      : h(
          "button",
          {
            class: "btn",
            type: "button",
            disabled: quiz.pick === null,
            onclick: function () {
              quiz.checked = true;
              if (quiz.pick === q.ans) quiz.right += 1;
              else quiz.missed.push(q);
              showQuiz(main, ctx);
            }
          },
          "Check answer"
        );

    fill(
      main,
      h("p", { class: "quiz-head" }, h("span", null, m.title), h("span", { class: "quiz-count" }, `${quiz.i + 1} of ${quiz.qs.length}`)),
      progressBar(ctx, quiz.i / quiz.qs.length),
      h("h1", { class: "quiz-question" }, q.q),
      h("div", { class: "opts" }, opts),
      feedback,
      h(
        "div",
        { class: "row" },
        action,
        h("button", { class: "btn btn-quiet", type: "button", onclick: function () {
          if (confirm("Leave this quiz? Your answers so far won’t be saved.")) { const id = quiz.mod; quiz = null; go("#/training/" + id); }
        } }, "Leave quiz")
      )
    );
  }

  async function finishQuiz(ctx) {
    const m = MODULES.find((x) => x.id === quiz.mod);
    const total = quiz.qs.length;
    const score = quiz.right;
    const rec = {
      profile_id: ctx.state.profile.id,
      learner_name: ctx.state.profile.full_name || ctx.state.profile.email,
      name_key: "-",
      module: m.id,
      module_title: m.title,
      score: score,
      total: total,
      pct: Math.round((score * 100) / total),
      passed: score * 5 >= total * 4,
      manual: T.manual,
      source: "portal"
    };
    quiz.result = rec;
    quiz.saveMsg = "Saving…";
    go("#/training/result");

    const { error } = await ctx.db.from("training_attempts").insert(rec);
    quiz.saveMsg = error
      ? "This result couldn’t be saved: " + error.message + ". Take a screenshot and tell management."
      : "Result saved to your training record.";
    if (location.hash === "#/training/result") go("#/training/result");
  }

  function showResult(main, ctx) {
    const { h, fill } = ctx;
    if (!quiz || !quiz.result) return go("#/training");
    const r = quiz.result;
    const m = MODULES.find((x) => x.id === quiz.mod);

    fill(
      main,
      h("p", { class: "quiz-head" }, h("span", null, m.title)),
      h("p", { class: "score " + (r.passed ? "is-ok" : "is-no") }, r.pct + "%"),
      h("h1", null, (r.passed ? "Passed" : "Not passed yet") + `: ${r.score} of ${r.total} correct`),
      h(
        "p",
        { class: "lede" },
        r.passed
          ? "Well done. Your certificate is issued once management signs this module off. It will then appear in your training record."
          : `You need ${PASS * 100}% to pass. Review the sections below, then retake the quiz.`
      ),
      h("p", { class: "status" + (/couldn’t/.test(quiz.saveMsg) ? " is-error" : "") }, quiz.saveMsg),
      quiz.missed.length
        ? h(
            "section",
            { class: "panel" },
            h("h2", null, "To review"),
            h("ul", null, quiz.missed.map((q) => h("li", null, q.q + " ", h("span", { class: "ref" }, "§" + q.r))))
          )
        : null,
      h(
        "div",
        { class: "row" },
        h("a", { class: "btn", href: "#/training" }, "Back to modules"),
        h("button", { class: "btn btn-quiet", type: "button", onclick: function () { startQuiz(m.id); } }, "Retake quiz"),
        h("a", { class: "btn btn-quiet", href: "#/training/" + m.id }, "Review module")
      )
    );
  }

  // ------------------------------------------------------------------
  // Certificates
  // ------------------------------------------------------------------
  async function showCert(main, ctx, id) {
    const { h, fill, state } = ctx;
    fill(main, h("p", { class: "empty" }, "Loading certificate…"));
    const res = await ctx.db.from("training_signoffs").select("*").eq("id", id).is("revoked_at", null);
    if (res.error) throw res.error;
    const c = (res.data || [])[0];
    if (!c) {
      notice = { text: "That certificate isn’t available. It may have been revoked.", isError: true };
      return go("#/training");
    }

    const isManagement = state.profile.role === "management";
    const back = c.profile_id === state.profile.id ? "#/training" : "#/training/records";
    const msg = h("p", { class: "status", role: "status" });

    fill(
      main,
      h("a", { class: "back-link", href: back }, "Back"),
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn", type: "button", onclick: function () { certPdf(c, msg, ctx); } }, "Download PDF"),
        isManagement && needsCountersign(c) && canCountersign(state, c)
          ? h("button", { class: "btn", type: "button", onclick: async function () {
              if (!confirm(`Countersign certificate ${c.cert_no} for ${c.learner_name}? Your name goes on it as countersignatory.`)) return;
              const { error } = await ctx.db.rpc("training_countersign", { p_signoff_id: c.id });
              if (error) { ctx.setStatus(msg, error.message, true); return; }
              await ctx.logEvent("training_countersigned", { cert_no: c.cert_no });
              showCert(main, ctx, id);
            } }, "Countersign")
          : null,
        isManagement
          ? h(
              "button",
              {
                class: "btn btn-quiet",
                type: "button",
                onclick: async function () {
                  if (!confirm(`Revoke certificate ${c.cert_no} for ${c.learner_name}? It stays on record as revoked.`)) return;
                  const { error } = await ctx.db.rpc("training_revoke", { p_signoff_id: c.id });
                  if (error) { ctx.setStatus(msg, error.message, true); return; }
                  notice = { text: `Certificate ${c.cert_no} revoked.` };
                  go("#/training/records");
                }
              },
              "Revoke"
            )
          : null
      ),
      msg,
      h(
        "div",
        { class: "cert-wrap" },
        h(
          "div",
          { class: "cert" },
          h("p", { class: "cert-brand" }, "ICELAND AERO AGENTS", h("span", null, "BIKF · BIRK · BIAR")),
          h("p", { class: "cert-kicker" }, "Certificate of Completion"),
          h("p", { class: "cert-small" }, "This certifies that"),
          h("p", { class: "cert-name" }, c.learner_name),
          h("p", { class: "cert-small" }, "has successfully completed the training module"),
          h("p", { class: "cert-mod" }, c.module_title),
          h("p", { class: "cert-small" }, `${c.part || ""} · Operations Officer SOP Manual v${c.manual || T.manual} · Score ${c.pct}% · Passed ${fmtDate(c.passed_at)}`),
          h(
            "div",
            { class: "cert-foot" },
            h(
              "div",
              { class: "cert-sig" },
              h("p", { class: "cert-sig-name" }, c.signer_name),
              h("p", null, c.signer_title || ""),
              h("p", { class: "cert-small" }, "Signed off electronically " + fmtDate(c.signed_at)),
              c.countersigned_at
                ? h("p", { class: "cert-small cert-counter" }, `Countersigned by ${c.countersigned_by_name}${c.countersigned_by_title ? ", " + c.countersigned_by_title : ""}, ${fmtDate(c.countersigned_at)}`)
                : needsCountersign(c) ? h("p", { class: "cert-small cert-counter" }, "Awaiting countersignature by another member of management") : null
            ),
            h(
              "div",
              { class: "cert-no" },
              h("p", { class: "cert-small" }, "Certificate no."),
              h("p", { class: "cert-code" }, c.cert_no),
              h("p", { class: "cert-small" }, "Station: " + (c.station || "–"))
            )
          )
        )
      )
    );
  }

  // The PDF maker loads on first use (lazy.js).
  function certPdf(c, msg, ctx) { return window.IAALoad.run("pdf", () => certPdfNow(c, msg, ctx), (m) => ctx.setStatus(msg, m, true)); }
  function certPdfNow(c, msg, ctx) {
    try {
      const jsPDF = window.jspdf && window.jspdf.jsPDF;
      if (!jsPDF) throw new Error("PDF library missing");
      const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
      const W = 297;
      const teal = [8, 143, 131], navy = [27, 42, 65], grey = [91, 104, 102];
      doc.setDrawColor.apply(doc, teal); doc.setLineWidth(2.2); doc.rect(10, 10, W - 20, 190);
      doc.setLineWidth(0.4); doc.rect(14, 14, W - 28, 182);
      const center = function (t, y, size, font, style, col) {
        doc.setFont(font, style); doc.setFontSize(size); doc.setTextColor.apply(doc, col); doc.text(t, W / 2, y, { align: "center" });
      };
      center("ICELAND AERO AGENTS", 36, 20, "helvetica", "bold", teal);
      center("BIKF  ·  BIRK  ·  BIAR", 43, 9, "helvetica", "normal", grey);
      center("CERTIFICATE OF COMPLETION", 62, 26, "helvetica", "bold", navy);
      center("This certifies that", 78, 12, "helvetica", "normal", grey);
      center(c.learner_name, 94, 30, "times", "bolditalic", navy);
      center("has successfully completed the training module", 108, 12, "helvetica", "normal", grey);
      center(c.module_title || "", 122, 20, "helvetica", "bold", teal);
      center(`${c.part || ""}  ·  Operations Officer SOP Manual v${c.manual || T.manual}  ·  Score ${c.pct}%  ·  Passed ${fmtDate(c.passed_at)}`, 132, 10, "helvetica", "normal", grey);
      doc.setDrawColor.apply(doc, navy); doc.setLineWidth(0.3); doc.line(40, 168, 120, 168);
      doc.setFont("times", "italic"); doc.setFontSize(18); doc.setTextColor.apply(doc, navy); doc.text(c.signer_name, 80, 164, { align: "center" });
      doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.text(c.signer_title || "", 80, 174, { align: "center" });
      doc.setTextColor.apply(doc, grey); doc.setFontSize(8); doc.text("Signed off electronically " + fmtDate(c.signed_at), 80, 179, { align: "center" });
      if (c.countersigned_at) doc.text(`Countersigned by ${c.countersigned_by_name}${c.countersigned_by_title ? ", " + c.countersigned_by_title : ""}, ${fmtDate(c.countersigned_at)}`, 80, 184, { align: "center" });
      doc.setFontSize(8); doc.text("Certificate no.", 217, 160, { align: "center" });
      doc.setFont("courier", "bold"); doc.setFontSize(11); doc.setTextColor.apply(doc, navy); doc.text(c.cert_no, 217, 166, { align: "center" });
      doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor.apply(doc, grey); doc.text("Station: " + (c.station || "–"), 217, 172, { align: "center" });
      const safe = c.learner_name.normalize("NFD").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "_");
      doc.save(`IAA_Certificate_${c.module_code || c.module}_${safe}.pdf`);
    } catch (e) {
      ctx.setStatus(msg, "The PDF couldn’t be created. Reload the page and try again.", true);
    }
  }

  // ------------------------------------------------------------------
  // Training record (transcript): every module required for one person,
  // with Pass / Fail / Not taken, date passed and certificate. No scores.
  // ------------------------------------------------------------------
  async function showTranscript(main, ctx, key) {
    const { h, fill, state } = ctx;
    const canSeeOthers = state.profile.role === "management" || state.profile.role === "station_lead";
    const ownKey = "p:" + state.profile.id;
    let remindP = null;
    if (!key || !canSeeOthers) key = ownKey;
    fill(main, h("p", { class: "empty" }, "Loading training record…"));

    let person, atts, certs, practical = [], profileId = null;
    if (key === ownKey) {
      const mine = await loadMine(ctx);
      atts = mine.attempts; certs = mine.certs; practical = mine.practical; profileId = state.profile.id;
      person = { name: state.profile.full_name || state.profile.email, job: state.profile.job_title || "", stations: state.profile.station_codes || [] };
    } else {
      const data = await loadAll(ctx);
      const isProfile = key.indexOf("p:") === 0;
      const id = key.slice(2);
      const match = (row) => (isProfile ? row.profile_id === id : (!row.profile_id && row.name_key === id));
      atts = data.attempts.filter(match);
      certs = data.certs.filter(match);
      if (isProfile) { practical = data.practical.filter((r) => r.profile_id === id); profileId = id; }
      const p = isProfile ? data.people.find((x) => x.id === id) : null;
      remindP = p;
      const first = atts[0] || certs[0] || {};
      if (!p && !first.learner_name) {
        notice = { text: "That training record isn’t available.", isError: true };
        return go("#/training/records");
      }
      person = p
        ? { name: p.full_name || p.email, job: p.job_title || "", stations: p.station_codes || [] }
        : { name: first.learner_name, job: "", stations: first.station ? [first.station] : [], legacy: true };
    }

    const rows = MODULES
      .filter((m) => appliesTo(m, person.stations) || atts.some((a) => a.module === m.id) || certs.some((c) => c.module === m.id))
      .map(function (m) {
        const c = cycleFor(atts, certs, m);
        return {
          code: m.code,
          title: m.title,
          part: m.part,
          required: appliesTo(m, person.stations),
          result: isCurrent(c) ? "Pass" : c.status === "due" ? "Due" : c.status === "failed" ? "Fail" : "Not taken",
          date: c.completedAt,
          until: c.due && c.status !== "due" ? shortDate(c.due) : null,
          cert: c.cert ? c.cert.cert_no : null,
          signer: c.cert ? c.cert.signer_name : null,
          signed: c.cert ? c.cert.signed_at : null,
          counter: c.cert ? counterText(c.cert) : null,
          previous: c.previous.map((p) => ({ code: m.code, title: m.title, date: p.passed_at, cert: p.cert_no, signer: p.signer_name, signed: p.signed_at, counter: counterText(p) }))
        };
      });
    const required = rows.filter((r) => r.required);
    const passed = required.filter((r) => r.result === "Pass").length;
    const certified = required.filter((r) => r.cert).length;
    const previousRows = [].concat.apply([], rows.map((r) => r.previous)).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const pstate = practicalState(practical);
    // Training content and competencies (Regulation (EU) 2025/20, ORGH.TRG.105).
    const content = rows.filter((r) => r.required || r.date).map((r) => {
      const m = MODULES.find((x) => x.code === r.code) || {};
      return { code: r.code, title: r.title, competencies: (T.competencies || {})[m.id] || m.summary || "", topics: (m.lesson || []).map((l) => l.h).join("; ") };
    });
    const rec = { person: person, rows: rows, previous: previousRows, practical: pstate, passed: passed, certified: certified, total: required.length, issued: new Date().toISOString(), content: content };

    // Practical sign-offs: shown to everyone who can see this record; recorded by management for others.
    const canRecord = state.profile.role === "management" && profileId && profileId !== state.profile.id;
    let practicalForm = null;
    if (canRecord) {
      const skill = h("select", { id: "pr-skill" }, (T.practical || []).map((t) => h("option", { value: t }, t)).concat([h("option", { value: "__other" }, "Other…")]));
      const other = h("input", { id: "pr-other", type: "text", placeholder: "Name of the skill", hidden: true });
      skill.addEventListener("change", function () { other.hidden = skill.value !== "__other"; });
      const date = h("input", { id: "pr-date", type: "date", value: todayIso(), max: todayIso() });
      const result = h("select", { id: "pr-result" }, h("option", { value: "competent" }, "Competent"), h("option", { value: "not_yet" }, "Not yet competent – more training needed"));
      const notes = h("input", { id: "pr-notes", type: "text", placeholder: "Optional, e.g. assessed on a G650 at BIKF" });
      const pmsg = h("p", { class: "status", role: "status" });
      practicalForm = h("form", { class: "practical-form", onsubmit: async function (e) {
        e.preventDefault();
        const name = skill.value === "__other" ? other.value.trim() : skill.value;
        if (!name) { ctx.setStatus(pmsg, "Name the skill.", true); return; }
        const { error } = await ctx.db.from("practical_signoffs").insert({ profile_id: profileId, skill: name, assessed_on: date.value, result: result.value, notes: notes.value.trim() || null, station: (person.stations || []).join(", ") || null });
        if (error) { ctx.setStatus(pmsg, error.message, true); return; }
        await ctx.logEvent("practical_signed_off", { profile_id: profileId, skill: name, result: result.value, assessed_on: date.value });
        notice = { text: `${name}: ${result.value === "competent" ? "signed off as competent" : "recorded as not yet competent"}.` };
        showTranscript(main, ctx, key);
      } },
        h("h3", null, "Record a practical sign-off"),
        h("div", { class: "form-grid" },
          h("div", { class: "field" }, h("label", { for: "pr-skill" }, "Skill"), skill, other),
          h("div", { class: "field" }, h("label", { for: "pr-date" }, "Assessed on"), date),
          h("div", { class: "field" }, h("label", { for: "pr-result" }, "Result"), result)),
        h("div", { class: "field field-wide" }, h("label", { for: "pr-notes" }, "Notes"), notes),
        h("div", { class: "row" }, h("button", { class: "btn", type: "submit" }, "Sign off")),
        pmsg);
    }
    const practicalSection = pstate.length || practicalForm
      ? h("div", null,
          h("h2", { class: "transcript-prev-h" }, "Practical assessments"),
          pstate.length
            ? h("div", { class: "table-wrap" }, h("table", null,
                h("thead", null, h("tr", null, h("th", null, "Skill"), h("th", null, "Assessed"), h("th", null, "Signed off by"), h("th", null, "Status"))),
                h("tbody", null, pstate.map((p) => h("tr", null,
                  h("td", null, h("b", null, p.skill), p.latest.notes ? h("span", { class: "sub" }, p.latest.notes) : null,
                    p.previous.length ? h("span", { class: "sub" }, "Earlier: " + p.previous.map((x) => shortDate(x.assessed_on) + (x.result === "competent" ? "" : " (not yet competent)")).join(", ")) : null),
                  h("td", null, shortDate(p.latest.assessed_on)),
                  h("td", null, p.latest.assessor_name || "–", p.latest.assessor_title ? h("span", { class: "sub" }, p.latest.assessor_title) : null),
                  h("td", null, practicalChip(ctx, p)))))))
            : h("p", { class: "fineprint" }, "No practical assessments recorded yet. Record only the skills this person needs for their work."),
          practicalForm)
      : null;

    const msg = h("p", { class: "status", role: "status" });
    const back = key === ownKey ? "#/training" : "#/training/records";
    fill(
      main,
      h("a", { class: "back-link", href: back }, "Back"),
      noticeBox(ctx),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: function () { transcriptPdf(rec, msg, ctx); } }, "Download PDF"),
        state.profile.role === "management" && window.IAAReminders && remindP && remindP.active && remindP.id !== state.profile.id
          ? window.IAAReminders.button(ctx, remindP) : null),
      msg,
      h(
        "section",
        { class: "panel transcript" },
        h("p", { class: "cert-brand" }, "ICELAND AERO AGENTS", h("span", null, "BIKF · BIRK · BIAR")),
        h("h1", null, "Training Record"),
        h("dl", { class: "transcript-who" },
          h("dt", null, "Name"), h("dd", null, window.IAAPersonLink && profileId ? window.IAAPersonLink(h, profileId, person.name) : person.name),
          person.job ? [h("dt", null, "Job title"), h("dd", null, person.job)] : null,
          h("dt", null, "Stations"), h("dd", null, person.stations.length ? person.stations.join(", ") : "Not set"),
          h("dt", null, "Manual"), h("dd", null, "Operations Officer SOP Manual v" + T.manual),
          h("dt", null, "Issued"), h("dd", null, fmtDate(rec.issued))),
        h("p", { class: "transcript-summary" }, `${passed} of ${required.length} required modules passed · ${certified} certified`),
        h("div", { class: "table-wrap" },
          h("table", null,
            h("thead", null, h("tr", null, h("th", null, "Module"), h("th", null, "Result"), h("th", null, "Passed"), h("th", null, "Certificate"))),
            h("tbody", null, rows.map((r) => h("tr", null,
              h("td", null, h("b", null, r.code + " "), r.title, h("span", { class: "sub" }, r.part + (r.required ? "" : " · not required for this person"))),
              h("td", null, h("span", { class: "chip " + (r.result === "Pass" ? "chip-pass" : r.result === "Fail" || r.result === "Due" ? "chip-sev-high" : "chip-none") }, r.result)),
              h("td", null, r.date ? fmtDate(r.date) : "–", r.until ? h("span", { class: "sub" }, "valid until " + r.until) : null),
              h("td", null, r.cert ? [h("span", { class: "mono" }, r.cert), h("span", { class: "sub" }, "Signed off by " + r.signer + ", " + fmtDate(r.signed) + (r.counter ? " · " + r.counter : ""))] : r.result === "Pass" ? h("span", { class: "sub" }, "Awaiting sign-off") : "–")))))),
        practicalSection,
        previousRows.length
          ? h("div", null,
              h("h2", { class: "transcript-prev-h" }, "Previous completions"),
              h("div", { class: "table-wrap" }, h("table", null,
                h("thead", null, h("tr", null, h("th", null, "Module"), h("th", null, "Completed"), h("th", null, "Certificate"))),
                h("tbody", null, previousRows.map((r) => h("tr", null,
                  h("td", null, h("b", null, r.code + " "), r.title),
                  h("td", null, fmtDate(r.date)),
                  h("td", null, h("span", { class: "mono" }, r.cert), h("span", { class: "sub" }, "Signed off by " + (r.signer || "–") + ", " + fmtDate(r.signed) + (r.counter ? " · " + r.counter : "")))))))))
          : null,
        content.length
          ? h("div", null,
              h("h2", { class: "transcript-prev-h" }, "Training content and competencies"),
              h("p", { class: "fineprint" }, "Provider: Iceland Aero Agents, IAA Staff Portal. Assessment: online test, pass mark 80%. A pass means the competencies listed were achieved."),
              h("div", { class: "table-wrap" }, h("table", null,
                h("thead", null, h("tr", null, h("th", null, "Module"), h("th", null, "Competencies targeted"), h("th", null, "Topics covered"))),
                h("tbody", null, content.map((c) => h("tr", null,
                  h("td", null, h("b", null, c.code + " "), c.title),
                  h("td", null, c.competencies),
                  h("td", null, h("span", { class: "sub" }, c.topics))))))))
          : null,
        h("p", { class: "fineprint" }, "Most modules are retaken every 6 months, the winter modules every year before 1 October and Quality Awareness every 36 months. Results are shown as pass or fail only. This record reflects the IAA Staff Portal on the date issued" + (person.legacy ? "; these are old records not yet linked to a portal account." : "."))
      )
    );
  }

  function transcriptPdf(rec, msg, ctx) { return window.IAALoad.run("pdf", () => transcriptPdfNow(rec, msg, ctx), (m) => ctx.setStatus(msg, m, true)); }
  function transcriptPdfNow(rec, msg, ctx) {
    try {
      const jsPDF = window.jspdf && window.jspdf.jsPDF;
      if (!jsPDF) throw new Error("PDF library missing");
      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      const W = 210, H = 297, L = 18, R = W - 18;
      const teal = [8, 143, 131], navy = [27, 42, 65], grey = [91, 104, 102], red = [180, 35, 24];
      const frame = function () {
        doc.setDrawColor.apply(doc, teal); doc.setLineWidth(1.6); doc.rect(8, 8, W - 16, H - 16);
        doc.setLineWidth(0.3); doc.rect(11, 11, W - 22, H - 22);
      };
      const txt = function (t, x, y, size, style, col, opts) {
        doc.setFont("helvetica", style || "normal"); doc.setFontSize(size); doc.setTextColor.apply(doc, col || navy);
        doc.text(Array.isArray(t) ? t : String(t), x, y, opts || {});
      };
      frame();
      txt("ICELAND AERO AGENTS", W / 2, 26, 16, "bold", teal, { align: "center" });
      txt("BIKF  ·  BIRK  ·  BIAR", W / 2, 32, 8, "normal", grey, { align: "center" });
      txt("TRAINING RECORD", W / 2, 46, 20, "bold", navy, { align: "center" });

      let y = 60;
      const p = rec.person;
      const field = function (label, value) {
        txt(label, L, y, 9, "normal", grey); txt(value, L + 32, y, 10, "bold", navy); y += 6.5;
      };
      field("Name", p.name);
      if (p.job) field("Job title", p.job);
      field("Stations", p.stations.length ? p.stations.join(", ") : "Not set");
      field("Manual", "Operations Officer SOP Manual v" + T.manual);
      field("Issued", fmtDate(rec.issued));
      y += 2;
      txt(`${rec.passed} of ${rec.total} required modules passed  ·  ${rec.certified} certified`, L, y, 10, "bold", teal);
      y += 8;

      // Module | Result | Passed | Certificate — the certificate column gets the room it needs.
      const cols = [L, L + 78, L + 98, L + 122];
      const certW = R - cols[3];   // stays inside the inner border
      const head = function () {
        doc.setFillColor(232, 244, 241); doc.rect(L - 2, y - 5, R - L + 4, 8, "F");
        ["Module", "Result", "Passed", "Certificate"].forEach((c, i) => txt(c, cols[i], y, 9, "bold", navy));
        y += 7;
      };
      head();
      rec.rows.forEach(function (r) {
        const titleLines = doc.setFont("helvetica", "bold").setFontSize(9).splitTextToSize(r.code + "  " + r.title, 74);
        const partLines = doc.setFont("helvetica", "normal").setFontSize(7.5).splitTextToSize(r.part + (r.required ? "" : " · not required"), 74);
        const signLines = r.cert
          ? doc.setFont("helvetica", "normal").setFontSize(7).splitTextToSize("Signed off by " + r.signer + ", " + fmtDate(r.signed) + (r.counter ? "; " + r.counter : ""), certW)
          : [];
        const leftH = titleLines.length * 4.2 + partLines.length * 3.4;
        const rightH = Math.max(r.cert ? 4.2 + signLines.length * 3.2 : 4.2, r.until ? 4.2 + 2 * 3.2 : 0);
        const rowH = Math.max(11, Math.max(leftH, rightH) + 4);
        if (y + rowH > H - 28) { doc.addPage(); frame(); y = 22; head(); }
        txt(titleLines, cols[0], y, 9, "bold", navy);
        txt(partLines, cols[0], y + titleLines.length * 4.2, 7.5, "normal", grey);
        txt(r.result, cols[1], y, 9, "bold", r.result === "Pass" ? teal : r.result === "Fail" || r.result === "Due" ? red : grey);
        txt(r.date ? fmtDate(r.date) : "–", cols[2], y, 9, "normal", navy);
        if (r.until) txt(["valid until", r.until], cols[2], y + 4.2, 7, "normal", grey);
        if (r.cert) {
          doc.setFont("courier", "bold"); doc.setFontSize(7.5); doc.setTextColor.apply(doc, navy);
          doc.text(doc.splitTextToSize(r.cert, certW), cols[3], y);
          txt(signLines, cols[3], y + 4.2, 7, "normal", grey);
        } else {
          txt(r.result === "Pass" ? "Awaiting sign-off" : "–", cols[3], y, 8, "normal", grey);
        }
        y += rowH;
        doc.setDrawColor(210, 225, 221); doc.setLineWidth(0.2); doc.line(L - 2, y - 4, R + 2, y - 4);
      });
      if ((rec.practical || []).length) {
        y += 4;
        if (y + 20 > H - 28) { doc.addPage(); frame(); y = 22; }
        txt("PRACTICAL ASSESSMENTS", L, y, 10, "bold", navy); y += 6;
        rec.practical.forEach(function (p) {
          if (y + 9 > H - 28) { doc.addPage(); frame(); y = 22; }
          txt(p.skill, L, y, 8.5, "bold", navy);
          txt("Assessed " + fmtDate(p.latest.assessed_on), L + 92, y, 8, "normal", navy);
          const st = p.status === "not_yet" ? "Not yet competent" : p.status === "due" ? "Due since " + shortDate(p.due) : "Competent until " + shortDate(p.due);
          txt(st, L + 132, y, 8, "bold", p.status === "current" || p.status === "soon" ? teal : red);
          txt("Signed off by " + (p.latest.assessor_name || "–"), L + 92, y + 3.6, 7, "normal", grey);
          y += 9;
        });
      }
      if ((rec.previous || []).length) {
        y += 4;
        if (y + 20 > H - 28) { doc.addPage(); frame(); y = 22; }
        txt("PREVIOUS COMPLETIONS", L, y, 10, "bold", navy); y += 6;
        rec.previous.forEach(function (r) {
          if (y + 9 > H - 28) { doc.addPage(); frame(); y = 22; }
          txt(r.code + "  " + r.title, L, y, 8.5, "bold", navy);
          txt("Completed " + fmtDate(r.date), L + 92, y, 8, "normal", navy);
          doc.setFont("courier", "bold"); doc.setFontSize(7.5); doc.setTextColor.apply(doc, grey); doc.text(r.cert || "", L + 132, y);
          txt("Signed off by " + (r.signer || "–") + ", " + fmtDate(r.signed) + (r.counter ? "; " + r.counter : ""), L + 92, y + 3.6, 7, "normal", grey);
          y += 9;
        });
      }
      if ((rec.content || []).length) {
        y += 4;
        if (y + 24 > H - 28) { doc.addPage(); frame(); y = 22; }
        txt("TRAINING CONTENT AND COMPETENCIES", L, y, 10, "bold", navy); y += 4.5;
        txt("Provider: Iceland Aero Agents, IAA Staff Portal. Assessment: online test, pass mark 80%. A pass means the competencies listed were achieved.", L, y, 7, "normal", grey); y += 6;
        rec.content.forEach(function (c) {
          doc.setFontSize(7.5);
          const comp = doc.splitTextToSize("Competencies: " + c.competencies, R - L - 4);
          const top = doc.splitTextToSize("Topics: " + c.topics, R - L - 4);
          const need = 4 + comp.length * 3.3 + top.length * 3.1 + 2.5;
          if (y + need > H - 28) { doc.addPage(); frame(); y = 22; }
          txt(c.code + "  " + c.title, L, y, 8.5, "bold", navy); y += 4;
          txt(comp, L + 2, y, 7.5, "normal", navy); y += comp.length * 3.3;
          txt(top, L + 2, y, 7, "normal", grey); y += top.length * 3.1 + 2.5;
        });
      }
      doc.setFontSize(7);
      const foot = doc.splitTextToSize("Most modules are retaken every 6 months, winter modules every year before 1 October, Quality Awareness every 36 months. Results are pass or fail only. This record reflects the IAA Staff Portal on the date issued.", W - 44);
      txt(foot, W / 2, H - 20, 7, "normal", grey, { align: "center" });
      const safe = p.name.normalize("NFD").replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "_");
      doc.save(`IAA_Training_Record_${safe}.pdf`);
    } catch (e) {
      ctx.setStatus(msg, "The PDF couldn’t be created. Reload the page and try again.", true);
    }
  }

  // ------------------------------------------------------------------
  // Records (management and station leads)
  // ------------------------------------------------------------------
  // ------------------------------------------------------------------
  // Practical assessments: the matrix and the form. Used by management
  // (Records) and by ramp trainers (#/training/practical, update 59).
  // allowed = the tasks this person may assess (null = all).
  // ------------------------------------------------------------------
  function practicalSection(ctx, o) {
    const { h, state, setStatus } = ctx;
    const skills = T.practical || [];
    const prRows = o.rows;
    const byPerson = {};
    prRows.forEach((r) => { (byPerson[r.profile_id] = byPerson[r.profile_id] || []).push(r); });
    const extra = Array.from(new Set(prRows.map((r) => r.skill).filter((x) => skills.indexOf(x) === -1))).sort();
    const cols = skills.concat(extra);
    const byId = {};
    o.allPeople.forEach((p) => { byId[p.id] = p; });
    const people = o.people.slice().sort((a, b) => (a.full_name || a.email || "").localeCompare(b.full_name || b.email || ""));
    const cell = function (st) {
      if (!st) return h("td", null, h("span", { class: "cell cell-none" }, "–"));
      if (st.status === "not_yet") return h("td", null, h("span", { class: "cell cell-fail" }, "Not yet"), h("span", { class: "sub" }, shortDate(st.latest.assessed_on)));
      if (st.status === "due") return h("td", null, h("span", { class: "cell cell-due" }, "Due"), h("span", { class: "sub" }, "since " + shortDate(st.due)));
      return h("td", null, h("span", { class: "cell cell-cert" }, "✓"), h("span", { class: "sub" + (st.status === "soon" ? " is-soon" : "") }, "until " + shortDate(st.due)));
    };
    const nameOf = (p) => p.full_name || p.email || "Unnamed";
    const matrixRows = people.map(function (p) {
      const states = practicalState(byPerson[p.id] || []);
      const current = states.filter((x) => x.status === "current" || x.status === "soon").length;
      return h("tr", null,
        h("td", null, o.linkNames ? h("a", { href: "#/training/record/" + encodeURIComponent("p:" + p.id) }, nameOf(p)) : nameOf(p),
          h("span", { class: "sub" }, (p.station_codes || []).join(", ") || "No station")),
        cols.map((sk) => cell(states.find((x) => x.skill === sk))),
        h("td", null, String(current)));
    });

    const may = (sk) => !o.allowed || o.allowed.indexOf(sk) !== -1;
    const pick = h("select", { id: "pa-person" }, [h("option", { value: "" }, "Choose a person…")].concat(
      o.allPeople.filter((p) => p.id !== state.profile.id)
        .sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
        .map((p) => h("option", { value: p.id }, nameOf(p) + ((p.station_codes || []).length ? " – " + p.station_codes.join(", ") : "")))));
    const date = h("input", { id: "pa-date", type: "date", value: todayIso(), max: todayIso() });
    const result = h("select", { id: "pa-result" }, h("option", { value: "competent" }, "Competent"), h("option", { value: "not_yet" }, "Not yet competent – more training needed"));
    const notes = h("input", { id: "pa-notes", type: "text", placeholder: "Optional, e.g. assessed on a G650 at BIKF" });
    const boxes = skills.map((sk, i) => h("input", { type: "checkbox", id: "pa-sk-" + i, value: sk, disabled: !may(sk) }));
    const pmsg = h("p", { class: "status", role: "status" });
    const form = h("form", { class: "practical-form", onsubmit: async function (e) {
      e.preventDefault();
      const chosen = boxes.filter((b) => b.checked && !b.disabled).map((b) => b.value);
      if (!pick.value) { setStatus(pmsg, "Choose the person assessed.", true); return; }
      if (!chosen.length) { setStatus(pmsg, "Tick at least one task.", true); return; }
      const person = byId[pick.value];
      const rows = chosen.map((sk) => ({ profile_id: pick.value, skill: sk, assessed_on: date.value, result: result.value,
        notes: notes.value.trim() || null, station: (person.station_codes || []).join(", ") || null }));
      const { error } = await ctx.db.from("practical_signoffs").insert(rows);
      if (error) { setStatus(pmsg, error.message, true); return; }
      await ctx.logEvent("practical_signed_off", { profile_id: pick.value, skills: chosen, result: result.value, assessed_on: date.value });
      notice = { text: `${nameOf(person)}: ${chosen.length} ${chosen.length === 1 ? "task" : "tasks"} ${result.value === "competent" ? "signed off as competent" : "recorded as not yet competent"}.` };
      o.onSaved();
    } },
      h("h3", null, "Record practical assessments"),
      h("p", { class: "fineprint" }, "Watch the person do each task to its SOP procedure, then tick the tasks assessed. Record only the tasks this person does. Your name goes on each sign-off, and you can’t sign off your own." +
        (o.allowed ? " As a ramp trainer you can assess only the tasks you are signed off on yourself; the others are greyed out." : "")),
      h("div", { class: "form-grid" },
        h("div", { class: "field" }, h("label", { for: "pa-person" }, "Person"), pick),
        h("div", { class: "field" }, h("label", { for: "pa-date" }, "Assessed on"), date),
        h("div", { class: "field" }, h("label", { for: "pa-result" }, "Result"), result)),
      h("fieldset", { class: "pa-tasks" }, h("legend", null, "Tasks assessed"),
        h("div", { class: "pa-task-grid" }, skills.map((sk, i) => h("label", { class: "choice" + (may(sk) ? "" : " is-disabled"), for: "pa-sk-" + i }, boxes[i], h("span", null, sk))))),
      h("div", { class: "field field-wide" }, h("label", { for: "pa-notes" }, "Notes"), notes),
      h("div", { class: "row" }, h("button", { class: "btn", type: "submit", disabled: o.allowed && !o.allowed.length }, "Sign off")),
      pmsg);

    return h("section", { class: "panel", "aria-labelledby": "practical-h" },
      h("h2", { id: "practical-h" }, "Practical assessments"),
      h("p", null, `Hands-on tasks assessed on the ramp, renewed every 12 months (Training Manual GH-TRN-001). ${prRows.length ? "" : "None are recorded yet."}`),
      h("div", { class: "table-wrap" }, h("table", { class: "matrix practical-matrix" },
        h("thead", null, h("tr", null, h("th", null, "Person"), cols.map((sk) => h("th", { title: sk }, PRACTICAL_SHORT[sk] || sk)), h("th", null, "Current"))),
        h("tbody", null, matrixRows))),
      h("p", { class: "fineprint" }, "✓ competent (until the renewal date) · Due – renewal overdue · Not yet – more training needed · – not assessed. " +
        cols.map((sk) => (PRACTICAL_SHORT[sk] || sk) + " " + sk).join(" · ")),
      form);
  }

  // Ramp trainers (not management): practical assessments only.
  async function showPractical(main, ctx) {
    const { h, fill, pageHead, state } = ctx;
    fill(main, pageHead("Practical assessments"), tabs(ctx, "practical"), h("p", { class: "empty" }, "Loading…"));
    const [pp, pr] = await Promise.all([
      ctx.db.rpc("practical_people"),
      ctx.db.from("practical_signoffs").select("*").order("assessed_on")
    ]);
    if (pp.error || pr.error) {
      fill(main, pageHead("Practical assessments"), tabs(ctx, "practical"), h("p", { class: "notice" }, (pp.error || pr.error).message));
      return;
    }
    const people = pp.data || [];
    const rows = pr.data || [];
    const mine = practicalState(rows.filter((r) => r.profile_id === state.profile.id));
    const allowed = mine.filter((x) => x.status === "current" || x.status === "soon").map((x) => x.skill);
    fill(main,
      pageHead("Practical assessments", "As a ramp trainer you assess others on the ramp and record it here (Training Manual GH-TRN-001 §5)."),
      tabs(ctx, "practical"),
      noticeBox(ctx),
      allowed.length
        ? h("p", { class: "fineprint" }, "You can assess: " + allowed.join(", ") + ".")
        : h("p", { class: "notice" }, "You aren’t signed off on any practical task yourself yet, so you can’t assess others. Ask management to assess you first."),
      practicalSection(ctx, { people: people, allPeople: people, rows: rows, allowed: allowed, linkNames: false, onSaved: () => showPractical(main, ctx) }));
  }

  async function showRecords(main, ctx) {
    const { h, fill, pageHead, state, setStatus } = ctx;
    const isManagement = state.profile.role === "management";
    fill(main, pageHead("Training records"), tabs(ctx, "records"), h("p", { class: "empty" }, "Loading records…"));

    const data = await loadAll(ctx);
    const peopleById = {};
    data.people.forEach((p) => { peopleById[p.id] = p; });

    // Group everything by person: linked records by account, old ones by name.
    const learners = {};
    function learnerFor(row) {
      const key = row.profile_id ? "p:" + row.profile_id : "n:" + row.name_key;
      if (!learners[key]) {
        const p = row.profile_id ? peopleById[row.profile_id] : null;
        learners[key] = {
          key: key,
          profileId: row.profile_id || null,
          name: p ? (p.full_name || p.email) : row.learner_name,
          stations: p ? (p.station_codes || []) : (row.station ? [row.station] : []),
          station: p ? (p.station_codes || []).join(", ") : (row.station || ""),
          atts: [],
          certs: [],
          last: ""
        };
      }
      return learners[key];
    }
    data.people.forEach((p) => { if (p.active) learnerFor({ profile_id: p.id }); });
    data.attempts.forEach((a) => {
      const L = learnerFor(a);
      L.atts.push(a);
      if (a.attempted_at > L.last) L.last = a.attempted_at;
    });
    data.certs.forEach((c) => learnerFor(c).certs.push(c));

    const all = Object.values(learners).sort((x, y) => x.name.localeCompare(y.name));
    const shown = all.filter((L) => recordsStation === "All" || L.stations.indexOf(recordsStation) !== -1);

    // ----- station filter and export
    const stationOptions = ["All"].concat(state.stations.map((s) => s.code), ["Multiple"]);
    const filter = h(
      "select",
      {
        id: "records-station",
        onchange: function (e) { recordsStation = e.target.value; showRecords(main, ctx); }
      },
      stationOptions.map((s) => h("option", { value: s, selected: s === recordsStation }, s))
    );
    const exportBtn = h("button", { class: "btn btn-quiet", type: "button", onclick: function () { exportCsv(all); } }, "Export CSV");

    // ----- sign-off queue (management)
    const queueStatus = h("p", { class: "status", role: "status" });
    const queue = [];
    if (isManagement) {
      all.forEach((L) => {
        if (!L.profileId) return;
        MODULES.forEach((m) => {
          const c = cycleFor(L.atts, L.certs, m);
          if (c.awaiting) queue.push({ L: L, m: m, b: { best: c.best, passedAt: c.completedAt, renewal: !!c.previous.length || !!c.cert } });
        });
      });
    }
    const missingTitle = isManagement && !(state.profile.full_name && state.profile.job_title);
    const queuePanel = isManagement
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "queue-h" },
          h("h2", { id: "queue-h" }, `Awaiting sign-off: ${queue.length}`),
          missingTitle
            ? h("p", { class: "notice" }, "Add your name and job title under Your details on the Home page. They’re printed on the certificates you sign.")
            : h("p", null, `Certificates you sign show ${state.profile.full_name}, ${state.profile.job_title}. Confirm any practical assessment is complete before signing off.`),
          queue.length
            ? h(
                "div",
                { class: "table-wrap" },
                h(
                  "table",
                  null,
                  h("thead", null, h("tr", null, h("th", null, "Person"), h("th", null, "Module"), h("th", null, "Best"), h("th", null, "Passed"), h("th", null, ""))),
                  h(
                    "tbody",
                    null,
                    queue.map(function (item) {
                      if (item.L.profileId === state.profile.id) {
                        return h("tr", null,
                          h("td", null, item.L.name, h("span", { class: "sub" }, item.L.station || "No station")),
                          h("td", null, item.m.title), h("td", null, item.b.best + "%"), h("td", null, fmtDate(item.b.passedAt)),
                          h("td", null, h("span", { class: "sub" }, "Another manager signs this off")));
                      }
                      const btn = h(
                        "button",
                        {
                          class: "btn btn-small",
                          type: "button",
                          disabled: missingTitle,
                          onclick: async function () {
                            btn.disabled = true;
                            const { error } = await ctx.db.rpc("training_sign_off", {
                              p_profile_id: item.L.profileId,
                              p_module: item.m.id,
                              p_module_code: item.m.code,
                              p_module_title: item.m.title,
                              p_part: item.m.part,
                              p_manual: T.manual
                            });
                            if (error) { btn.disabled = false; setStatus(queueStatus, error.message, true); return; }
                            notice = { text: `Signed off ${item.L.name}: ${item.m.title}.` };
                            showRecords(main, ctx);
                          }
                        },
                        "Sign off"
                      );
                      return h(
                        "tr",
                        null,
                        h("td", null, item.L.name, h("span", { class: "sub" }, item.L.station || "No station")),
                        h("td", null, item.m.title),
                        h("td", null, item.b.best + "%"),
                        h("td", null, fmtDate(item.b.passedAt)),
                        h("td", null, btn)
                      );
                    })
                  )
                )
              )
            : h("p", { class: "empty" }, "Nothing waiting. Passed modules appear here until someone in management signs them off."),
          queueStatus
        )
      : null;

    // ----- certificates needing a countersignature (management, database update 57)
    const counterStatus = h("p", { class: "status", role: "status" });
    const toCounter = isManagement ? data.certs.filter(needsCountersign) : [];
    const mineToDo = toCounter.filter((c) => canCountersign(state, c));
    const nameOf = (c) => { const p = c.profile_id ? peopleById[c.profile_id] : null; return p ? (p.full_name || p.email) : c.learner_name; };
    const countersign = async function (c) {
      const { error } = await ctx.db.rpc("training_countersign", { p_signoff_id: c.id });
      if (error) throw error;
      await ctx.logEvent("training_countersigned", { cert_no: c.cert_no });
    };
    const counterPanel = isManagement && toCounter.length
      ? h("section", { class: "panel", "aria-labelledby": "counter-h" },
          h("h2", { id: "counter-h" }, `Needs countersignature: ${toCounter.length}`),
          h("p", null, "Certificates signed off by the person themselves, or by the shared IAA Management account. Another member of management checks the result and countersigns. You can’t countersign your own training, or a certificate you signed."),
          mineToDo.length > 1
            ? h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: async function (e) {
                const btn = e.currentTarget;
                if (!confirm(`Countersign ${mineToDo.length} certificates? Your name goes on each one as countersignatory.`)) return;
                btn.disabled = true;
                let done = 0;
                for (const c of mineToDo) {
                  try { await countersign(c); done += 1; setStatus(counterStatus, `Countersigned ${done} of ${mineToDo.length}…`); }
                  catch (err) { setStatus(counterStatus, `${c.cert_no}: ${err.message}`, true); btn.disabled = false; return; }
                }
                notice = { text: `Countersigned ${done} ${done === 1 ? "certificate" : "certificates"}.` };
                showRecords(main, ctx);
              } }, `Countersign all ${mineToDo.length} you can`))
            : null,
          h("div", { class: "table-wrap" }, h("table", null,
            h("thead", null, h("tr", null, h("th", null, "Person"), h("th", null, "Module"), h("th", null, "Signed off by"), h("th", null, ""))),
            h("tbody", null, toCounter
              .slice().sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || String(a.module_code).localeCompare(String(b.module_code)))
              .map(function (c) {
                const ok = canCountersign(state, c);
                const btn = ok ? h("button", { class: "btn btn-small", type: "button", onclick: async function () {
                  btn.disabled = true;
                  try { await countersign(c); } catch (err) { btn.disabled = false; setStatus(counterStatus, err.message, true); return; }
                  notice = { text: `Countersigned ${nameOf(c)}: ${c.module_title || c.module}.` };
                  showRecords(main, ctx);
                } }, "Countersign") : null;
                return h("tr", null,
                  h("td", null, nameOf(c)),
                  h("td", null, h("a", { href: "#/training/cert/" + c.id }, (c.module_code ? c.module_code + " " : "") + (c.module_title || c.module)), h("span", { class: "sub mono" }, c.cert_no)),
                  h("td", null, c.signer_name, h("span", { class: "sub" }, fmtDate(c.signed_at) + (c.signer_profile_id && c.signer_profile_id === c.profile_id ? " · own training" : ""))),
                  h("td", null, btn || h("span", { class: "sub" }, c.profile_id === state.profile.id ? "Your training – another manager countersigns" : "Another manager countersigns")));
              })))),
          counterStatus)
      : null;

    // ----- practical assessments (management)
    let practicalPanel = null;
    if (isManagement && (T.practical || []).length) {
      practicalPanel = practicalSection(ctx, {
        people: data.people.filter((p) => p.active && (recordsStation === "All" || (p.station_codes || []).indexOf(recordsStation) !== -1)),
        allPeople: data.people.filter((p) => p.active),
        rows: data.practical || [],
        allowed: null,
        linkNames: true,
        onSaved: () => showRecords(main, ctx)
      });
    }

    // ----- link old records (management)
    const unlinked = all.filter((L) => !L.profileId && (L.atts.length || L.certs.length));
    const linkStatus = h("p", { class: "status", role: "status" });
    const linkPanel = isManagement && unlinked.length
      ? h(
          "section",
          { class: "panel", "aria-labelledby": "link-h" },
          h("h2", { id: "link-h" }, `Link old records: ${unlinked.length}`),
          h("p", null, "These results came from the old training page, which only knew the name people typed in. Choose the portal account each name belongs to. Their attempts and certificates then show in their own training record. People need to have signed in to the portal at least once to appear in the list."),
          h(
            "div",
            { class: "table-wrap" },
            h(
              "table",
              null,
              h("thead", null, h("tr", null, h("th", null, "Name on old records"), h("th", null, "Records"), h("th", null, "Portal account"), h("th", null, ""))),
              h(
                "tbody",
                null,
                unlinked.map(function (L) {
                  const nameKey = L.key.slice(2);
                  const guess = data.people.find((p) => (p.full_name || "").trim().toLowerCase().replace(/\s+/g, " ") === nameKey);
                  const pick = h(
                    "select",
                    { "aria-label": "Portal account for " + L.name },
                    h("option", { value: "", selected: !guess }, "Choose…"),
                    data.people.map((p) => h("option", { value: p.id, selected: guess && guess.id === p.id }, (p.full_name || "No name") + " – " + p.email))
                  );
                  const btn = h(
                    "button",
                    {
                      class: "btn btn-small",
                      type: "button",
                      onclick: async function () {
                        if (!pick.value) { setStatus(linkStatus, "Choose a portal account first.", true); return; }
                        const person = peopleById[pick.value];
                        if (!confirm(`Link all old records for “${L.name}” to ${person.full_name || person.email}?`)) return;
                        btn.disabled = true;
                        const { error } = await ctx.db.rpc("training_link_records", { p_name_key: nameKey, p_profile_id: pick.value });
                        if (error) { btn.disabled = false; setStatus(linkStatus, error.message, true); return; }
                        notice = { text: `Linked the old records for ${L.name}.` };
                        showRecords(main, ctx);
                      }
                    },
                    "Link"
                  );
                  return h(
                    "tr",
                    null,
                    h("td", null, L.name, h("span", { class: "sub" }, L.station || "")),
                    h("td", null, `${L.atts.length} ${L.atts.length === 1 ? "attempt" : "attempts"}, ${L.certs.length} ${L.certs.length === 1 ? "certificate" : "certificates"}`),
                    h("td", null, pick),
                    h("td", null, btn)
                  );
                })
              )
            )
          ),
          linkStatus
        )
      : null;

    // ----- matrix of everyone
    const head = h("tr", null, h("th", null, "Person"), MODULES.map((m) => h("th", { title: m.title }, m.code)), h("th", null, "Current"), h("th", null, "Last activity"));
    const rows = shown.map(function (L) {
      let n = 0;
      const required = MODULES.filter((m) => appliesTo(m, L.stations));
      const cells = MODULES.map(function (m) {
        const c = cycleFor(L.atts, L.certs, m);
        const needed = appliesTo(m, L.stations);
        if (!needed && c.status === "none") return h("td", null, h("span", { class: "cell cell-none", title: "Not required: other station" }, "n/a"));
        if (c.status === "none") return h("td", null, h("span", { class: "cell cell-none" }, "–"));
        if (c.status === "failed") return h("td", null, h("span", { class: "cell cell-fail" }, c.best + "%"), h("span", { class: "sub" }, c.tries + (c.tries === 1 ? " try" : " tries")));
        if (c.status === "due") return h("td", null, h("span", { class: "cell cell-due" }, "Due"), h("span", { class: "sub" }, "since " + shortDate(c.due)));
        if (needed) n += 1;
        const until = h("span", { class: "sub" + (c.status === "soon" ? " is-soon" : "") }, "until " + shortDate(c.due));
        if (c.awaiting) return h("td", null, h("span", { class: "cell cell-pass" }, "✓ " + c.best + "%"), h("span", { class: "sub" }, "Awaiting sign-off"), until);
        return h("td", null, h("a", { class: "cell cell-cert", href: "#/training/cert/" + c.cert.id }, "★ " + c.cert.pct + "%"), until);
      });
      return h(
        "tr",
        null,
        h("td", null, h("a", { href: "#/training/record/" + encodeURIComponent(L.key) }, L.name), h("span", { class: "sub" }, (L.station || "No station") + (L.profileId ? "" : " · old records, not linked")),
          isManagement && window.IAAReminders && L.profileId && peopleById[L.profileId] && peopleById[L.profileId].active && L.profileId !== state.profile.id
            ? window.IAAReminders.button(ctx, peopleById[L.profileId], { label: "Remind" }) : null),
        cells,
        h("td", null, `${n}/${required.length}`),
        h("td", { class: "sub-cell" }, L.last ? fmtDate(L.last) : "Not started")
      );
    });

    const fullyDone = shown.filter((L) => MODULES.filter((m) => appliesTo(m, L.stations)).every((m) => isCurrent(cycleFor(L.atts, L.certs, m)))).length;

    fill(
      main,
      pageHead("Training records", isManagement ? "Everyone’s progress, sign-off and certificates." : "Progress for staff at your station."),
      tabs(ctx, "records"),
      noticeBox(ctx),
      h(
        "div",
        { class: "row" },
        h("div", { class: "field" }, h("label", { for: "records-station" }, "Station"), filter),
        exportBtn,
        isManagement && window.IAAReminders ? window.IAAReminders.bulkButton(ctx) : null
      ),
      h("p", { class: "fineprint" }, `${shown.length} people, ${fullyDone} with all their required modules passed.`),
      queuePanel,
      counterPanel,
      linkPanel,
      h(
        "section",
        { class: "panel", "aria-labelledby": "matrix-h" },
        h("h2", { id: "matrix-h" }, "Everyone"),
        h("div", { class: "table-wrap" }, h("table", { class: "matrix" }, h("thead", null, head), h("tbody", null, rows))),
        h("p", { class: "fineprint" }, "★ certified (select to view) · ✓ passed, awaiting sign-off · % best score so far · n/a not required (other station)"),
        h("p", { class: "fineprint" }, MODULES.map((m) => m.code + " " + m.title).join(" · "))
      ),
      practicalPanel
    );
  }

  function exportCsv(all) {
    const rows = [["Date", "Name", "Station", "Module", "Score", "Total", "Percent", "Passed", "Certificate no.", "Signed off by", "Signed off on", "Manual version", "Source"]];
    const atts = [];
    all.forEach((L) => L.atts.forEach((a) => atts.push({ L: L, a: a })));
    atts.sort((x, y) => x.a.attempted_at.localeCompare(y.a.attempted_at));
    atts.forEach(function (item) {
      const a = item.a;
      const c = a.passed ? item.L.certs.find((x) => x.module === a.module) : null;
      rows.push([a.attempted_at, item.L.name, item.L.station, a.module_title, a.score, a.total, a.pct, a.passed ? "Yes" : "No",
        c ? c.cert_no : "", c ? c.signer_name : "", c ? c.signed_at : "", a.manual, a.source === "legacy" ? "Old training page" : "Portal"]);
    });
    const csv = "\ufeff" + rows.map((r) => r.map((v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `IAA_training_records_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
})();
