// routes/judgeApiRouter.js — everything a judge's screen needs.
// A judge can only ever read or score students in the room they are assigned to.
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { requireJudge } = require("../middleware/auth");
const { IN_ROOM, text, refreshRoomDone } = require("../services/domain");

const router = express.Router();

async function getCriteria(conn, eventName) {
  const [rows] = await conn.query(
    `SELECT parameter_id AS id, event_id, parameter_name AS name, max_score AS max FROM event_parameters
     WHERE event_id = (SELECT MIN(event_id) FROM events WHERE LOWER(TRIM(event_name)) = LOWER(TRIM(?)))
     ORDER BY parameter_id`,
    [eventName]
  );
  return rows;
}

// GET /api/judge/room — room, criteria, students and this judge's own scores
router.get("/judge/room", requireJudge, async (req, res) => {
  const judge = req.user;
  const [history] = await db.query(
    `SELECT se.EVENT AS event, se.room, COUNT(DISTINCT se.id) AS scored
     FROM student_scores ss JOIN schoolevents se ON se.unique_id = ss.student_id
     LEFT JOIN rooms r ON ${IN_ROOM}
     WHERE ss.judge_id = ? AND (r.id IS NULL OR r.id <> ?)
     GROUP BY se.EVENT, se.room ORDER BY MAX(ss.score_id) DESC LIMIT 10`,
    [judge.id, judge.room_id || 0]
  );

  const [[room]] = await db.query(
    "SELECT id, room_number, event_name, status, judge_done FROM rooms WHERE id = ?",
    [judge.room_id]
  );
  if (!room) return res.json({ room: null, criteria: [], students: [], history });

  const [criteria, [students], [scores]] = await Promise.all([
    getCriteria(db, room.event_name),
    db.query(
      `SELECT se.id, se.unique_id, se.NAME AS name, se.SCHOOL AS school, se.GROUP_ID AS group_id,
              se.CLASS AS class, se.SEC AS sec, se.is_selected AS present, jc.comment
       FROM schoolevents se JOIN rooms r ON ${IN_ROOM}
       LEFT JOIN judge_comments jc ON jc.student_ref = se.id AND jc.judge_id = ?
       WHERE r.id = ? ORDER BY se.is_selected DESC, se.unique_id, se.NAME`,
      [judge.id, room.id]
    ),
    db.query(
      `SELECT se.id, ss.parameter_id, ss.score, ss.created_at
       FROM student_scores ss JOIN schoolevents se ON se.unique_id = ss.student_id
       JOIN rooms r ON ${IN_ROOM}
       WHERE ss.judge_id = ? AND r.id = ?`,
      [judge.id, room.id]
    ),
  ]);

  const byStudent = new Map(
    students.map((s) => [s.id, { ...s, present: !!s.present, comment: s.comment || "", scores: {}, scored: false, scored_at: null }])
  );
  for (const s of scores) {
    const student = byStudent.get(s.id);
    if (!student) continue; // moved to another room between the two queries
    student.scores[s.parameter_id] = s.score;
    student.scored = true;
    student.scored_at = s.created_at;
  }
  res.json({
    room: { ...room, judge_done: !!room.judge_done, my_status: judge.assignment_status },
    criteria: criteria.map(({ id, name, max }) => ({ id, name, max })),
    students: [...byStudent.values()],
    history,
  });
});

// GET /api/judge/status — small poll used by the waiting page
router.get("/judge/status", requireJudge, async (req, res) => {
  const [[room]] = await db.query("SELECT status, judge_done FROM rooms WHERE id = ?", [req.user.room_id]);
  let state = "none";
  if (room?.status === "closed") state = "closed";
  else if (room && req.user.assignment_status !== "completed") state = "scoring";
  else if (room) state = room.judge_done ? "ready" : "waiting";
  res.json({ state });
});

