/* Iceland Aero Agents – Staff Portal
   /api/manual-import – brings the manuals in from Google Drive.

   Management selects "Import from Google Drive" on the Manuals page. That
   asks for an import (database update 58), and the page then calls this
   function, which does what was asked:

     – reads the Word files in the Manuals folder of the IAA Shared drive
       (tracked-changes copies and templates are left out),
     – adds each one the portal doesn't have yet, and updates the ones that
       have changed in Drive since the last import,
     – reads the reference, revision and document owner from the
       document's control table.

   A changed file becomes a draft in the portal and needs signing again.
   A new manual is visible to management only until someone shares it.
   Anyone can call this, but it only carries out imports that management
   has asked for, and returns no document content.

   Settings in Vercel (already there for the Drive backups):
     GOOGLE_SERVICE_ACCOUNT_JSON, DATABASE_URL
     GOOGLE_MANUALS_FOLDER_ID   optional – the Manuals folder; the IAA Manuals folder if not set */
"use strict";

const { Pool } = require("pg");
const mammoth = require("mammoth");
const drive = require("../lib/drive");

const MANUALS_FOLDER = process.env.GOOGLE_MANUALS_FOLDER_ID || "1B5iuPDowMytDEEjR5ipLXLsVHmnxXxas";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const LEAVE_OUT = /tracked|template|sgha|annex/i;

let pool = null;
function db() {
  if (!pool) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    pool = new Pool({ connectionString: url, max: 2, ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false } });
  }
  return pool;
}
const q = (sql, args) => db().query(sql, args);

// ----------------------------------------------------------------------
// Reading a manual
// ----------------------------------------------------------------------
const decode = (s) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

// "Field | Detail" rows of the document control table(s), as { "document owner": "…" }.
function controlFields(html) {
  const out = {};
  const rows = html.match(/<tr>[\s\S]*?<\/tr>/g) || [];
  rows.slice(0, 40).forEach(function (row) {
    const cells = (row.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/g) || []).map(decode);
    if (cells.length === 2 && cells[0] && cells[0].length < 40) {
      const k = cells[0].toLowerCase().replace(/:$/, "");
      if (!(k in out)) out[k] = cells[1];
    }
  });
  return out;
}

