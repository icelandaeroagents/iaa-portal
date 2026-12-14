/* Iceland Aero Agents – Staff Portal
   /api/drive-files – files training records and reports in Google Drive.

   Runs every 10 minutes (vercel.json). Inside the backups folder (the same
   Shared drive and service account as the weekly Notion backup) it keeps:

     Training records/<Name>/Training record – <Name>.pdf
         One per person, made again each time they are signed off: a module
         certificate, a practical assessment, or a certificate revoked. The
         same file is updated, so the link stays the same and Google Drive
         keeps the earlier versions (File → Version history).
     Manuals – approved/GH-SMS-001 Rev 2.0 – Safety Management System Manual/
         Each manual approved in the portal (database update 58): the
         approved Word file and its approval record (who reviewed, checked
         and approved it, and when). Filed once per approved version.
     Reports/<Year>/R-0012 – 2026-12-04 – Incident – BIKF.pdf
         A copy of each report, made a few minutes after it is submitted (so
         its photos are in), with the photos. Confidential and anonymous
         reporters are never named. Filed once – later changes in the portal
         don't change the copy.

   The first runs also file every existing report and training record.
   What has been filed is kept in drive_files (database update 54), so
   nothing is filed twice. Problems show on the Backups page.

   GET  (Vercel, with CRON_SECRET)  – the 10-minute run
   POST (the Backups page)          – "File now": the same run, only does what is waiting
   GET ?status                      – is Google Drive set up?
   Settings in Vercel (already there for the Notion backup):
     GOOGLE_SERVICE_ACCOUNT_JSON, GOOGLE_DRIVE_FOLDER_ID, DATABASE_URL, CRON_SECRET */
"use strict";

require("../lib/dates");   // DD/MM/YYYY dates
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { Pool } = require("pg");
const drive = require("../lib/drive");
const { jsPDF } = require("../public/vendor/jspdf-2.5.1.umd.min.js");

const BUDGET_MS = Number(process.env.DRIVE_BUDGET_MS || 200000);   // work per run (the function may run 300 s)
const MAX_TRIES = 12;                                               // then it waits for "Try again" on the Backups page
const LOCK = 5405401;                                               // only one run at a time
const TRAINING_FOLDER = "Training records", REPORTS_FOLDER = "Reports", MANUALS_FOLDER = "Manuals – approved";

// ----------------------------------------------------------------------
// Database
// ----------------------------------------------------------------------
let pool = null;
function db() {
  if (!pool) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    pool = new Pool({ connectionString: url, max: 3, ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false } });
  }
  return pool;
}
const q = (sql, args) => db().query(sql, args);
const isoOf = (v) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
function isoRows(rows) {
  return rows.map((r) => { const o = {}; Object.keys(r).forEach((k) => { o[k] = r[k] instanceof Date ? r[k].toISOString() : r[k]; }); return o; });
}

async function remember(kind, key, fields) {
  const cols = Object.keys(fields);
  await q(`insert into public.drive_files (kind, item_key, ${cols.join(", ")}, updated_at)
           values ($1, $2, ${cols.map((c, i) => "$" + (i + 3)).join(", ")}, now())
           on conflict (kind, item_key) do update set ${cols.map((c) => c + " = excluded." + c).join(", ")}, updated_at = now()`,
    [kind, String(key)].concat(cols.map((c) => fields[c])));
}
async function failed(kind, key, title, err) {
  const msg = String(err && err.message ? err.message : err).slice(0, 500);
  await q(`insert into public.drive_files (kind, item_key, title, tries, error, updated_at) values ($1, $2, $3, 1, $4, now())
           on conflict (kind, item_key) do update set tries = public.drive_files.tries + 1, error = excluded.error, title = excluded.title, updated_at = now()`,
    [kind, String(key), title, msg]);
}

// ----------------------------------------------------------------------
// Folders: "Training records", "Reports/2026" … inside the backups folder,
// found or made once and remembered (and made again if someone deletes one).
// ----------------------------------------------------------------------
const known = {};
async function folderAt(parts) {
  let parent = drive.rootFolder(), sofar = "";
  for (const p of parts) {
    sofar = sofar ? sofar + "/" + p : p;
    if (!known[sofar]) {
      const row = (await q("select folder_id from public.drive_folders where path = $1", [sofar])).rows[0];
      let id = row && (await drive.alive(row.folder_id)) ? row.folder_id : null;
      if (!id) {
        id = await drive.folder(p, parent);
        await q(`insert into public.drive_folders (path, folder_id) values ($1, $2)
                 on conflict (path) do update set folder_id = excluded.folder_id, created_at = now()`, [sofar, id]);
      }
      known[sofar] = id;
    }
    parent = known[sofar];
  }
  return parent;
}

