// routes/studentsRouter.js — student list, rooms, attendance and CSV import (admin)
"use strict";
const express = require("express");
const multer = require("multer");
const csv = require("csv-parser");
const { Readable } = require("stream");
const { randomUUID } = require("crypto");
const db = require("../config/db_admin");
const HttpError = require("../middleware/httpError");
const { text, findOrCreateEvent, eventPrefix } = require("../services/domain");

const router = express.Router();

router.get("/students", async (req, res) => {
  const [rows] = await db.query(
    `SELECT id, SCHOOL AS school, GROUP_ID AS group_id, EVENT AS event, CLASS AS class, SEC AS sec,
            NAME AS name, room, unique_id, is_selected AS present
     FROM schoolevents ORDER BY EVENT, NAME, id`
  );
  res.json(rows);
});

function readIds(body) {
  const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map(Number))] : [];
  if (!ids.length || ids.length > 5000 || !ids.every((n) => Number.isInteger(n) && n > 0)) {
    throw new HttpError(400, "Select at least one student.");
  }
  return ids;
}

// PUT /students/room {ids, room} — an empty room clears the assignment
router.put("/students/room", async (req, res) => {
  const ids = readIds(req.body);
  const room = text(req.body.room);
  let assigned = null;

  if (room) {
    const [[match]] = await db.query("SELECT room_number, event_name, status FROM rooms WHERE room_number = ?", [room]);
    if (!match) throw new HttpError(404, `Room "${room}" does not exist.`);
    if (match.status === "closed") throw new HttpError(409, `Room "${room}" is closed.`);
    const [[wrong]] = await db.query(
      `SELECT COUNT(*) AS cnt FROM schoolevents
       WHERE id IN (?) AND (EVENT IS NULL OR LOWER(TRIM(EVENT)) <> LOWER(TRIM(?)))`,
      [ids, match.event_name]
    );
    if (wrong.cnt) {
      throw new HttpError(422, `Room "${room}" is for "${match.event_name}", but ${wrong.cnt} selected student(s) are in another event.`);
    }
    assigned = match.room_number;
  }
  await db.query("UPDATE schoolevents SET room = ? WHERE id IN (?)", [assigned, ids]);
  res.json({ success: true, message: `${ids.length} student(s) ${assigned ? `moved to ${assigned}` : "removed from their room"}.` });
});

/**
 * PUT /students/attendance {ids, present}
 * Marking someone present gives them a short chest number (PA01, PA02 …) once.
 * It never changes afterwards, because saved scores point at it.
 */
router.put("/students/attendance", async (req, res) => {
  const ids = readIds(req.body);
  const present = req.body.present ? 1 : 0;

  for (let attempt = 1; ; attempt++) {
    try {
      const students = await db.withTransaction(async (conn) => {
        await conn.query("UPDATE schoolevents SET is_selected = ? WHERE id IN (?)", [present, ids]);
        if (present) {
          const [pending] = await conn.query(
            `SELECT se.id, se.EVENT AS event FROM schoolevents se
             WHERE se.id IN (?) AND (se.unique_id IS NULL OR se.unique_id NOT REGEXP '^[A-Z]{2}[0-9]+$')
               AND NOT EXISTS (SELECT 1 FROM student_scores ss WHERE ss.student_id = se.unique_id)
             ORDER BY se.id`,
            [ids]
          );
          const next = {};
          for (const s of pending) {
            const prefix = eventPrefix(s.event);
            if (!next[prefix]) {
              const [[row]] = await conn.query(
                "SELECT MAX(CAST(SUBSTRING(unique_id, 3) AS UNSIGNED)) AS n FROM schoolevents WHERE unique_id REGEXP ?",
                [`^${prefix}[0-9]+$`]
              );
              next[prefix] = (row.n || 0) + 1;
            }
            const uid = prefix + String(next[prefix]++).padStart(2, "0");
            await conn.query("UPDATE schoolevents SET unique_id = ? WHERE id = ?", [uid, s.id]);
          }
        }
        const [rows] = await conn.query(
          "SELECT id, unique_id, is_selected AS present FROM schoolevents WHERE id IN (?)",
          [ids]
        );
        return rows;
      });
      return res.json({ success: true, students });
    } catch (err) {
      // Two admins marking attendance at once can pick the same number: take the next one.
      if (!["ER_DUP_ENTRY", "ER_LOCK_DEADLOCK"].includes(err.code) || attempt >= 5) throw err;
    }
  }
});

