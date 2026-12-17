// routes/judgesRouter.js — create judges, assign them to rooms, reset passwords (admin)
"use strict";
const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { text, refreshRoomDone, roomLabel } = require("../services/domain");
const { generatePassword, sendJudgeCredentials } = require("../services/emailService");

const router = express.Router();

// POST /judges/assign — creates the judge on first use, moves them afterwards
router.post("/judges/assign", async (req, res) => {
  const name = text(req.body?.judgeName);
  const email = text(req.body?.judgeEmail).toLowerCase();
  const roomNumber = text(req.body?.roomNumber);
  if (!name || !email || !roomNumber) throw new HttpError(400, "All fields are required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  if (name.length > 100) throw new HttpError(400, "Names can have up to 100 characters.");

  const password = generatePassword();
  const hash = await bcrypt.hash(password, 10);

  const { room, isNew } = await db.withTransaction(async (conn) => {
    // Locking the room stops two admins from overfilling it at the same moment.
    const [[found]] = await conn.query("SELECT * FROM rooms WHERE room_number = ? FOR UPDATE", [roomNumber]);
    if (!found) throw new HttpError(404, `Room "${roomNumber}" not found. Create it first.`);
    if (found.status === "closed") throw new HttpError(409, `Room "${found.room_number}" is closed. Reopen it first.`);

    const [[existing]] = await conn.query("SELECT id, room_id FROM users WHERE email = ? AND role = 'Judge'", [email]);
    if (existing && existing.room_id === found.id) {
      throw new HttpError(409, `${name} is already in ${roomLabel(found.room_number)}.`);
    }
    const [[{ cnt }]] = await conn.query("SELECT COUNT(*) AS cnt FROM users WHERE room_id = ? AND role = 'Judge'", [found.id]);
    if (cnt >= (found.capacity || 3)) {
      throw new HttpError(409, `Room "${found.room_number}" is full (${cnt}/${found.capacity || 3} judges).`);
    }

    if (existing) {
      await conn.query(
        "UPDATE users SET name = ?, room_id = ?, assignment_status = 'pending', assigned_at = NOW() WHERE id = ?",
        [name, found.id, existing.id]
      );
      await refreshRoomDone(conn, existing.room_id);
    } else {
      await conn.query(
        `INSERT INTO users (name, email, password, role, room_id, assignment_status, assigned_at)
         VALUES (?, ?, ?, 'Judge', ?, 'pending', NOW())`,
        [name, email, hash, found.id]
      );
    }
    await refreshRoomDone(conn, found.id);
    return { room: found, isNew: !existing };
  });

  // Serverless hosts freeze after the response, so the email is sent before replying.
  const mail = isNew
    ? await sendJudgeCredentials({ email, username: name, password, roomNumber: room.room_number, eventName: room.event_name })
    : null;

  res.json({
    success: true,
    message: `${name} ${isNew ? "added and assigned" : "moved"} to ${roomLabel(room.room_number)}.`,
    credentials: isNew ? { username: name, password, emailed: mail.sent } : null,
  });
});

async function getJudge(id) {
  const [[judge]] = await db.query(
    `SELECT u.id, u.name, u.email, u.room_id, r.room_number, r.event_name
     FROM users u LEFT JOIN rooms r ON r.id = u.room_id WHERE u.id = ? AND u.role = 'Judge'`,
    [Number(id) || 0]
  );
  if (!judge) throw new HttpError(404, "Judge not found.");
  return judge;
}

router.post("/judges/:id/reset-password", async (req, res) => {
  const judge = await getJudge(req.params.id);
  const password = generatePassword();
  await db.query("UPDATE users SET password = ? WHERE id = ?", [await bcrypt.hash(password, 10), judge.id]);
  const mail = judge.email
    ? await sendJudgeCredentials({
        email: judge.email,
        username: judge.name,
        password,
        roomNumber: judge.room_number,
        eventName: judge.event_name,
      })
    : { sent: false };
  res.json({
    success: true,
    message: `New password created for ${judge.name}.`,
    credentials: { username: judge.name, password, emailed: mail.sent },
  });
});

router.post("/judges/:id/unassign", async (req, res) => {
  const judge = await getJudge(req.params.id);
  await db.withTransaction(async (conn) => {
    await conn.query("UPDATE users SET room_id = NULL, assignment_status = 'pending' WHERE id = ?", [judge.id]);
    await refreshRoomDone(conn, judge.room_id);
  });
  res.json({ success: true, message: `${judge.name} is no longer in a room. Their scores are kept.` });
});

module.exports = router;