// ----------------------------------------------------------------------
// PDF helpers (the same look as the portal's own training record PDF)
// ----------------------------------------------------------------------
const W = 210, H = 297, L = 18, R = W - 18;
const teal = [8, 143, 131], navy = [27, 42, 65], grey = [91, 104, 102], red = [180, 35, 24];
// The PDF's built-in font only has Western European letters (Icelandic is fine):
// anything else becomes its plain letter, e.g. ł → l, ą → a.
const SPECIAL = { "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i", "ß": "ss", "‑": "-", "−": "-" };
function clean(s) {
  return String(s == null ? "" : s).replace(/[^\x00-\xff–—‘’“”•…€™ŒœŠšŸŽž]/g, function (c) {
    if (SPECIAL[c]) return SPECIAL[c];
    const base = c.normalize("NFD").replace(/[̀-ͯ]/g, "");
    return base !== c && /^[\x00-\xff]+$/.test(base) ? base : "?";
  });
}
function pdfKit() {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const frame = function () {
    doc.setDrawColor.apply(doc, teal); doc.setLineWidth(1.6); doc.rect(8, 8, W - 16, H - 16);
    doc.setLineWidth(0.3); doc.rect(11, 11, W - 22, H - 22);
  };
  const txt = function (t, x, y, size, style, col, opts) {
    doc.setFont("helvetica", style || "normal"); doc.setFontSize(size); doc.setTextColor.apply(doc, col || navy);
    doc.text(Array.isArray(t) ? t.map(clean) : clean(t), x, y, opts || {});
  };
  const split = function (t, width, size, style) {
    doc.setFont("helvetica", style || "normal"); doc.setFontSize(size);
    return doc.splitTextToSize(clean(t), width);
  };
  return { doc: doc, frame: frame, txt: txt, split: split };
}
const pdfBuffer = (doc) => Buffer.from(doc.output("arraybuffer"));

// ----------------------------------------------------------------------
// Training records
// ----------------------------------------------------------------------
let T = null;
function training() {
  if (!T) {
    const sandbox = { window: {} };
    // Included with this function in vercel.json. Looked for next to this file first, then in the project folder.
    const file = [path.join(__dirname, "..", "public", "training-content.js"), path.join(process.cwd(), "public", "training-content.js")]
      .find((f) => fs.existsSync(f));
    if (!file) throw new Error("Training content (public/training-content.js) wasn’t included with this function – check vercel.json");
    vm.runInNewContext(fs.readFileSync(file, "utf8"), sandbox);
    T = sandbox.window.TRAINING;
    if (!T || !T.modules) throw new Error("Training content not found");
  }
  return T;
}
const DAY = 86400000;
const todayIso = () => new Date().toISOString().slice(0, 10);
const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); } catch (e) { return ""; } };
const shortDate = (iso) => new Date(iso + (String(iso).length === 10 ? "T12:00:00Z" : "")).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const appliesTo = (m, codes) => !m.stations || (codes || []).some((c) => m.stations.indexOf(c) !== -1);

