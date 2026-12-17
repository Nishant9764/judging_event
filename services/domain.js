// services/domain.js — small rules shared by several routes
"use strict";

/** SQL: this student (se) is judged in this room (r). */
const IN_ROOM = `LOWER(TRIM(se.room)) = LOWER(TRIM(r.room_number))
  AND LOWER(TRIM(se.EVENT)) = LOWER(TRIM(r.event_name))`;

const text = (v) => (v === undefined || v === null ? "" : String(v).trim());

/** The event's id, creating the event when it is new. */
async function findOrCreateEvent(conn, name) {
  const [[found]] = await conn.query(
    "SELECT event_id FROM events WHERE LOWER(TRIM(event_name)) = LOWER(?) ORDER BY event_id LIMIT 1",
    [name]
  );
  if (found) return found.event_id;
  const [created] = await conn.query("INSERT INTO events (event_name) VALUES (?)", [name]);
  return created.insertId;
}

/** A room is "ready to close" when it has judges and all of them have finished. */
async function refreshRoomDone(conn, roomId) {
  if (!roomId) return;
  await conn.query(
    `UPDATE rooms SET judge_done = (
       SELECT COUNT(*) > 0 AND COALESCE(SUM(u.assignment_status <> 'completed'), 0) = 0
       FROM users u WHERE u.room_id = ? AND u.role = 'Judge'
     ) WHERE id = ?`,
    [roomId, roomId]
  );
}

/** "101" reads better as "Room 101", while "Hall-A" stays as it is. */
const roomLabel = (name) => (/^\d/.test(name) ? `Room ${name}` : name);

const PREFIXES = {
  drawing: "DR", shloka: "SH", "fancy dress": "FD", quiz: "QU", painting: "PA",
  dance: "DN", singing: "SG", drama: "DM", elocution: "EL", rangoli: "RN",
  craft: "CR", storytelling: "ST", bhajan: "BJ", "classical dance": "CD", "folk dance": "FK",
};

/** Two-letter chest number prefix for an event, e.g. Painting → PA. */
function eventPrefix(event) {
  const key = text(event).toLowerCase();
  return PREFIXES[key] || key.replace(/[^a-z]/g, "").slice(0, 2).toUpperCase().padEnd(2, "X");
}

module.exports = { IN_ROOM, text, findOrCreateEvent, refreshRoomDone, roomLabel, eventPrefix };
