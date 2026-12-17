// middleware/auth.js — one place for every access check
"use strict";
const db = require("../config/db_admin");

const wantsJson = (req) =>
  req.method !== "GET" || req.originalUrl.includes("/api/") || req.originalUrl.endsWith("-data");

/**
 * Reads the signed-in user from the database on each request, so room changes
 * apply immediately and removed accounts lose access.
 */
async function loadUser(req, res, next) {
  const id = req.session?.userId;
  if (id) {
    const [[user]] = await db.query(
      "SELECT id, name, email, role, room_id, assignment_status FROM users WHERE id = ?",
      [id]
    );
    if (user) req.user = user;
    else delete req.session.userId;
  }
  next();
}

const requireRole = (...roles) =>
  function (req, res, next) {
    if (req.user && roles.includes(req.user.role)) return next();
    if (!wantsJson(req)) return res.redirect("/login");
    const error = req.user
      ? "You don't have permission to do that."
      : "Your session has expired. Please sign in again.";
    res.status(req.user ? 403 : 401).json({ success: false, error, message: error });
  };

module.exports = {
  loadUser,
  wantsJson,
  requireAdmin: requireRole("Administrator"),
  requireJudge: requireRole("Judge"),
  requireAuth: requireRole("Administrator", "Judge"),
};
