/* Iceland Aero Agents – Staff Portal
   Server function for access requests:
   – emails management (the report_recipients list) when someone asks for access
   – emails the person when management approves them

   POST /api/access-notify  { "id": 5 }  – called by the portal after a request or approval
   GET  /api/access-notify                – called by Vercel every 10 minutes to send anything missed

   Each email goes out once, so calling this again does nothing harmful.
   Uses the same settings as report-notify.js (DATABASE_URL, SMTP_*, PORTAL_URL, CRON_SECRET). */

"use strict";

require("../lib/dates");   // DD/MM/YYYY dates in emails
const { Pool } = require("pg");
const nodemailer = require("nodemailer");

let pool = null;
function db() {
  if (!pool) {
    const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    pool = new Pool({ connectionString: url, max: 2, ssl: process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false } });
  }
  return pool;
}

let mailer = null;
function smtp() {
  if (!mailer) {
    if (process.env.SMTP_HOST === "json") {
      mailer = nodemailer.createTransport({ jsonTransport: true }); // local testing only
    } else {
      if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
        throw new Error("Email settings (SMTP_HOST, SMTP_USER, SMTP_PASS) are not set");
      }
      const port = parseInt(process.env.SMTP_PORT || "465", 10);
      mailer = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: port,
        secure: port === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
      });
    }
  }
  return mailer;
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? safeJson(req.body) : (req.body || {});
      const id = parseInt(body.id, 10);
      if (!id) return send(res, 400, { error: "Request id missing" });
      const results = [await requestEmail(id), await approvalEmail(id)];
      return send(res, 200, { id: id, results: results });
    }

    if (req.method === "GET") {
      const secret = process.env.CRON_SECRET;
      if (!secret || req.headers.authorization !== "Bearer " + secret) {
        return send(res, 401, { error: "Not allowed" });
      }
      const pending = await db().query(
        `select id from public.access_requests
          where (notified_at is null and status = 'pending'
                 and (notify_claimed_at is null or notify_claimed_at < now() - interval '5 minutes'))
             or (decision_notified_at is null and status = 'approved'
                 and (decision_claimed_at is null or decision_claimed_at < now() - interval '5 minutes'))
          order by id limit 20`
      );
      const results = [];
      for (const row of pending.rows) {
        results.push(await requestEmail(row.id));
        results.push(await approvalEmail(row.id));
      }
      return send(res, 200, { checked: pending.rows.length, results: results });
    }

    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    console.error("access-notify failed:", err);
    return send(res, 500, { error: "Email could not be sent" });
  }
};

// Tell management someone has asked for access.
async function requestEmail(id) {
  const claimed = await db().query(
    `update public.access_requests
        set notify_claimed_at = now()
      where id = $1 and status = 'pending' and notified_at is null
        and (notify_claimed_at is null or notify_claimed_at < now() - interval '5 minutes')
      returning *`,
    [id]
  );
  if (!claimed.rows.length) return { id: id, email: "request", status: "nothing to send" };
  const r = claimed.rows[0];

  try {
    const recipients = await db().query("select email from public.report_recipients order by email");
    const to = recipients.rows.map((x) => x.email);
    if (!to.length) throw new Error("No management recipients set up");

    const link = portal() + "/#/people";
    const rows = [
      ["Name", r.full_name],
      ["Email", r.email],
      ["Stations", (r.station_codes || []).join(", ") || "Not given"],
      ["Job", r.job],
      ["Message", r.message],
      ["Requested", formatTime(r.created_at)]
    ].filter((row) => row[1] && String(row[1]).trim());

    await smtp().sendMail({
      from: from(),
      to: to,
      replyTo: r.email,
      subject: `[IAA portal] Access request from ${r.full_name}`,
      text:
        `${r.full_name} has asked for access to the IAA Staff Portal.\n\n` +
        rows.map((row) => row[0] + ": " + row[1]).join("\n") +
        (portal() ? `\n\nApprove or decline on the People page: ${link}` : ""),
      html: wrap(
        "Access request",
        r.full_name,
        table(rows) +
          (portal() ? button(link, "Review on the People page") : "") +
          '<p style="font-size:12px;color:#4f6470">Only approve people you know work for Iceland Aero Agents.</p>'
      )
    });

    await db().query("update public.access_requests set notified_at = now(), notify_claimed_at = null, notify_error = null where id = $1", [id]);
    return { id: id, email: "request", status: "sent" };
  } catch (err) {
    await db().query("update public.access_requests set notify_claimed_at = null, notify_error = $2 where id = $1", [id, String(err.message || err).slice(0, 500)]);
    console.error("Access request " + id + " email failed:", err);
    return { id: id, email: "request", status: "failed" };
  }
}