// The same rules as the Training page (public/training.js).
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
  const due = completedAt ? training().dueDate(completedAt, m) : null;
  const daysLeft = due ? Math.round((Date.parse(due) - Date.parse(todayIso())) / DAY) : null;
  const status = !completedAt ? (mine.length ? "failed" : "none") : daysLeft <= 0 ? "due" : daysLeft <= 30 ? "soon" : "current";
  return { status: status, due: due, completedAt: completedAt, awaiting: awaiting, cert: awaiting ? null : lastCert, previous: cs.filter((c) => c !== (awaiting ? null : lastCert)) };
}
function practicalState(list) {
  const bySkill = {};
  list.slice().sort((x, y) => String(x.assessed_on).localeCompare(String(y.assessed_on)) || x.id - y.id)
    .forEach((r) => { (bySkill[r.skill] = bySkill[r.skill] || []).push(r); });
  return Object.keys(bySkill).sort().map(function (skill) {
    const rows = bySkill[skill];
    const latest = rows[rows.length - 1];
    const due = latest.result === "competent" ? training().dueDate(latest.assessed_on, { renewal: training().practicalRenewal || { months: 12 } }) : null;
    const daysLeft = due ? Math.round((Date.parse(due) - Date.parse(todayIso())) / DAY) : null;
    const status = latest.result !== "competent" ? "not_yet" : daysLeft <= 0 ? "due" : daysLeft <= 30 ? "soon" : "current";
    return { skill: skill, latest: latest, due: due, status: status };
  });
}
function buildRecord(person, atts, certs, practical) {
  const TT = training();
  const isCurrent = (c) => c.status === "current" || c.status === "soon";
  const rows = TT.modules
    .filter((m) => appliesTo(m, person.stations) || atts.some((a) => a.module === m.id) || certs.some((c) => c.module === m.id))
    .map(function (m) {
      const c = cycleFor(atts, certs, m);
      return {
        code: m.code, title: m.title, part: m.part, required: appliesTo(m, person.stations),
        result: isCurrent(c) ? "Pass" : c.status === "due" ? "Due" : c.status === "failed" ? "Fail" : "Not taken",
        date: c.completedAt, until: c.due && c.status !== "due" ? shortDate(c.due) : null,
        cert: c.cert ? c.cert.cert_no : null, signer: c.cert ? c.cert.signer_name : null, signed: c.cert ? c.cert.signed_at : null,
        counter: c.cert && c.cert.countersigned_at ? "countersigned by " + c.cert.countersigned_by_name + ", " + fmtDate(c.cert.countersigned_at) : null,
        previous: c.previous.map((p) => ({ code: m.code, title: m.title, date: p.passed_at, cert: p.cert_no, signer: p.signer_name, signed: p.signed_at,
          counter: p.countersigned_at ? "countersigned by " + p.countersigned_by_name + ", " + fmtDate(p.countersigned_at) : null }))
      };
    });
  const required = rows.filter((r) => r.required);
  const content = rows.filter((r) => r.required || r.date).map((r) => {
    const m = TT.modules.find((x) => x.code === r.code) || {};
    return { code: r.code, title: r.title, competencies: (TT.competencies || {})[m.id] || m.summary || "", topics: (m.lesson || []).map((l) => l.h).join("; ") };
  });
  return {
    person: person, rows: rows, practical: practicalState(practical), content: content,
    previous: [].concat.apply([], rows.map((r) => r.previous)).sort((a, b) => String(b.date).localeCompare(String(a.date))),
    passed: required.filter((r) => r.result === "Pass").length, certified: required.filter((r) => r.cert).length,
    total: required.length, issued: new Date().toISOString(), manual: TT.manual
  };
}
function trainingPdf(rec) {
  const { doc, frame, txt, split } = pdfKit();
  frame();
  txt("ICELAND AERO AGENTS", W / 2, 26, 16, "bold", teal, { align: "center" });
  txt("BIKF  ·  BIRK  ·  BIAR", W / 2, 32, 8, "normal", grey, { align: "center" });
  txt("TRAINING RECORD", W / 2, 46, 20, "bold", navy, { align: "center" });
  let y = 60;
  const p = rec.person;
  const field = function (label, value) { txt(label, L, y, 9, "normal", grey); txt(value, L + 32, y, 10, "bold", navy); y += 6.5; };
  field("Name", p.name);
  if (p.job) field("Job title", p.job);
  field("Stations", p.stations.length ? p.stations.join(", ") : "Not set");
  field("Manual", "Operations Officer SOP Manual v" + rec.manual);
  field("Issued", fmtDate(rec.issued));
  y += 2;
  txt(`${rec.passed} of ${rec.total} required modules passed  ·  ${rec.certified} certified`, L, y, 10, "bold", teal);
  y += 8;
  const cols = [L, L + 78, L + 98, L + 122];
  const certW = R - cols[3];
  const head = function () {
    doc.setFillColor(232, 244, 241); doc.rect(L - 2, y - 5, R - L + 4, 8, "F");
    ["Module", "Result", "Passed", "Certificate"].forEach((c, i) => txt(c, cols[i], y, 9, "bold", navy));
    y += 7;
  };
  head();
  rec.rows.forEach(function (r) {
    const titleLines = split(r.code + "  " + r.title, 74, 9, "bold");
    const partLines = split(r.part + (r.required ? "" : " · not required"), 74, 7.5);
    const signLines = r.cert ? split("Signed off by " + r.signer + ", " + fmtDate(r.signed) + (r.counter ? "; " + r.counter : ""), certW, 7) : [];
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
      doc.text(doc.splitTextToSize(clean(r.cert), certW), cols[3], y);
      txt(signLines, cols[3], y + 4.2, 7, "normal", grey);
    } else {
      txt(r.result === "Pass" ? "Awaiting sign-off" : "–", cols[3], y, 8, "normal", grey);
    }
    y += rowH;
    doc.setDrawColor(210, 225, 221); doc.setLineWidth(0.2); doc.line(L - 2, y - 4, R + 2, y - 4);
  });
  if (rec.practical.length) {
    y += 4;
    if (y + 20 > H - 28) { doc.addPage(); frame(); y = 22; }
    txt("PRACTICAL ASSESSMENTS", L, y, 10, "bold", navy); y += 6;
    rec.practical.forEach(function (pr) {
      if (y + 9 > H - 28) { doc.addPage(); frame(); y = 22; }
      txt(pr.skill, L, y, 8.5, "bold", navy);
      txt("Assessed " + fmtDate(pr.latest.assessed_on), L + 92, y, 8, "normal", navy);
      const st = pr.status === "not_yet" ? "Not yet competent" : pr.status === "due" ? "Due since " + shortDate(pr.due) : "Competent until " + shortDate(pr.due);
      txt(st, L + 132, y, 8, "bold", pr.status === "current" || pr.status === "soon" ? teal : red);
      txt("Signed off by " + (pr.latest.assessor_name || "–"), L + 92, y + 3.6, 7, "normal", grey);
      y += 9;
    });
  }
  if (rec.previous.length) {
    y += 4;
    if (y + 20 > H - 28) { doc.addPage(); frame(); y = 22; }
    txt("PREVIOUS COMPLETIONS", L, y, 10, "bold", navy); y += 6;
    rec.previous.forEach(function (r) {
      if (y + 9 > H - 28) { doc.addPage(); frame(); y = 22; }
      txt(r.code + "  " + r.title, L, y, 8.5, "bold", navy);
      txt("Completed " + fmtDate(r.date), L + 92, y, 8, "normal", navy);
      doc.setFont("courier", "bold"); doc.setFontSize(7.5); doc.setTextColor.apply(doc, grey); doc.text(clean(r.cert || ""), L + 132, y);
      txt("Signed off by " + (r.signer || "–") + ", " + fmtDate(r.signed) + (r.counter ? "; " + r.counter : ""), L + 92, y + 3.6, 7, "normal", grey);
      y += 9;
    });
  }
  if (rec.content.length) {
    y += 4;
    if (y + 24 > H - 28) { doc.addPage(); frame(); y = 22; }
    txt("TRAINING CONTENT AND COMPETENCIES", L, y, 10, "bold", navy); y += 4.5;
    txt("Provider: Iceland Aero Agents, IAA Staff Portal. Assessment: online test, pass mark 80%. A pass means the competencies listed were achieved.", L, y, 7, "normal", grey); y += 6;
    rec.content.forEach(function (c) {
      const comp = split("Competencies: " + c.competencies, R - L - 4, 7.5);
      const top = split("Topics: " + c.topics, R - L - 4, 7.5);
      const need = 4 + comp.length * 3.3 + top.length * 3.1 + 2.5;
      if (y + need > H - 28) { doc.addPage(); frame(); y = 22; }
      txt(c.code + "  " + c.title, L, y, 8.5, "bold", navy); y += 4;
      txt(comp, L + 2, y, 7.5, "normal", navy); y += comp.length * 3.3;
      txt(top, L + 2, y, 7, "normal", grey); y += top.length * 3.1 + 2.5;
    });
  }
  const foot = split("Most modules are retaken every 6 months, winter modules every year before 1 October, Quality Awareness every 36 months. Results are pass or fail only. This record reflects the IAA Staff Portal on the date issued.", W - 44, 7);
  txt(foot, W / 2, H - 20, 7, "normal", grey, { align: "center" });
  return pdfBuffer(doc);
}

