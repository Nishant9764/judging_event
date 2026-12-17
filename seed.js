// seed.js — creates the first admin account, plus optional demo data
"use strict";
const db = require("./config/db_admin");
const bcrypt = require("bcryptjs");

const DEMO_PASSWORD = "Demo@123";
const isDemo = () => process.env.DEMO_MODE === "true";

async function seedAdmin() {
  const [rows] = await db.query("SELECT id FROM users WHERE role = 'Administrator' LIMIT 1");
  if (rows.length) return;

  const { ADMIN_NAME = "admin", ADMIN_EMAIL = null, ADMIN_PASSWORD } = process.env;
  if (!ADMIN_PASSWORD) {
    if (!isDemo()) {
      console.warn("⚠️  No admin account exists. Set ADMIN_PASSWORD and restart to create one.");
    }
    return;
  }
  await db.query(
    "INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, 'Administrator')",
    [ADMIN_NAME, ADMIN_EMAIL, await bcrypt.hash(ADMIN_PASSWORD, 10)]
  );
  console.log(`✅ Admin account created. Username: "${ADMIN_NAME}"`);
}

async function ensureUser(name, role, roomId = null) {
  const [[found]] = await db.query("SELECT id FROM users WHERE name = ? AND role = ?", [name, role]);
  if (found) return;
  await db.query("INSERT INTO users (name, email, password, role, room_id) VALUES (?, ?, ?, ?, ?)", [
    name,
    `${name}@example.com`,
    await bcrypt.hash(DEMO_PASSWORD, 10),
    role,
    roomId,
  ]);
}

/** Demo logins, and sample data only when the database has no students or rooms yet. */
async function seedDemo() {
  const [[counts]] = await db.query(
    "SELECT (SELECT COUNT(*) FROM schoolevents) AS students, (SELECT COUNT(*) FROM rooms) AS rooms"
  );
  let roomId = null;

  if (!counts.students && !counts.rooms) {
    const events = {
      Drawing: { room: "Hall-A", prefix: "DR", criteria: [["Creativity", 20], ["Technique", 20], ["Theme", 10]] },
      Shloka: { room: "Hall-B", prefix: "SH", criteria: [["Pronunciation", 20], ["Memory", 20], ["Devotion", 10]] },
    };
    const names = ["Asha", "Bala", "Chitra", "Dev", "Esha", "Govind", "Hari", "Indu"];
    const schools = ["Sunrise Public School", "Green Valley School", "Lotus Academy"];

    for (const [event, { room, prefix, criteria }] of Object.entries(events)) {
      const [ev] = await db.query("INSERT INTO events (event_name) VALUES (?)", [event]);
      await db.query("INSERT INTO event_parameters (event_id, parameter_name, max_score) VALUES ?", [
        criteria.map(([name, max]) => [ev.insertId, name, max]),
      ]);
      const [rm] = await db.query("INSERT INTO rooms (room_number, event_name) VALUES (?, ?)", [room, event]);
      roomId ??= rm.insertId;
      await db.query(
        `INSERT INTO schoolevents (SCHOOL, GROUP_ID, EVENT, CLASS, SEC, NAME, room, is_selected, unique_id) VALUES ?`,
        [
          names.map((name, i) => [
            schools[i % 3], i % 2 ? "B" : "A", event, String(5 + (i % 4)), "A",
            `${name} (${event})`, room, 1, `${prefix}${String(i + 1).padStart(2, "0")}`,
          ]),
        ]
      );
    }
  }
  await ensureUser("admin123", "Administrator");
  await ensureUser("judge_demo", "Judge", roomId);
}

async function seed() {
  await seedAdmin();
  if (isDemo()) await seedDemo();
}

module.exports = { seed };