// ── CSV import ───────────────────────────────────────────────────────────────
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 }, // Vercel caps request bodies at 4.5 MB
  fileFilter: (req, file, cb) =>
    file.originalname.toLowerCase().endsWith(".csv")
      ? cb(null, true)
      : cb(new HttpError(400, "Only .csv files are allowed.")),
});
const LIMITS = { SCHOOL: 50, GROUP_ID: 10, EVENT: 50, CLASS: 20, SEC: 5, NAME: 50 };
const COLS = Object.keys(LIMITS);
const keyOf = (values) => JSON.stringify(values.map((v) => text(v).toLowerCase()));

function parseCsv(buffer) {
  return new Promise((resolve, reject) => {
    const rows = [];
    Readable.from([buffer])
      .pipe(csv({ mapHeaders: ({ header }) => header.replace(/^\uFEFF/, "").trim().toUpperCase() }))
      .on("headers", (headers) => {
        const missing = COLS.filter((c) => !headers.includes(c));
        if (missing.length) reject(new HttpError(400, `Missing required columns: ${missing.join(", ")}`));
      })
      .on("data", (row) => rows.push(row))
      .on("end", () => resolve(rows))
      .on("error", (err) => reject(new HttpError(400, `Could not read the CSV: ${err.message}`)));
  });
}

router.post("/students/import", upload.single("csvFile"), async (req, res) => {
  if (!req.file) throw new HttpError(400, "No file uploaded.");
  const rows = await parseCsv(req.file.buffer);
  if (!rows.length) throw new HttpError(400, "The file has no student rows.");

  const [existing] = await db.query(`SELECT ${COLS.join(", ")} FROM schoolevents`);
  const seen = new Set(existing.map((r) => keyOf(COLS.map((c) => r[c]))));
  const errors = [];
  const inserts = [];
  let duplicates = 0;

  rows.forEach((row, i) => {
    const values = COLS.map((c) => text(row[c]));
    if (values.every((v) => !v)) return; // blank line
    const label = `Row ${i + 1}`;
    if (!text(row.NAME) || !text(row.EVENT)) return errors.push(`${label}: NAME or EVENT is missing.`);
    const tooLong = COLS.find((c, n) => values[n].length > LIMITS[c]);
    if (tooLong) return errors.push(`${label}: ${tooLong} is longer than ${LIMITS[tooLong]} characters.`);
    const key = keyOf(values);
    if (seen.has(key)) return duplicates++;
    seen.add(key);
    // Temporary id until the student is marked present and gets a chest number.
    inserts.push([...values.map((v) => v || null), `REG-${randomUUID().slice(0, 13).toUpperCase()}`]);
  });

  await db.withTransaction(async (conn) => {
    for (let i = 0; i < inserts.length; i += 500) {
      await conn.query(`INSERT INTO schoolevents (${COLS.join(", ")}, unique_id) VALUES ?`, [inserts.slice(i, i + 500)]);
    }
    for (const event of new Set(inserts.map((r) => r[COLS.indexOf("EVENT")]))) {
      await findOrCreateEvent(conn, event);
    }
  });

  const parts = [`${inserts.length} student(s) added`];
  if (duplicates) parts.push(`${duplicates} already registered`);
  if (errors.length) parts.push(`${errors.length} skipped`);
  res.json({
    success: true,
    message: parts.join(", ") + ".",
    inserted: inserts.length,
    duplicates,
    skipped: errors.length,
    errors: errors.slice(0, 20),
  });
});

module.exports = router;