// Everyone with at least one sign-off, and what their record reflects now.
// The "stamp" changes when a sign-off is added, revoked or removed, or their name, job or stations change.
async function trainingDue() {
  return (await q(`
    select p.id, p.email, p.full_name, p.job_title, p.station_codes,
           concat_ws(' | ', coalesce(p.full_name, p.email), coalesce(p.job_title, ''), array_to_string(p.station_codes, ','),
             (select count(*) || ':' || coalesce(max(s.signed_at)::text, '') || ':' || coalesce(max(s.revoked_at)::text, '') ||
                     ':' || coalesce(max((to_jsonb(s) ->> 'countersigned_at')), '')
                from public.training_signoffs s where s.profile_id = p.id),
             (select count(*) || ':' || coalesce(max(x.created_at)::text, '') from public.practical_signoffs x where x.profile_id = p.id)) as stamp,
           d.stamp as filed_stamp, d.folder_id, d.file_id, d.title as filed_title
      from public.profiles p
      left join public.drive_files d on d.kind = 'training' and d.item_key = p.id
     where (exists (select 1 from public.training_signoffs s where s.profile_id = p.id)
            or exists (select 1 from public.practical_signoffs x where x.profile_id = p.id))
       and coalesce(d.tries, 0) < $1
     order by p.full_name nulls last`, [MAX_TRIES])).rows.filter((r) => r.stamp !== r.filed_stamp);
}

