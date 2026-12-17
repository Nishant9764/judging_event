// routes/adminRouter.js — the admin page and its live overview data
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const { IN_ROOM, roomLabel } = require("../services/domain");

const router = express.Router();

router.get("/", (req, res) => res.redirect("/admin/dashboard"));
router.get("/dashboard", (req, res) => res.render("admin", { user: req.user }));

// GET /admin/dashboard-data — polled by the dashboard
router.get("/dashboard-data", async (req, res) => {
  const [[rooms], [judges], [progress], [[totals]], [help]] = await Promise.all([
    db.query("SELECT * FROM rooms ORDER BY event_name, room_number"),
    db.query(
      `SELECT u.id, u.name, u.email, u.assignment_status, u.room_id, r.room_number, r.event_name
       FROM users u LEFT JOIN rooms r ON r.id = u.room_id
       WHERE u.role = 'Judge' ORDER BY u.name`
    ),
    db.query(
      `SELECT r.id, COUNT(DISTINCT se.id) AS total, COUNT(DISTINCT ss.student_id) AS scored
       FROM rooms r
       JOIN schoolevents se ON ${IN_ROOM}
       LEFT JOIN student_scores ss ON ss.student_id = se.unique_id
       GROUP BY r.id`
    ),
    db.query(
      `SELECT COUNT(*) AS students, COUNT(DISTINCT SCHOOL) AS schools, COUNT(DISTINCT EVENT) AS events,
              COALESCE(SUM(is_selected), 0) AS present,
              (SELECT COUNT(DISTINCT student_id) FROM student_scores) AS scored,
              (SELECT COUNT(*) FROM schoolevents WHERE room IS NULL OR room = '') AS unroomed
       FROM schoolevents`
    ),
    db.query(
      `SELECT id, judge_name, room_number, message, status, created_at FROM help_requests
       WHERE status IN ('pending','acknowledged')
       ORDER BY status = 'pending' DESC, created_at DESC LIMIT 50`
    ),
  ]);

  const progressById = new Map(progress.map((p) => [p.id, p]));
  const roomsData = rooms.map((r) => ({
    id: r.id,
    room_number: r.room_number,
    event_name: r.event_name,
    capacity: r.capacity || 3,
    status: r.status || "open",
    judge_done: !!r.judge_done,
    totalStudents: progressById.get(r.id)?.total || 0,
    scoredStudents: progressById.get(r.id)?.scored || 0,
    judges: judges
      .filter((j) => j.room_id === r.id)
      .map(({ id, name, assignment_status }) => ({ id, name, assignment_status })),
  }));

  const alerts = [];
  const isOpen = (r) => r.status !== "closed";
  roomsData.filter((r) => isOpen(r) && r.judge_done).forEach((r) =>
    alerts.push({ type: "ready", message: `${roomLabel(r.room_number)} (${r.event_name}): all judges are done. Ready for final close.` })
  );
  if (totals.unroomed) {
    alerts.push({ type: "warn", message: `${totals.unroomed} student(s) have no room yet, so no judge can see them.` });
  }
  roomsData.filter((r) => isOpen(r) && !r.judges.length).forEach((r) =>
    alerts.push({ type: "warn", message: `${roomLabel(r.room_number)} (${r.event_name}) has no judge yet.` })
  );
  judges.filter((j) => j.assignment_status === "completed" && j.room_number).forEach((j) =>
    alerts.push({ type: "done", message: `${j.name} finished scoring in ${roomLabel(j.room_number)}.` })
  );

  res.json({
    totals: {
      ...totals,
      rooms: rooms.length,
      openRooms: roomsData.filter((r) => isOpen(r) && !r.judge_done).length,
      readyRooms: roomsData.filter((r) => isOpen(r) && r.judge_done).length,
      closedRooms: roomsData.filter((r) => !isOpen(r)).length,
      judges: judges.length,
      assignedJudges: judges.filter((j) => j.room_id !== null).length,
      completedJudges: judges.filter((j) => j.room_id !== null && j.assignment_status === "completed").length,
    },
    rooms: roomsData,
    judges,
    help,
    alerts: alerts.slice(0, 25),
  });
});

module.exports = router;
