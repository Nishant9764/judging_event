// routes/roomsRouter.js — create, close, reopen and delete rooms (admin)
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { text, findOrCreateEvent, roomLabel, IN_ROOM } = require("../services/domain");

const router = express.Router();

async function getRoom(conn, id) {
  const [[room]] = await conn.query("SELECT * FROM rooms WHERE id = ?", [Number(id) || 0]);
  if (!room) throw new HttpError(404, "Room not found.");
  return room;
}

router.post("/rooms", async (req, res) => {
  const roomNumber = text(req.body?.roomNumber);
  const eventName = text(req.body?.eventName);
  const capacity = Number(req.body?.capacity || 3);
  if (!roomNumber || !eventName) throw new HttpError(400, "Enter a room and an event.");
  if (roomNumber.length > 100) throw new HttpError(400, "Room names can have up to 100 characters.");
  if (eventName.length > 50) throw new HttpError(400, "Event names can have up to 50 characters.");
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 20) {
    throw new HttpError(400, "Judges per room must be between 1 and 20.");
  }
  try {
    await db.withTransaction(async (conn) => {
      await conn.query("INSERT INTO rooms (room_number, event_name, capacity) VALUES (?, ?, ?)", [roomNumber, eventName, capacity]);
      await findOrCreateEvent(conn, eventName);
    });
  } catch (err) {
    if (err.code === "ER_DUP_ENTRY") throw new HttpError(409, `Room "${roomNumber}" already exists.`);
    throw err;
  }
  res.status(201).json({ success: true, message: `Room "${roomNumber}" created.` });
});

router.post("/rooms/:id/close", async (req, res) => {
  const room = await getRoom(db, req.params.id);
  await db.query("UPDATE rooms SET status = 'closed', admin_closed = 1 WHERE id = ?", [room.id]);
  res.json({ success: true, message: `${roomLabel(room.room_number)} is closed. Scores are locked.` });
});

router.post("/rooms/:id/reopen", async (req, res) => {
  const room = await db.withTransaction(async (conn) => {
    const r = await getRoom(conn, req.params.id);
    await conn.query("UPDATE rooms SET status = 'open', judge_done = 0, admin_closed = 0 WHERE id = ?", [r.id]);
    await conn.query("UPDATE users SET assignment_status = 'pending' WHERE room_id = ? AND role = 'Judge'", [r.id]);
    return r;
  });
  res.json({ success: true, message: `${roomLabel(room.room_number)} is open again.` });
});

// Only empty rooms can be deleted, so no assignment is ever lost by accident.
router.delete("/rooms/:id", async (req, res) => {
  const room = await getRoom(db, req.params.id);
  const [[used]] = await db.query(
    `SELECT (SELECT COUNT(*) FROM users WHERE room_id = ?) AS judges,
            (SELECT COUNT(*) FROM schoolevents se JOIN rooms r ON ${IN_ROOM} WHERE r.id = ?) AS students`,
    [room.id, room.id]
  );
  if (used.judges || used.students) {
    throw new HttpError(409, `${roomLabel(room.room_number)} still has ${used.judges} judge(s) and ${used.students} student(s). Move them first.`);
  }
  await db.query("DELETE FROM rooms WHERE id = ?", [room.id]);
  res.json({ success: true, message: `${roomLabel(room.room_number)} deleted.` });
});

module.exports = router;