async function fileTraining(p, sameNames) {
  const name = (p.full_name || p.email || "Unknown").trim();
  // Two people with the same name get their email address on the folder too.
  const folderName = sameNames[name.toLowerCase()] > 1 ? `${name} (${p.email})` : name;
  const fileName = `Training record – ${folderName}.pdf`;
  const [a, c, x] = await Promise.all([
    q("select module, passed, attempted_at from public.training_attempts where profile_id = $1 order by attempted_at", [p.id]),
    q("select module, cert_no, passed_at, signed_at, signer_name, revoked_at, to_jsonb(s) ->> 'countersigned_by_name' as countersigned_by_name, to_jsonb(s) ->> 'countersigned_at' as countersigned_at from public.training_signoffs s where profile_id = $1 and revoked_at is null", [p.id]),
    q("select id, skill, assessed_on::text as assessed_on, result, assessor_name, notes from public.practical_signoffs where profile_id = $1", [p.id])
  ]);
  const person = { name: name, job: p.job_title || "", stations: p.station_codes || [] };
  const pdf = trainingPdf(buildRecord(person, isoRows(a.rows), isoRows(c.rows), x.rows));

  const top = await folderAt([TRAINING_FOLDER]);
  let folderId = p.folder_id && (await drive.alive(p.folder_id)) ? p.folder_id : null;
  if (folderId && p.filed_title && p.filed_title !== folderName) await drive.rename(folderId, folderName);
  if (!folderId) folderId = await drive.folder(folderName, top);
  let file;
  if (p.file_id && p.folder_id === folderId && (await drive.alive(p.file_id))) file = await drive.replace(p.file_id, fileName, "application/pdf", pdf);
  else file = await drive.upload(fileName, folderId, "application/pdf", pdf);
  await remember("training", p.id, { title: folderName, folder_id: folderId, file_id: file.id, file_url: file.url, stamp: p.stamp, filed_at: new Date(), tries: 0, error: null });
  return folderName;
}

// ----------------------------------------------------------------------
// Reports
// ----------------------------------------------------------------------
const TYPE_LABELS = {
  incident: "Incident", near_miss: "Near miss", injury: "Injury or accident", aircraft_damage: "Aircraft damage",
  equipment_damage: "Equipment (GSE) damage", hazard: "Safety hazard", fod: "FOD or apron defect",
  fuel_spill: "Fuel spill or contamination", dangerous_goods: "Dangerous goods", security: "Security occurrence",
  data_breach: "Data protection breach", customer_complaint: "Customer complaint", other: "Other"
};
const SEVERITY_LABELS = { low: "Low", medium: "Medium", high: "High" };
const reportNumber = (id) => "R-" + String(id).padStart(4, "0");
const when = (v) => new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Atlantic/Reykjavik" });
const isoDay = (v) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Atlantic/Reykjavik" }).format(new Date(v));

async function reportsDue() {
  return (await q(`
    select r.*, s.name as station_name
      from public.reports r
      left join public.stations s on s.code = r.station_code
      left join public.drive_files d on d.kind = 'report' and d.item_key = r.id::text
     where r.created_at < now() - interval '5 minutes'
       and d.file_id is null and coalesce(d.tries, 0) < $1
     order by r.id limit 200`, [MAX_TRIES])).rows;
}

