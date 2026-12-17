// server.js — builds the Express app. Run directly it listens on PORT;
// on Vercel it is imported by api/index.js instead.
"use strict";
require("dotenv").config({ quiet: true });

const path = require("path");
const express = require("express");
const session = require("express-session");
const ejs = require("ejs");

const db = require("./config/db_admin");
const { ensureSchema } = require("./config/schema");
const MySQLSessionStore = require("./config/sessionStore");
const { seed } = require("./seed");
const { loadUser, requireAdmin, wantsJson } = require("./middleware/auth");

const isProd = process.env.NODE_ENV === "production" || !!process.env.VERCEL;
const PORT = process.env.PORT || 8080;

if (isProd && !process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET must be set in production.");
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1); // Render and Vercel end HTTPS at a proxy
app.engine("ejs", ejs.renderFile); // explicit, so serverless bundlers include ejs
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.locals.eventYear = process.env.EVENT_YEAR || "2026";

app.use((req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "same-origin",
  });
  next();
});
app.use(express.static(path.join(__dirname, "public")));

// ── No database needed ───────────────────────────────────────────────────────
app.get("/healthz", (req, res) => res.json({ ok: true }));
app.get("/", (req, res) => res.render("landingPage"));

// ── Database is prepared once per process; a failure is retried next request ──
let ready = null;
function ensureReady() {
  ready ??= ensureSchema()
    .then(seed)
    .catch((err) => {
      ready = null;
      throw err;
    });
  return ready;
}
app.use(async (req, res, next) => {
  try {
    await ensureReady();
  } catch (err) {
    console.error("❌ Database unavailable:", err.code || "", err.message);
    const message = "The database is not reachable right now. Please try again in a minute.";
    if (wantsJson(req)) return res.status(503).json({ success: false, error: message, message });
    return res.status(503).render("error", { status: 503, title: "Temporarily unavailable", message });
  }
  next();
});

app.use(express.urlencoded({ extended: false }));
app.use(express.json({ limit: "1mb" }));
app.use(
  session({
    name: "nrjd.sid",
    secret: process.env.SESSION_SECRET || "development-only-secret",
    store: new MySQLSessionStore(),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: "auto", // HTTPS-only cookies whenever the visitor is on HTTPS
      maxAge: 1000 * 60 * 60 * 8,
    },
  })
);
app.use(loadUser);
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store"); // pages and data below are personal
  next();
});

// ── Routes ───────────────────────────────────────────────────────────────────
app.use(require("./routes/authRouter"));
app.use("/judge", require("./routes/judgeRouter"));
app.use("/api", require("./routes/judgeApiRouter"));
app.use("/api", require("./routes/communicationsRouter"));
// Everything below is for administrators only.
app.use("/admin", requireAdmin, require("./routes/adminRouter"));
app.use("/api/admin", requireAdmin, [
  require("./routes/studentsRouter"),
  require("./routes/roomsRouter"),
  require("./routes/judgesRouter"),
  require("./routes/eventsRouter"),
  require("./routes/leaderboardRouter"),
]);

// ── 404 and errors ───────────────────────────────────────────────────────────
app.use((req, res) => {
  if (wantsJson(req)) return res.status(404).json({ success: false, error: "Not found." });
  res.status(404).render("error", {
    status: 404,
    title: "Page Not Found",
    message: "The page you're looking for doesn't exist or has moved.",
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || (err.name === "MulterError" ? 400 : 500);
  if (status >= 500) console.error(`${req.method} ${req.originalUrl}:`, err);
  const message =
    status < 500 ? err.message : "Something went wrong on our side. Please try again.";
  if (wantsJson(req)) return res.status(status).json({ success: false, error: message, message });
  res.status(status).render("error", { status, title: "Something went wrong", message });
});

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`🚀 Server running → http://localhost:${PORT}`);
    ensureReady()
      .then(() => console.log("✅ Database ready"))
      .catch((err) => console.error("❌ Database unavailable:", err.code || "", err.message));
  });
  // Hosts send SIGTERM on every deploy: finish running requests before exiting.
  process.on("SIGTERM", () => {
    server.close(() => db.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 8000).unref();
  });
}

module.exports = app;