// "03_Safety_Management_System_Manual.docx" → "Safety Management System Manual"
// "IAA_Data_Protection_Policy_v3.1_clean.docx" → "Data Protection Policy"
function titleFrom(name) {
  return String(name).replace(/\.docx$/i, "").replace(/^\d+[_\s-]*/, "").replace(/^IAA[_\s-]+/i, "")
    .replace(/[_\s-]+(clean|final|draft)$/i, "").replace(/[_\s-]+(v\d+(\.\d+)*|\d+\.\d+(\.\d+)*)$/i, "")
    .replace(/_/g, " ").replace(/\s+/g, " ").trim() || name;
}
// The document's own title: the first paragraph that is all bold, e.g.
// "Safety Management System Manual" or "DATA PROTECTION POLICY" (→ "Data Protection Policy").
const SMALL = new Set(["and", "or", "of", "the", "to", "for", "in", "on", "a", "an", "under"]);
function docTitle(html) {
  const paras = html.slice(0, 6000).match(/<p>[\s\S]*?<\/p>/g) || [];
  for (const p of paras.slice(0, 8)) {
    const m = p.match(/^<p>\s*<strong>([\s\S]*?)<\/strong>\s*<\/p>$/);
    if (!m) continue;
    const t = decode(m[1]);
    if (t.length < 5 || t.length > 90 || /^document control$/i.test(t)) continue;
    if (t === t.toUpperCase()) {
      return t.toLowerCase().split(" ").map((w, i) => (i && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
    }
    return t;
  }
  return null;
}
function orderFrom(name) {
  const m = String(name).match(/^(\d+)/);
  return m ? parseInt(m[1], 10) * 10 : 200;
}

// "Safety & Security Manager – Hjalti Þór Guðmundsson" or
// "Data Protection Lead, Iceland Aero Agents (Hjalti Þór Guðmundsson)"
function ownerFrom(v) {
  if (!v) return { post: null, name: null };
  let m = v.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (m) return { post: m[1].replace(/,\s*Iceland Aero Agents$/i, "").trim() || null, name: m[2].trim() };
  m = v.match(/^(.*)\s+[–—-]\s+(.+)$/);
  if (m) return { post: m[1].trim(), name: m[2].trim() };
  return { post: v.trim(), name: null };
}

async function readManual(file, buf) {
  const result = await mammoth.convertToHtml({ buffer: buf });
  const html = result.value.replace(/<p>(\s|&nbsp;)*<\/p>/g, "");
  if (!html.trim()) throw new Error("the document is empty");
  const f = controlFields(html);
  const text = decode(html.slice(0, 20000));
  const ref = f["document reference"] || f["reference"] || ((text.match(/\b[A-Z]{2,3}-[A-Z]{2,4}-\d{3}\b/) || [])[0]) || null;
  const rev = f["revision"] || f["version"] || ((text.match(/\bRevision\s+(\d+(?:\.\d+)?)/) || [])[1]) || null;
  const owner = ownerFrom(f["document owner"] || f["owner"]);
  return {
    title: docTitle(html) || titleFrom(file.name), reference: ref, revision: rev ? String(rev).replace(/^v/i, "").slice(0, 20) : null,
    owner_post: owner.post, owner_name: owner.name, html: html, docx: buf.toString("base64"), file_name: file.name
  };
}

async function ownerId(name) {
  if (!name) return null;
  const exact = await q("select id from public.profiles where role = 'management' and active and lower(trim(full_name)) = lower($1) limit 1", [name.trim()]);
  if (exact.rows[0]) return exact.rows[0].id;
  const parts = name.trim().split(/\s+/);
  const loose = await q(`select id from public.profiles where role = 'management' and active
                          and full_name ilike $1 and full_name ilike $2 limit 2`, [parts[0] + "%", "%" + parts[parts.length - 1]]);
  return loose.rows.length === 1 ? loose.rows[0].id : null;
}

// ----------------------------------------------------------------------
// One import
// ----------------------------------------------------------------------
async function runImport(job) {
  const out = { added: [], updated: [], unchanged: [], left_out: [], problems: [] };
  const files = (await drive.list(MANUALS_FOLDER)).filter((f) => f.mimeType === DOCX || /\.docx$/i.test(f.name));
  const by = "Google Drive import" + (job.requested_by_name ? " (" + job.requested_by_name + ")" : "");
  const existing = (await q("select id, title, reference, revision, owner_id, drive_file_id, drive_modified, content_hash from public.manuals")).rows;

  for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
    if (LEAVE_OUT.test(file.name)) { out.left_out.push(file.name); continue; }
    try {
      let row = existing.find((m) => m.drive_file_id === file.id);
      if (row && row.drive_modified === file.modifiedTime) { out.unchanged.push(row.title); continue; }
      const man = await readManual(file, await drive.download(file.id));
      if (!row) {
        row = existing.find((m) => !m.drive_file_id && ((man.reference && m.reference === man.reference) ||
          m.title.trim().toLowerCase() === man.title.toLowerCase()));
      }
      const owner = await ownerId(man.owner_name);
      if (row) {
        const r = await q(`update public.manuals
                              set html = $2, docx = $3, file_name = $4, revision = coalesce($5, revision), reference = coalesce(reference, $6),
                                  owner_post = coalesce($7, owner_post), owner_id = coalesce(owner_id, $8),
                                  drive_file_id = $9, drive_modified = $10, drive_name = $11, updated_by_name = $12
                            where id = $1
                        returning title, content_hash`,
          [row.id, man.html, man.docx, man.file_name, man.revision, man.reference, man.owner_post, owner, file.id, file.modifiedTime, file.name, by]);
        // Same contents (only re-saved in Drive): nothing changes in the portal, signatures still count.
        (r.rows[0].content_hash !== row.content_hash ? out.updated : out.unchanged).push(r.rows[0].title);
      } else {
        const audience = /^GH-(SMS|HS|ENV)-/.test(man.reference || "") ? "all" : "management";
        await q(`insert into public.manuals (title, reference, revision, audience, html, docx, file_name, sort_order,
                                             owner_post, owner_id, drive_file_id, drive_modified, drive_name, updated_by_name)
                 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [man.title, man.reference, man.revision, audience, man.html, man.docx, man.file_name, orderFrom(file.name),
           man.owner_post, owner, file.id, file.modifiedTime, file.name, by]);
        out.added.push(man.title);
      }
    } catch (e) {
      out.problems.push(`${file.name}: ${e.message}`);
    }
  }
  return out;
}

async function work() {
  // An import left "running" for 10 minutes has stopped: mark it failed.
  await q(`update public.manual_imports set status = 'failed', finished_at = now(), error = 'Stopped before it finished – try again'
            where status = 'running' and started_at < now() - interval '10 minutes'`);
  const claimed = await q(`update public.manual_imports set status = 'running', started_at = now()
                            where id = (select id from public.manual_imports where status = 'waiting' order by id limit 1 for update skip locked)
                        returning *`);
  const job = claimed.rows[0];
  if (!job) return { idle: true };
  try {
    if (!drive.serviceAccount()) throw new Error("Google Drive isn’t connected – GOOGLE_SERVICE_ACCOUNT_JSON is not set in Vercel");
    const result = await runImport(job);
    await q("update public.manual_imports set status = 'done', finished_at = now(), result = $2 where id = $1", [job.id, JSON.stringify(result)]);
    return { id: job.id, result: result };
  } catch (e) {
    await q("update public.manual_imports set status = 'failed', finished_at = now(), error = $2 where id = $1", [job.id, String(e.message || e).slice(0, 500)]);
    return { id: job.id, error: e.message };
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  if (req.method !== "POST") return send(res, 405, { error: "Use POST" });
  try {
    const r = await work();
    // Only say what happened, never the documents themselves.
    return send(res, 200, r.error ? { id: r.id, error: r.error } : r.idle ? { idle: true } : { id: r.id, done: true });
  } catch (e) {
    console.error("manual-import:", e);
    return send(res, 500, { error: e.message });
  }
};
// For testing
module.exports.readManual = readManual;
module.exports.titleFrom = titleFrom;
module.exports.docTitle = docTitle;
module.exports.ownerFrom = ownerFrom;
module.exports.work = work;