function reportPdf(r, who, photos, filedAt) {
  const { doc, frame, txt, split } = pdfKit();
  const number = reportNumber(r.id), typeLabel = TYPE_LABELS[r.report_type] || r.report_type;
  const mode = r.reporting_mode || "normal";
  const rows = [
    ["Report", number],
    ["Type", typeLabel],
    ["Severity (reporter’s view)", SEVERITY_LABELS[r.severity] || "Not given"],
    ["Date and time", when(r.occurred_at) + " (Iceland time)"],
    ["Station", r.station_code ? r.station_code + (r.station_name ? " – " + r.station_name : "") : "Not given"],
    ["Location", r.location],
    ["Description", r.description],
    ["Who was involved", r.people_involved],
    ["Aircraft", [r.aircraft_registration, r.aircraft_type].filter(Boolean).join(", ")],
    ["Flight number / callsign", r.flight_number],
    ["Operator / customer", r.operator],
    ["Equipment involved", r.equipment],
    ["Witnesses", r.witnesses],
    ["Conditions", r.conditions],
    ["Injuries", r.injuries ? "Yes" + (r.injury_details ? ": " + r.injury_details : "") : "No"],
    ["Damage", r.damage ? "Yes" + (r.damage_details ? ": " + r.damage_details : "") : "No"],
    ["Consequences", r.consequences],
    ["Immediate actions taken", r.immediate_actions],
    ["Suggestion for improvement", r.suggestion],
    ["Reported by", mode === "confidential" ? "Confidential reporter – only the Safety & Security Manager can see who, in the portal"
      : mode === "anonymous" ? "Anonymous – no name was recorded"
      : (who.reporter_name || r.reporter_display || "Unknown") + (who.reporter_email ? " <" + who.reporter_email + ">" : "") + (who.hide_name ? " (name withheld from other staff)" : "")],
    ["Submitted", when(r.created_at) + " (Iceland time)"],
    ["Photos", photos.length ? `${photos.length} (shown below)` : "None"]
  ].filter((row) => row[1] !== null && row[1] !== undefined && String(row[1]).trim() !== "");

  const footer = function () {
    txt(`${number}  ·  Confidential – internal use only  ·  Copy filed from the IAA Staff Portal ${when(filedAt)}`, W / 2, H - 14.5, 7, "normal", grey, { align: "center" });
  };
  const newPage = function () { footer(); doc.addPage(); frame(); return 22; };
  frame();
  txt("ICELAND AERO AGENTS", W / 2, 26, 16, "bold", teal, { align: "center" });
  txt("BIKF  ·  BIRK  ·  BIAR", W / 2, 32, 8, "normal", grey, { align: "center" });
  txt("INTERNAL REPORT", W / 2, 46, 20, "bold", navy, { align: "center" });
  txt(`${number}  ·  ${typeLabel}`, W / 2, 54, 11, "bold", teal, { align: "center" });
  let y = 66;
  const labelW = 46, valueX = L + labelW + 2, valueW = R - valueX;
  const LINE = 9.5 * 1.15 * 25.4 / 72;   // one line of 9.5 pt text, in mm
  rows.forEach(function (row) {
    const label = split(row[0], labelW, 8.5);
    const lines = split(row[1], valueW, 9.5);
    let i = 0;
    while (i < lines.length) {
      if (y + 6 > H - 26) y = newPage();
      const room = Math.max(1, Math.floor((H - 26 - y) / LINE));
      const chunk = lines.slice(i, i + room);
      if (i === 0) txt(label, L, y, 8.5, "normal", grey);
      txt(chunk, valueX, y, 9.5, "normal", navy);
      y += Math.max(chunk.length * LINE, i === 0 ? label.length * 3.45 : 0);
      i += chunk.length;
    }
    y += 2;
    doc.setDrawColor(210, 225, 221); doc.setLineWidth(0.2); doc.line(L - 2, y - 3.2, R + 2, y - 3.2);
    y += 1.5;
  });
  if (photos.length) {
    y += 4;
    if (y + 30 > H - 26) y = newPage();
    txt("PHOTOS", L, y, 10, "bold", navy); y += 5;
    photos.forEach(function (ph, i) {
      const fmt = ph.mime === "image/png" ? "PNG" : ph.mime === "image/webp" ? "WEBP" : "JPEG";
      try {
        const data = new Uint8Array(Buffer.from(ph.data, "base64"));
        const props = doc.getImageProperties(data);
        const ratio = props.height / props.width;
        let w = R - L, hgt = w * ratio;
        const maxH = 120;
        if (hgt > maxH) { hgt = maxH; w = hgt / ratio; }
        if (y + hgt + 8 > H - 26) y = newPage();
        doc.addImage(data, fmt, L + (R - L - w) / 2, y, w, hgt, undefined, "FAST");
        y += hgt + 3;
        txt(`Photo ${i + 1} of ${photos.length}`, W / 2, y + 1.5, 7.5, "normal", grey, { align: "center" });
        y += 7;
      } catch (e) {
        if (y + 8 > H - 26) y = newPage();
        txt(`Photo ${i + 1} couldn’t be added to this PDF – open the report in the portal to see it.`, L, y, 8, "normal", red);
        y += 7;
      }
    });
  }
  footer();
  const pages = doc.getNumberOfPages();
  if (pages > 1) for (let n = 1; n <= pages; n++) { doc.setPage(n); txt(`Page ${n} of ${pages}`, R, 16.5, 7, "normal", grey, { align: "right" }); }
  return pdfBuffer(doc);
}

async function fileReport(r) {
  const [rep, ph] = await Promise.all([
    q("select reporter_name, reporter_email, hide_name from public.report_reporters where report_id = $1", [r.id]),
    q("select mime, data from public.report_photos where report_id = $1 order by id", [r.id])
  ]);
  // Confidential and anonymous reports: never name the reporter.
  const who = (r.reporting_mode || "normal") === "normal" ? rep.rows[0] || {} : {};
  const pdf = reportPdf(r, who, ph.rows, new Date());
  const year = isoDay(r.occurred_at || r.created_at).slice(0, 4);
  const folderId = await folderAt([REPORTS_FOLDER, year]);
  const name = [reportNumber(r.id), isoDay(r.occurred_at || r.created_at), TYPE_LABELS[r.report_type] || r.report_type, r.station_code].filter(Boolean).join(" – ") + ".pdf";
  const file = await drive.upload(name, folderId, "application/pdf", pdf);
  await remember("report", r.id, { title: reportNumber(r.id), folder_id: folderId, file_id: file.id, file_url: file.url, stamp: "filed", filed_at: new Date(), tries: 0, error: null });
  return reportNumber(r.id);
}

// ----------------------------------------------------------------------
// Approved manuals (database update 58)
// ----------------------------------------------------------------------
const STEP_LABELS = { owner: "1. Owner review", compliance: "2. Compliance check", approval: "3. Approval" };
const STEP_STATEMENTS = {
  owner: "Reviewed by the document owner: the content is correct, complete and matches how we work.",
  compliance: "Checked by the Quality & Compliance Manager against Regulation (EU) 2025/20 and Icelandic Regulation 75/2016.",
  approval: "Approved for issue by the Accountable Manager. The issue date is the date of approval."
};
const manualLabel = (m) => [m.reference || m.title, m.approved_revision ? "Rev " + m.approved_revision : null].filter(Boolean).join(" ");
// "GH-SMS-001 Rev 2.0 – Safety Management System Manual", or "Data Protection Policy Rev 3.1" when there is no reference
const manualName = (m) => (m.reference ? `${manualLabel(m)} – ${m.title}` : manualLabel(m));