// POST /api/judge/scores {studentId, scores: {criterionId: points}, comment}
router.post("/judge/scores", requireJudge, async (req, res) => {
  const judge = req.user;
  const studentId = Number(req.body?.studentId) || 0;
  const given = req.body?.scores;
  const comment = text(req.body?.comment).slice(0, 2000);
  if (!studentId || !given || typeof given !== "object") throw new HttpError(400, "Missing student or scores.");

  await db.withTransaction(async (conn) => {
    // Locking the room means it can't be closed halfway through this save,
    // and a double tap on Submit is handled one after the other.
    const [[room]] = await conn.query("SELECT * FROM rooms WHERE id = ? FOR UPDATE", [judge.room_id]);
    if (!room) throw new HttpError(409, "You are not assigned to a room.");
    if (room.status === "closed") throw new HttpError(403, "This room has been closed. Scoring is no longer allowed.");

    const [[student]] = await conn.query(
      `SELECT id, unique_id FROM schoolevents
       WHERE id = ? AND LOWER(TRIM(room)) = LOWER(TRIM(?)) AND LOWER(TRIM(EVENT)) = LOWER(TRIM(?)) FOR UPDATE`,
      [studentId, room.room_number, room.event_name]
    );
    if (!student) throw new HttpError(404, "This student is not in your room.");
    if (!student.unique_id) {
      student.unique_id = `REG-${student.id}`;
      await conn.query("UPDATE schoolevents SET unique_id = ? WHERE id = ?", [student.unique_id, student.id]);
    }

    const criteria = await getCriteria(conn, room.event_name);
    if (!criteria.length) throw new HttpError(422, "This event has no scoring criteria yet. Please ask the admin to add them.");
    const now = new Date();
    const rows = criteria.map((c) => {
      const score = given[c.id];
      if (!Number.isInteger(score) || score < 0 || score > c.max) {
        throw new HttpError(400, `Give "${c.name}" a whole number from 0 to ${c.max}.`);
      }
      return [student.unique_id, c.event_id, c.id, score, judge.id, now];
    });

    await conn.query("DELETE FROM student_scores WHERE student_id = ? AND judge_id = ?", [student.unique_id, judge.id]);
    await conn.query(
      "INSERT INTO student_scores (student_id, event_id, parameter_id, score, judge_id, created_at) VALUES ?",
      [rows]
    );
    if (comment) {
      await conn.query(
        "INSERT INTO judge_comments (student_ref, judge_id, comment) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE comment = VALUES(comment)",
        [student.id, judge.id, comment]
      );
    } else {
      await conn.query("DELETE FROM judge_comments WHERE student_ref = ? AND judge_id = ?", [student.id, judge.id]);
    }
  });
  res.json({ success: true, message: "Scores saved." });
});

// POST /api/judge/finish — "I'm done". The admin still does the final close.
router.post("/judge/finish", requireJudge, async (req, res) => {
  if (!req.user.room_id) throw new HttpError(409, "You are not assigned to a room.");
  await db.withTransaction(async (conn) => {
    await conn.query("SELECT id FROM rooms WHERE id = ? FOR UPDATE", [req.user.room_id]);
    await conn.query("UPDATE users SET assignment_status = 'completed' WHERE id = ?", [req.user.id]);
    await refreshRoomDone(conn, req.user.room_id);
  });
  res.json({ success: true, redirect: "/judge/room-closed" });
});

// POST /api/judge/resume — finished too early? Continue while the room is still open.
router.post("/judge/resume", requireJudge, async (req, res) => {
  await db.withTransaction(async (conn) => {
    const [[room]] = await conn.query("SELECT status FROM rooms WHERE id = ? FOR UPDATE", [req.user.room_id]);
    if (!room || room.status === "closed") throw new HttpError(409, "This room has already been closed.");
    await conn.query("UPDATE users SET assignment_status = 'pending' WHERE id = ?", [req.user.id]);
    await refreshRoomDone(conn, req.user.room_id);
  });
  res.json({ success: true, redirect: "/judge/dashboard" });
});

module.exports = router;
