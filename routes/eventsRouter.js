// routes/eventsRouter.js — events and their scoring criteria (admin)
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { text, findOrCreateEvent } = require("../services/domain");

const router = express.Router();

// GET /events — every event with its criteria. Events that so far only appear in
// the student list or a room are included, so nothing can be overlooked.
router.get("/events", async (req, res) => {
  const [[events], [params], [names], [started]] = await Promise.all([
    db.query("SELECT event_id, event_name FROM events WHERE event_name IS NOT NULL ORDER BY event_id"),
    db.query("SELECT parameter_id, event_id, parameter_name, max_score FROM event_parameters ORDER BY parameter_id"),
    db.query(
      `SELECT EVENT AS name, COUNT(*) AS students FROM schoolevents
       WHERE EVENT IS NOT NULL AND TRIM(EVENT) <> '' GROUP BY EVENT
       UNION ALL SELECT DISTINCT event_name, 0 FROM rooms`
    ),
    db.query("SELECT DISTINCT event_id FROM student_scores"),
  ]);

  const scoring = new Set(started.map((s) => s.event_id));
  const byKey = new Map();
  const entry = (name) => {
    const key = name.trim().toLowerCase();
    if (!byKey.has(key)) {
      byKey.set(key, { event_id: null, name: name.trim(), students: 0, scoring: false, criteria: [] });
    }
    return byKey.get(key);
  };
  events.forEach((e) => {
    const item = entry(e.event_name);
    if (item.event_id !== null) return; // duplicate name: judges use the first one as well
    item.event_id = e.event_id;
    item.scoring = scoring.has(e.event_id);
    item.criteria = params
      .filter((p) => p.event_id === e.event_id)
      .map((p) => ({ id: p.parameter_id, name: p.parameter_name, max: p.max_score }));
  });
  names.forEach((n) => (entry(n.name).students += n.students));
  res.json([...byKey.values()].sort((a, b) => a.name.localeCompare(b.name)));
});

function readCriterion(body) {
  const name = text(body?.name);
  const max = Number(body?.max);
  if (!name || name.length > 100) throw new HttpError(400, "Enter a criterion name (up to 100 characters).");
  if (!Number.isInteger(max) || max < 1 || max > 1000) {
    throw new HttpError(400, "Maximum score must be a whole number from 1 to 1000.");
  }
  return { name, max };
}

router.post("/events", async (req, res) => {
  const name = text(req.body?.name);
  if (!name || name.length > 50) throw new HttpError(400, "Enter an event name (up to 50 characters).");
  await findOrCreateEvent(db, name);
  res.status(201).json({ success: true, message: `Event "${name}" saved.` });
});

// New criteria would make finished score sheets incomplete, so they are fixed once scoring starts.
async function assertNotScored(conn, eventId) {
  const [[{ cnt }]] = await conn.query("SELECT COUNT(*) AS cnt FROM student_scores WHERE event_id = ?", [eventId]);
  if (cnt) throw new HttpError(409, "Scoring has already started for this event, so criteria can't be added or removed.");
}

router.post("/criteria", async (req, res) => {
  const event = text(req.body?.event);
  const { name, max } = readCriterion(req.body);
  if (!event || event.length > 100) throw new HttpError(400, "Choose an event.");
  await db.withTransaction(async (conn) => {
    const eventId = await findOrCreateEvent(conn, event);
    await assertNotScored(conn, eventId);
    const [[dup]] = await conn.query(
      "SELECT parameter_id FROM event_parameters WHERE event_id = ? AND LOWER(TRIM(parameter_name)) = LOWER(?)",
      [eventId, name]
    );
    if (dup) throw new HttpError(409, `"${name}" already exists for this event.`);
    await conn.query("INSERT INTO event_parameters (event_id, parameter_name, max_score) VALUES (?, ?, ?)", [eventId, name, max]);
  });
  res.status(201).json({ success: true, message: `"${name}" added to ${event}.` });
});

// POST /criteria/copy {from, to} — reuse another event's criteria
router.post("/criteria/copy", async (req, res) => {
  const from = text(req.body?.from);
  const to = text(req.body?.to);
  if (!from || !to || to.length > 100 || from.toLowerCase() === to.toLowerCase()) {
    throw new HttpError(400, "Choose two different events.");
  }
  const count = await db.withTransaction(async (conn) => {
    const source = await findOrCreateEvent(conn, from);
    const target = await findOrCreateEvent(conn, to);
    await assertNotScored(conn, target);
    const [criteria] = await conn.query(
      "SELECT event_id, parameter_name, max_score FROM event_parameters WHERE event_id IN (?) ORDER BY parameter_id",
      [[source, target]]
    );
    const have = new Set(criteria.filter((c) => c.event_id === target).map((c) => text(c.parameter_name).toLowerCase()));
    const rows = criteria
      .filter((c) => c.event_id === source && !have.has(text(c.parameter_name).toLowerCase()))
      .map((c) => [target, c.parameter_name, c.max_score]);
    if (rows.length) {
      await conn.query("INSERT INTO event_parameters (event_id, parameter_name, max_score) VALUES ?", [rows]);
    }
    return rows.length;
  });
  res.json({ success: true, message: `${count} criteria copied from ${from} to ${to}.` });
});

router.put("/criteria/:id", async (req, res) => {
  const id = Number(req.params.id) || 0;
  const { name, max } = readCriterion(req.body);
  const [[found]] = await db.query("SELECT parameter_id FROM event_parameters WHERE parameter_id = ?", [id]);
  if (!found) throw new HttpError(404, "Criterion not found.");
  const [[top]] = await db.query("SELECT MAX(score) AS highest FROM student_scores WHERE parameter_id = ?", [id]);
  if (top.highest !== null && top.highest > max) {
    throw new HttpError(409, `A judge has already given ${top.highest} points here, so the maximum can't be lower.`);
  }
  await db.query("UPDATE event_parameters SET parameter_name = ?, max_score = ? WHERE parameter_id = ?", [name, max, id]);
  res.json({ success: true, message: `"${name}" updated.` });
});

router.delete("/criteria/:id", async (req, res) => {
  const id = Number(req.params.id) || 0;
  const [[found]] = await db.query("SELECT event_id FROM event_parameters WHERE parameter_id = ?", [id]);
  if (!found) throw new HttpError(404, "Criterion not found.");
  await assertNotScored(db, found.event_id);
  await db.query("DELETE FROM event_parameters WHERE parameter_id = ?", [id]);
  res.json({ success: true, message: "Criterion removed." });
});

module.exports = router;
