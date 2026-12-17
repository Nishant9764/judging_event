// routes/authRouter.js — sign in and out
"use strict";
const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../config/db_admin");
const { text } = require("../services/domain");

const router = express.Router();
const HOME = { Administrator: "/admin/dashboard", Judge: "/judge/dashboard" };

// Slows password guessing: 8 wrong tries per account and address, then a 10 minute pause.
// Keyed by account because everyone at the venue may share one IP address.
const MAX_FAILS = 8;
const WINDOW = 10 * 60000;
const failures = new Map();
function recentFailures(key) {
  const entry = failures.get(key);
  if (entry && entry.until < Date.now()) failures.delete(key);
  return failures.get(key)?.count || 0;
}
function recordFailure(key) {
  if (failures.size > 5000) failures.clear();
  failures.set(key, { count: recentFailures(key) + 1, until: Date.now() + WINDOW });
}

const showLogin = (res, { status = 200, error = null, username = "", role = "Administrator" } = {}) =>
  res.status(status).render("home", { error, username, role });

router.get("/login", (req, res) => {
  if (req.user && HOME[req.user.role]) return res.redirect(HOME[req.user.role]);
  showLogin(res, { role: req.query.role === "Judge" ? "Judge" : "Administrator" });
});

router.post("/login", async (req, res, next) => {
  const username = text(req.body?.username);
  const password = String(req.body?.password || "");
  const role = text(req.body?.role);
  const fail = (status, error) =>
    showLogin(res, { status, error, username, role: HOME[role] ? role : undefined });

  if (!username || !password || !HOME[role]) return fail(400, "All fields are required.");

  const key = `${req.ip}|${username.toLowerCase()}`;
  if (recentFailures(key) >= MAX_FAILS) {
    return fail(429, "Too many attempts. Please wait 10 minutes and try again.");
  }

  // Two judges can share a name, so check each match rather than only the first.
  const [candidates] = await db.query(
    "SELECT id, password FROM users WHERE role = ? AND (name = ? OR email = ?) LIMIT 10",
    [role, username, username.toLowerCase()]
  );
  let user = null;
  for (const c of candidates) {
    if (await bcrypt.compare(password, c.password)) {
      user = c;
      break;
    }
  }
  if (!user) {
    recordFailure(key);
    return fail(401, "Invalid username, password or role.");
  }

  failures.delete(key);
  // New session id on login, so an id planted beforehand is worthless.
  req.session.regenerate((err) => {
    if (err) return next(err);
    req.session.userId = user.id;
    req.session.save((saveErr) => (saveErr ? next(saveErr) : res.redirect(HOME[role])));
  });
});

router.post("/logout", (req, res, next) => {
  req.session.destroy((err) => {
    if (err) return next(err);
    res.clearCookie("nrjd.sid");
    res.redirect("/login");
  });
});

module.exports = router;