async function manualsDue() {
  try {
    return (await q(`
      select m.id, m.title, m.reference, m.approved_revision, m.approved_hash, m.issue_date::text as issue_date,
             m.approved_at, m.approved_by_name, m.approved_by_title, m.owner_post, m.file_name, m.drive_name
        from public.manuals m
        left join public.drive_files d on d.kind = 'manual' and d.item_key = m.id || ':' || m.approved_hash
       where m.status = 'approved' and m.approved_hash = m.content_hash
         and d.file_id is null and coalesce(d.tries, 0) < $1
       order by m.sort_order, m.id limit 50`, [MAX_TRIES])).rows;
  } catch (e) {
    if (/does not exist/.test(e.message)) return [];   // before database update 58
    throw e;
  }
}

function approvalPdf(m, sigs, changes, filedAt) {
  const { doc, frame, txt, split } = pdfKit();
  frame();
  txt("ICELAND AERO AGENTS", W / 2, 26, 16, "bold", teal, { align: "center" });
  txt("Íslenska flugafgreiðslufélagið ehf.  ·  BIKF  ·  BIRK  ·  BIAR", W / 2, 32, 8, "normal", grey, { align: "center" });
  txt("APPROVAL RECORD", W / 2, 46, 20, "bold", navy, { align: "center" });
  let y = 58;
  const titleLines = split(m.title, R - L, 13, "bold");
  txt(titleLines, W / 2, y, 13, "bold", navy, { align: "center" });
  y += titleLines.length * 6 + 6;
  const field = function (label, value) {
    if (!value) return;
    const lines = split(value, R - L - 46, 10, "bold");
    txt(label, L, y, 9, "normal", grey); txt(lines, L + 46, y, 10, "bold", navy); y += 4.8 * lines.length + 2;
  };
  field("Reference", m.reference || "–");
  field("Revision", m.approved_revision || "–");
  field("Issue date", m.issue_date ? fmtDate(m.issue_date) : fmtDate(m.approved_at));
  field("Document owner", m.owner_post);
  field("Approved file", m.drive_name || m.file_name);
  field("File fingerprint", (m.approved_hash || "") + " (MD5 – identifies the exact file approved)");
  y += 4;

  doc.setFillColor(232, 244, 241); doc.rect(L - 2, y - 5, R - L + 4, 8, "F");
  txt("Step", L, y, 9, "bold", navy); txt("Signed by", L + 44, y, 9, "bold", navy); txt("Date and time", L + 118, y, 9, "bold", navy);
  y += 8;
  ["owner", "compliance", "approval"].forEach(function (step) {
    const s = sigs.find((x) => x.step === step);
    const stmt = split(STEP_STATEMENTS[step], R - L - 44, 7.5);
    const note = s && s.note ? split("Note: " + s.note, R - L - 44, 7.5) : [];
    const who = s ? split(s.signer_name + (s.signer_title ? ", " + s.signer_title : ""), 70, 9.5, "bold") : ["Not signed"];
    const top = who.length * 4.4 + 0.4;
    const rowH = Math.max(12, top + (stmt.length + note.length) * 3.4 + 6);
    if (y + rowH > H - 30) { doc.addPage(); frame(); y = 24; }
    txt(STEP_LABELS[step], L, y, 9.5, "bold", teal);
    txt(who, L + 44, y, 9.5, "bold", s ? navy : red);
    if (s) txt(when(s.signed_at), L + 118, y, 9, "normal", navy);
    txt(stmt, L + 44, y + top, 7.5, "normal", grey);
    if (note.length) txt(note, L + 44, y + top + stmt.length * 3.4, 7.5, "normal", navy);
    y += rowH;
    doc.setDrawColor(210, 225, 221); doc.setLineWidth(0.2); doc.line(L - 2, y - 5, R + 2, y - 5);
  });

  if (changes.length) {
    y += 2;
    if (y + 16 > H - 30) { doc.addPage(); frame(); y = 24; }
    txt("Changes requested during review", L, y, 10, "bold", navy); y += 6;
    changes.forEach(function (c) {
      const lines = split(`${when(c.signed_at)} – ${c.signer_name}: ${c.note || ""}`, R - L, 8);
      if (y + lines.length * 3.8 > H - 30) { doc.addPage(); frame(); y = 24; }
      txt(lines, L, y, 8, "normal", grey); y += lines.length * 3.8 + 2;
    });
  }
  const foot = split(`Signed in the IAA Staff Portal by each person with their own account. Filed in Google Drive on ${when(filedAt)}, together with the approved Word file. A later revision needs its own approval record.`, W - 44, 7);
  txt(foot, W / 2, H - 20, 7, "normal", grey, { align: "center" });
  return pdfBuffer(doc);
}

