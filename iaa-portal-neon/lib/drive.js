/* Iceland Aero Agents – Staff Portal
   Google Drive helpers for server functions (a service account that is a
   member of a Shared drive – the same one the Notion backup uses).
   Settings in Vercel:
     GOOGLE_SERVICE_ACCOUNT_JSON  the service account key (the whole JSON file, or base64 of it)
     GOOGLE_DRIVE_FOLDER_ID       the backups folder: a Shared drive, or a folder in one */
"use strict";
const crypto = require("crypto");

const DRIVE = "https://www.googleapis.com/drive/v3", UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "application/vnd.google-apps.folder";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let gtok = null;
function serviceAccount() {
  let raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "";
  if (!raw) return null;
  if (!raw.trim().startsWith("{")) raw = Buffer.from(raw, "base64").toString("utf8");
  return JSON.parse(raw);
}
function rootFolder() { return process.env.GOOGLE_DRIVE_FOLDER_ID || null; }
function configured() {
  try { const sa = serviceAccount(); return !!(sa && sa.client_email && sa.private_key && rootFolder()); } catch (e) { return false; }
}

async function token() {
  if (process.env.DRIVE_FAKE_TOKEN) return process.env.DRIVE_FAKE_TOKEN;   // local testing only
  if (gtok && gtok.exp > Date.now() + 60000) return gtok.token;
  const sa = serviceAccount();
  if (!sa) throw new Error("Google Drive isn’t connected yet – GOOGLE_SERVICE_ACCOUNT_JSON is not set in Vercel");
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/drive", aud: sa.token_uri || "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const sig = crypto.createSign("RSA-SHA256").update(unsigned).sign(sa.private_key).toString("base64url");
  const r = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + unsigned + "." + sig
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Google sign-in failed: " + (j.error_description || j.error || r.status) + " – check GOOGLE_SERVICE_ACCOUNT_JSON");
  gtok = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return gtok.token;
}

// A Drive request, retried when Google is busy. allow404: return null instead of failing.
async function gfetch(url, opts, allow404) {
  const base = process.env.DRIVE_FAKE_BASE;                                   // local testing only
  if (base) url = url.replace(/^https:\/\/www\.googleapis\.com/, base);
  for (let attempt = 0; attempt < 5; attempt++) {
    const o = Object.assign({}, opts || {});
    o.headers = Object.assign({ Authorization: "Bearer " + await token() }, o.headers || {});
    const r = await fetch(url, o);
    if (r.status === 429 || r.status >= 500) { await sleep((1 + attempt * 2) * 1000); continue; }
    if (r.status === 404 && allow404) return null;
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      const m = (j.error && j.error.message) || r.statusText;
      const hint = /storage quota/i.test(m) ? " – the folder must be in a Shared drive, with the service account as a member" :
        r.status === 404 ? " – check GOOGLE_DRIVE_FOLDER_ID and that the service account is a member of the Shared drive" : "";
      throw new Error(`Google Drive ${r.status}: ${m}${hint}`);
    }
    return r;
  }
  throw new Error("Google Drive is busy – will try again on the next run");
}

const safeName = (s) => String(s || "Untitled").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Untitled";
const quote = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");

// Is this file or folder still there (not deleted, not in the bin)?
async function alive(id) {
  if (!id) return false;
  const r = await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,trashed`, null, true);
  if (!r) return false;
  const j = await r.json();
  return !j.trashed;
}
async function findFolder(name, parent) {
  const qs = encodeURIComponent(`'${parent}' in parents and name = '${quote(safeName(name))}' and mimeType = '${FOLDER}' and trashed = false`);
  const r = await gfetch(`${DRIVE}/files?q=${qs}&fields=files(id,name)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`);
  const files = (await r.json()).files || [];
  return files.length ? files[0].id : null;
}
async function makeFolder(name, parent) {
  const r = await gfetch(`${DRIVE}/files?supportsAllDrives=true&fields=id`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: safeName(name), mimeType: FOLDER, parents: [parent] })
  });
  return (await r.json()).id;
}
async function folder(name, parent) { return (await findFolder(name, parent)) || makeFolder(name, parent); }

function multipart(meta, mime, buf) {
  const boundary = "iaa" + crypto.randomBytes(8).toString("hex");
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
    buf, Buffer.from(`\r\n--${boundary}--`)]);
  return { body: body, type: `multipart/related; boundary=${boundary}` };
}
// A new file. Returns { id, url }.
async function upload(name, parent, mime, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const m = multipart({ name: safeName(name), parents: [parent] }, mime, buf);
  const r = await gfetch(`${UPLOAD}/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`, { method: "POST", headers: { "Content-Type": m.type }, body: m.body });
  const j = await r.json();
  return { id: j.id, url: j.webViewLink || `https://drive.google.com/file/d/${j.id}/view` };
}
// New contents for an existing file (Drive keeps the earlier version), and its name if given.
async function replace(id, name, mime, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const m = multipart(name ? { name: safeName(name) } : {}, mime, buf);
  const r = await gfetch(`${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink`, { method: "PATCH", headers: { "Content-Type": m.type }, body: m.body });
  const j = await r.json();
  return { id: j.id, url: j.webViewLink || `https://drive.google.com/file/d/${j.id}/view` };
}
async function rename(id, name) {
  await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: safeName(name) }) });
}
const folderUrl = (id) => `https://drive.google.com/drive/folders/${id}`;

// The files directly in a folder (not in the bin): id, name, mimeType, modifiedTime.
async function list(folderId) {
  const out = [];
  let pageToken = "";
  do {
    const qs = encodeURIComponent(`'${quote(folderId)}' in parents and trashed = false`);
    const r = await gfetch(`${DRIVE}/files?q=${qs}&fields=nextPageToken,files(id,name,mimeType,modifiedTime,size)&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true` + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
    const j = await r.json();
    (j.files || []).forEach((f) => out.push(f));
    pageToken = j.nextPageToken || "";
  } while (pageToken);
  return out;
}
// A file's contents, as a Buffer.
async function download(id) {
  const r = await gfetch(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`);
  return Buffer.from(await r.arrayBuffer());
}

module.exports = { configured, serviceAccount, rootFolder, alive, findFolder, makeFolder, folder, upload, replace, rename, safeName, folderUrl, list, download };
