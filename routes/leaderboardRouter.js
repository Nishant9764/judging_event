// routes/leaderboardRouter.js — rankings and score breakdowns (admin)
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { text } = require("../services/domain");

const router = express.Router();

/**
 * GET /leaderboard?event=&group_id=&school=&by=total|average
 * Ranks are per event (per event and group when a group is chosen). Filtering by
 * school only hides rows: it never turns a school's best into an overall winner.
 */
router.get("/leaderboard", async (req, res) => {
  const event = text(req.query.event);
  const group = text(req.query.group_id);
  const school = text(req.query.school);
  const rankBy = req.query.by === "average" ? "average_score" : "total_score";

  const where = [];
  const params = [];
  if (event) {
    where.push("LOWER(TRIM(se.EVENT)) = LOWER(?)");
    params.push(event);
  }
  if (group) {
    where.push("se.GROUP_ID = ?");
    params.push(group);
  }
  if (school) params.push(school);

  const [rows] = await db.query(
    `SELECT * FROM (
       SELECT t.*, DENSE_RANK() OVER (PARTITION BY t.event_name ORDER BY t.${rankBy} DESC) AS position
       FROM (
         SELECT se.id, se.unique_id, se.NAME AS student_name, se.SCHOOL AS school_name,
                se.EVENT AS event_name, se.GROUP_ID AS group_id,
                SUM(ss.score) AS total_score,
                COUNT(DISTINCT ss.judge_id) AS judge_count,
                ROUND(SUM(ss.score) / GREATEST(COUNT(DISTINCT ss.judge_id), 1), 2) AS average_score
         FROM schoolevents se JOIN student_scores ss ON ss.student_id = se.unique_id
         ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         GROUP BY se.id, se.unique_id, se.NAME, se.SCHOOL, se.EVENT, se.GROUP_ID
       ) t
     ) ranked
     ${school ? "WHERE LOWER(TRIM(school_name)) = LOWER(?)" : ""}
     ORDER BY event_name, position, student_name`,
    params
  );
  res.json(rows.map(({ position, ...r }) => ({ ...r, rank: position })));
});

// GET /leaderboard/:id — who gave what, with comments
router.get("/leaderboard/:id", async (req, res) => {
  const [[student]] = await db.query(
    `SELECT id, unique_id, NAME AS name, SCHOOL AS school, EVENT AS event, comments AS old_comment
     FROM schoolevents WHERE id = ?`,
    [Number(req.params.id) || 0]
  );
  if (!student) throw new HttpError(404, "Student not found.");
  const [[scores], [comments]] = await Promise.all([
    db.query(
      `SELECT ss.judge_id, COALESCE(u.name, 'Unknown judge') AS judge, p.parameter_name AS criterion, p.max_score, ss.score
       FROM student_scores ss JOIN event_parameters p ON p.parameter_id = ss.parameter_id
       LEFT JOIN users u ON u.id = ss.judge_id
       WHERE ss.student_id = ? ORDER BY judge, ss.judge_id, p.parameter_id`,
      [student.unique_id]
    ),
    db.query("SELECT judge_id, comment FROM judge_comments WHERE student_ref = ?", [student.id]),
  ]);

  const judges = new Map();
  for (const s of scores) {
    if (!judges.has(s.judge_id)) {
      const comment = comments.find((c) => c.judge_id === s.judge_id)?.comment || "";
      judges.set(s.judge_id, { judge: s.judge, total: 0, comment, scores: [] });
    }
    const j = judges.get(s.judge_id);
    j.total += s.score;
    j.scores.push({ criterion: s.criterion, score: s.score, max: s.max_score });
  }
  res.json({ student, judges: [...judges.values()] });
});

module.exports = router;