async function fileManual(m) {
  const [sg, dx] = await Promise.all([
    q("select step, signer_name, signer_title, signed_at, note, void_at from public.manual_signatures where manual_id = $1 and content_hash = $2 order by signed_at", [m.id, m.approved_hash]),
    q("select docx, html from public.manuals where id = $1", [m.id])
  ]);
  const sigs = sg.rows.filter((s) => s.step !== "changes" && !s.void_at);
  const changes = sg.rows.filter((s) => s.step === "changes");
  const label = manualLabel(m);
  const folderId = await folderAt([MANUALS_FOLDER, manualName(m)]);
  const row = dx.rows[0] || {};
  if (row.docx) await drive.upload(`${manualName(m)}.docx`, folderId, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Buffer.from(row.docx, "base64"));
  else await drive.upload(`${manualName(m)}.html`, folderId, "text/html", Buffer.from(row.html || "", "utf8"));
  const pdf = await drive.upload(`${label} – approval record.pdf`, folderId, "application/pdf", approvalPdf(m, sigs, changes, new Date()));
  await remember("manual", m.id + ":" + m.approved_hash, { title: manualName(m), folder_id: folderId, file_id: pdf.id, file_url: drive.folderUrl(folderId), stamp: m.approved_hash, filed_at: new Date(), tries: 0, error: null });
  return label;
}

// ----------------------------------------------------------------------
// One run
// ----------------------------------------------------------------------
async function tick() {
  if (!drive.configured()) return { skipped: "Google Drive isn’t set up (GOOGLE_SERVICE_ACCOUNT_JSON and GOOGLE_DRIVE_FOLDER_ID)" };
  const client = await db().connect();
  try {
    const got = (await client.query("select pg_try_advisory_lock($1) as ok", [LOCK])).rows[0].ok;
    if (!got) return { skipped: "already running" };
    const started = Date.now();
    const out = { training: [], reports: [], manuals: [], problems: [] };
    const timeLeft = () => Date.now() - started < BUDGET_MS;

    const people = await trainingDue();
    if (people.length) {
      const all = (await q("select lower(trim(coalesce(full_name, email))) as n from public.profiles")).rows;
      const sameNames = {};
      all.forEach((x) => { sameNames[x.n] = (sameNames[x.n] || 0) + 1; });
      for (const p of people) {
        if (!timeLeft()) break;
        try { out.training.push(await fileTraining(p, sameNames)); }
        catch (e) { out.problems.push(`Training record ${p.full_name || p.email}: ${e.message}`); await failed("training", p.id, p.full_name || p.email, e); }
      }
    }
    const reports = await reportsDue();
    for (const r of reports) {
      if (!timeLeft()) break;
      try { out.reports.push(await fileReport(r)); }
      catch (e) { out.problems.push(`${reportNumber(r.id)}: ${e.message}`); await failed("report", r.id, reportNumber(r.id), e); }
    }
    const manuals = await manualsDue();
    for (const m of manuals) {
      if (!timeLeft()) break;
      try { out.manuals.push(await fileManual(m)); }
      catch (e) { out.problems.push(`${manualLabel(m)}: ${e.message}`); await failed("manual", m.id + ":" + m.approved_hash, manualName(m), e); }
    }
    out.waiting = Math.max(0, people.length + reports.length + manuals.length - out.training.length - out.reports.length - out.manuals.length - out.problems.length);
    return out;
  } finally {
    await client.query("select pg_advisory_unlock($1)", [LOCK]).catch(() => {});
    client.release();
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  try {
    const url = new URL(req.url || "/", "http://x");
    if (req.method === "GET" && url.searchParams.has("status")) {
      let sa = null; try { sa = drive.serviceAccount(); } catch (e) { sa = null; }
      return send(res, 200, { google: !!(sa && sa.client_email && sa.private_key), folder: !!drive.rootFolder(), service_account: sa ? sa.client_email : null });
    }
    // The schedule (GET with CRON_SECRET) or "File now" on the Backups page (POST).
    // Both only file what is waiting, so no sign-in is needed for POST.
    if (req.method === "GET") {
      if (process.env.CRON_SECRET && req.headers.authorization !== "Bearer " + process.env.CRON_SECRET) return send(res, 401, { error: "Not allowed" });
    } else if (req.method !== "POST") return send(res, 405, { error: "Use GET or POST" });
    return send(res, 200, await tick());
  } catch (e) {
    console.error("drive-files:", e);
    return send(res, 500, { error: e.message });
  }
};
// For testing
module.exports.trainingPdf = trainingPdf;
module.exports.reportPdf = reportPdf;
module.exports.buildRecord = buildRecord;
module.exports.tick = tick;
module.exports.approvalPdf = approvalPdf;
