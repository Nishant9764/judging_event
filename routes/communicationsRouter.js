// routes/communicationsRouter.js — announcements, help requests and messages
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { requireAdmin, requireJudge, requireAuth } = require("../middleware/auth");
const { text } = require("../services/domain");

const router = express.Router();

// Old items stop being shown after this long; nothing is deleted.
const ANNOUNCEMENT_MINUTES = 10;
const MESSAGE_HOURS = 24;

// ── Announcements ────────────────────────────────────────────────────────────
router.get("/announcements", requireAuth, async (req, res) => {
  const [rows] = await db.query(
    `SELECT id, message, priority, created_by, created_at FROM announcements
     WHERE is_active = 1 AND created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)
     ORDER BY created_at DESC, id DESC LIMIT 5`,
    [ANNOUNCEMENT_MINUTES]
  );
  res.json(rows);
});

router.post("/announcements", requireAdmin, async (req, res) => {
  const message = text(req.body?.message).slice(0, 1000);
  if (!message) throw new HttpError(400, "Message is required.");
  await db.query("INSERT INTO announcements (message, priority, created_by) VALUES (?, ?, ?)", [
    message,
    req.body.priority === "urgent" ? "urgent" : "normal",
    req.user.name,
  ]);
  res.status(201).json({ success: true });
});

router.delete("/announcements", requireAdmin, async (req, res) => {
  await db.query("UPDATE announcements SET is_active = 0 WHERE is_active = 1");
  res.json({ success: true });
});

// ── Help requests (judge → admin) ────────────────────────────────────────────
router.post("/help-request", requireJudge, async (req, res) => {
  const message = text(req.body?.message).slice(0, 500) || "I need help!";
  const [[recent]] = await db.query(
    "SELECT COUNT(*) AS cnt FROM help_requests WHERE judge_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 30 SECOND)",
    [req.user.id]
  );
  if (recent.cnt) throw new HttpError(429, "Your request was just sent. Please wait 30 seconds before sending another.");
  const [[room]] = await db.query("SELECT room_number FROM rooms WHERE id = ?", [req.user.room_id]);
  await db.query("INSERT INTO help_requests (judge_id, judge_name, room_number, message) VALUES (?, ?, ?, ?)", [
    req.user.id,
    req.user.name,
    room?.room_number.slice(0, 50) || null, // older databases allow 50 characters here
    message,
  ]);
  res.status(201).json({ success: true });
});

router.put("/help-requests/:id", requireAdmin, async (req, res) => {
  const { status } = req.body || {};
  if (!["acknowledged", "resolved"].includes(status)) throw new HttpError(400, "Invalid status.");
  await db.query("UPDATE help_requests SET status = ? WHERE id = ?", [status, Number(req.params.id) || 0]);
  res.json({ success: true });
});

// ── Messages ─────────────────────────────────────────────────────────────────
// to_id NULL from an admin is a broadcast; a judge always writes to the admins.
const RECENT = `m.created_at > DATE_SUB(NOW(), INTERVAL ${MESSAGE_HOURS} HOUR)`;
const ONE_JUDGE = `${RECENT} AND ((m.from_role = 'Administrator' AND (m.to_id = ? OR m.to_id IS NULL))
  OR (m.from_role = 'Judge' AND m.from_id = ?))`;

/** WHERE clause for the messages this user may see; admins can narrow to one judge. */
function scope(user, judgeFilter) {
  const judgeId = user.role === "Judge" ? user.id : Number(judgeFilter) || null;
  return judgeId ? { sql: ONE_JUDGE, params: [judgeId, judgeId] } : { sql: RECENT, params: [] };
}
// Judges wait for admin messages, admins wait for judge messages.
const senderOf = (user) => (user.role === "Judge" ? "Administrator" : "Judge");

router.get("/messages", requireAuth, async (req, res) => {
  const { sql, params } = scope(req.user, req.query.judge);
  const [rows] = await db.query(
    `SELECT m.id, m.from_id, m.from_name, m.from_role, m.to_id, m.to_name, m.body, m.created_at
     FROM messages m WHERE ${sql} ORDER BY m.created_at DESC, m.id DESC LIMIT 200`,
    params
  );
  res.json(rows.reverse()); // the newest 200, oldest first
});

router.get("/messages/unread", requireAuth, async (req, res) => {
  const { sql, params } = scope(req.user);
  const [[row]] = await db.query(
    `SELECT COUNT(*) AS cnt FROM messages m
     WHERE ${sql} AND m.from_role = ?
       AND NOT EXISTS (SELECT 1 FROM message_reads x WHERE x.message_id = m.id AND x.user_id = ?)`,
    [...params, senderOf(req.user), req.user.id]
  );
  res.json({ unread: row.cnt });
});

router.put("/messages/read", requireAuth, async (req, res) => {
  const { sql, params } = scope(req.user, req.body?.judge);
  await db.query(
    `INSERT IGNORE INTO message_reads (message_id, user_id)
     SELECT m.id, ? FROM messages m WHERE ${sql} AND m.from_role = ?`,
    [req.user.id, ...params, senderOf(req.user)]
  );
  res.json({ success: true });
});

router.post("/messages", requireAuth, async (req, res) => {
  const body = text(req.body?.body).slice(0, 1000);
  if (!body) throw new HttpError(400, "Type a message first.");
  let toId = null;
  let toName = "Admin";
  if (req.user.role === "Administrator") {
    toName = null;
    if (req.body.to_id) {
      const [[judge]] = await db.query("SELECT id, name FROM users WHERE id = ? AND role = 'Judge'", [Number(req.body.to_id) || 0]);
      if (!judge) throw new HttpError(404, "That judge no longer exists.");
      toId = judge.id;
      toName = judge.name;
    }
  }
  await db.query(
    "INSERT INTO messages (from_id, from_name, from_role, to_id, to_name, body) VALUES (?, ?, ?, ?, ?, ?)",
    [req.user.id, req.user.name, req.user.role, toId, toName, body]
  );
  res.status(201).json({ success: true });
});

module.exports = router;
