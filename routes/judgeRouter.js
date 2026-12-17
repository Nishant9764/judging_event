// routes/judgeRouter.js — pages of the judge panel
"use strict";
const express = require("express");
const db = require("../config/db_admin");
const { requireJudge } = require("../middleware/auth");
const { roomLabel } = require("../services/domain");

const router = express.Router();
router.use(requireJudge);

router.get("/", (req, res) => res.redirect("/judge/dashboard"));
router.get("/dashboard", (req, res) => res.render("judge", { user: req.user }));

// What the judge sees after finishing. The state always comes from the database.
router.get("/room-closed", async (req, res) => {
  const [[room]] = await db.query("SELECT room_number, status, judge_done FROM rooms WHERE id = ?", [req.user.room_id]);
  if (!room || (room.status !== "closed" && req.user.assignment_status !== "completed")) {
    return res.redirect("/judge/dashboard");
  }
  const state = room.status === "closed" ? "closed" : room.judge_done ? "ready" : "waiting";
  res.render("thank-you", { room: roomLabel(room.room_number), state });
});

module.exports = router;