// Tell the person they've been approved.
async function approvalEmail(id) {
  const claimed = await db().query(
    `update public.access_requests
        set decision_claimed_at = now()
      where id = $1 and status = 'approved' and decision_notified_at is null
        and (decision_claimed_at is null or decision_claimed_at < now() - interval '5 minutes')
      returning *`,
    [id]
  );
  if (!claimed.rows.length) return { id: id, email: "approval", status: "nothing to send" };
  const r = claimed.rows[0];

  try {
    const link = portal() || "the staff portal";
    await smtp().sendMail({
      from: from(),
      to: r.email,
      subject: "Your access to the IAA Staff Portal is approved",
      text:
        `Hello ${r.full_name},\n\n` +
        `Your request for access to the Iceland Aero Agents Staff Portal has been approved.\n\n` +
        `Open ${link} and sign in with ${r.email}. You'll be emailed a 6-digit code each time you sign in.\n\n` +
        "Iceland Aero Agents",
      html: wrap(
        "Access approved",
        "Welcome to the IAA Staff Portal",
        `<p style="font-size:15px">Hello ${esc(r.full_name)},</p>` +
          '<p style="font-size:15px">Your request for access to the Iceland Aero Agents Staff Portal has been approved.</p>' +
          `<p style="font-size:15px">Sign in with <b>${esc(r.email)}</b>. You'll be emailed a 6-digit code each time you sign in.</p>` +
          (portal() ? button(portal(), "Open the Staff Portal") : "")
      )
    });

    await db().query("update public.access_requests set decision_notified_at = now(), decision_claimed_at = null, notify_error = null where id = $1", [id]);
    return { id: id, email: "approval", status: "sent" };
  } catch (err) {
    await db().query("update public.access_requests set decision_claimed_at = null, notify_error = $2 where id = $1", [id, String(err.message || err).slice(0, 500)]);
    console.error("Access approval " + id + " email failed:", err);
    return { id: id, email: "approval", status: "failed" };
  }
}

function portal() {
  return (process.env.PORTAL_URL || "").replace(/\/+$/, "");
}

function from() {
  return process.env.SMTP_FROM || process.env.SMTP_USER || "IAA Staff Portal <no-reply@iaa.is>";
}

function wrap(kicker, title, inner) {
  return '<div style="font-family:Arial,Helvetica,sans-serif;color:#1a222f;max-width:620px">' +
    '<div style="background:#263449;color:#ffffff;padding:16px 20px;border-radius:8px 8px 0 0">' +
    '<div style="font-size:13px;color:#a9ddd5">IAA Staff Portal · ' + esc(kicker) + "</div>" +
    '<div style="font-size:20px;font-weight:bold;margin-top:4px">' + esc(title) + "</div></div>" +
    '<div style="border:1px solid #c9e0db;border-top:0;padding:16px 20px;border-radius:0 0 8px 8px">' + inner + "</div></div>";
}

function table(rows) {
  return '<table style="width:100%;border-collapse:collapse">' +
    rows.map((row) =>
      '<tr><td style="padding:6px 0;vertical-align:top;width:30%;color:#4f6470;font-size:14px">' + esc(row[0]) +
      '</td><td style="padding:6px 0;font-size:14px;white-space:pre-wrap">' + esc(row[1]) + "</td></tr>").join("") +
    "</table>";
}

function button(href, label) {
  return '<p style="margin:18px 0"><a href="' + esc(href) + '" style="background:#07766d;color:#ffffff;padding:10px 16px;border-radius:4px;text-decoration:none;font-weight:bold">' + esc(label) + "</a></p>";
}

function formatTime(value) {
  return new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Atlantic/Reykjavik" });
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function safeJson(s) {
  try { return JSON.parse(s); } catch (e) { return {}; }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
