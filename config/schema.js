// config/schema.js — creates missing tables and columns. Safe to run repeatedly;
// it only ever adds, so existing data is never changed.
"use strict";
const mysql = require("mysql2/promise");
const db = require("./db_admin");

// Order matters: referenced tables come first.
const TABLES = {
  rooms: `(
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    room_number VARCHAR(100) NOT NULL,
    event_name VARCHAR(255) NOT NULL,
    capacity INT NOT NULL DEFAULT 3,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    status ENUM('open','closed') DEFAULT 'open',
    judge_done TINYINT(1) DEFAULT 0,
    admin_closed TINYINT(1) DEFAULT 0,
    UNIQUE KEY room_number (room_number)
  )`,
  users: `(
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) DEFAULT NULL,
    password VARCHAR(255) NOT NULL,
    role VARCHAR(50) DEFAULT NULL,
    room_id INT DEFAULT NULL,
    assigned_at TIMESTAMP NULL DEFAULT NULL,
    assignment_status ENUM('pending','completed') DEFAULT 'pending',
    KEY fk_users_room (room_id),
    CONSTRAINT fk_users_room FOREIGN KEY (room_id) REFERENCES rooms (id) ON DELETE SET NULL
  )`,
  events: `(
    event_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    event_name VARCHAR(100) DEFAULT NULL
  )`,
  event_parameters: `(
    parameter_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    event_id INT DEFAULT NULL,
    parameter_name VARCHAR(100) DEFAULT NULL,
    max_score INT DEFAULT NULL,
    KEY event_id (event_id),
    CONSTRAINT event_parameters_ibfk_1 FOREIGN KEY (event_id) REFERENCES events (event_id)
  )`,
  schoolevents: `(
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    SCHOOL VARCHAR(50) DEFAULT NULL,
    GROUP_ID VARCHAR(10) DEFAULT NULL,
    EVENT VARCHAR(50) DEFAULT NULL,
    CLASS VARCHAR(20) DEFAULT NULL,
    SEC VARCHAR(5) DEFAULT NULL,
    NAME VARCHAR(50) DEFAULT NULL,
    room VARCHAR(100) DEFAULT NULL,
    is_selected TINYINT(1) NOT NULL DEFAULT 0,
    unique_id VARCHAR(255) DEFAULT NULL,
    comments TEXT,
    UNIQUE KEY unique_id (unique_id)
  )`,
  student_scores: `(
    score_id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    student_id VARCHAR(255) DEFAULT NULL,
    event_id INT DEFAULT NULL,
    parameter_id INT DEFAULT NULL,
    score INT DEFAULT NULL,
    judge_id INT DEFAULT NULL,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
    KEY event_id (event_id),
    KEY parameter_id (parameter_id),
    KEY idx_judge_id (judge_id),
    KEY idx_student_event (student_id, event_id, judge_id),
    CONSTRAINT student_scores_ibfk_1 FOREIGN KEY (student_id) REFERENCES schoolevents (unique_id),
    CONSTRAINT student_scores_ibfk_2 FOREIGN KEY (event_id) REFERENCES events (event_id),
    CONSTRAINT student_scores_ibfk_3 FOREIGN KEY (parameter_id) REFERENCES event_parameters (parameter_id)
  )`,
  judge_comments: `(
    student_ref INT NOT NULL,
    judge_id INT NOT NULL,
    comment TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (student_ref, judge_id)
  )`,
  announcements: `(
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    message TEXT NOT NULL,
    priority ENUM('normal','urgent') DEFAULT 'normal',
    created_by VARCHAR(255) DEFAULT 'Admin',
    is_active TINYINT(1) DEFAULT 1,
    created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  help_requests: `(
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    judge_id INT NOT NULL,
    judge_name VARCHAR(100) NOT NULL,
    room_number VARCHAR(100) DEFAULT NULL,
    message TEXT NOT NULL,
    status ENUM('pending','acknowledged','resolved') NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_status (status),
    KEY idx_judge (judge_id)
  )`,
  messages: `(
    id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    from_id INT NOT NULL,
    from_name VARCHAR(100) NOT NULL,
    from_role ENUM('Administrator','Judge') NOT NULL,
    to_id INT DEFAULT NULL,
    to_name VARCHAR(100) DEFAULT NULL,
    body TEXT NOT NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_to_id (to_id),
    KEY idx_from_id (from_id),
    KEY idx_created (created_at)
  )`,
  message_reads: `(
    message_id INT NOT NULL,
    user_id INT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  )`,
  sessions: `(
    sid VARCHAR(128) NOT NULL PRIMARY KEY,
    data TEXT NOT NULL,
    expires BIGINT NOT NULL,
    KEY idx_expires (expires)
  )`,
};

// Columns that databases made from the original Database.txt may lack.
const COLUMNS = [
  ["schoolevents", "id", "INT NOT NULL AUTO_INCREMENT UNIQUE FIRST"],
  // NULL for old rows: their real submission time was never recorded.
  ["student_scores", "created_at", "TIMESTAMP NULL DEFAULT NULL"],
  ["rooms", "judge_done", "TINYINT(1) DEFAULT 0"],
  ["rooms", "admin_closed", "TINYINT(1) DEFAULT 0"],
];

async function readColumns() {
  const [rows] = await db.query(
    `SELECT LOWER(TABLE_NAME) AS t, LOWER(COLUMN_NAME) AS c, CHARACTER_MAXIMUM_LENGTH AS len
     FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?`,
    [db.connectionConfig.database]
  );
  return new Map(rows.map((r) => [`${r.t}.${r.c}`, r.len]));
}

async function createDatabase() {
  const { database, ...server } = db.connectionConfig;
  const conn = await mysql.createConnection(server);
  try {
    await conn.query("CREATE DATABASE IF NOT EXISTS ??", [database]);
  } finally {
    await conn.end();
  }
}

async function ensureSchema() {
  let columns;
  try {
    columns = await readColumns();
  } catch (err) {
    if (err.code !== "ER_BAD_DB_ERROR") throw err;
    await createDatabase();
    columns = await readColumns();
  }

  const tables = new Set([...columns.keys()].map((k) => k.split(".")[0]));
  // New tables must compare text the same way as existing ones, or joins fail.
  const [[existing]] = await db.query(
    "SELECT TABLE_COLLATION AS c FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND LOWER(TABLE_NAME) IN (?) AND TABLE_COLLATION LIKE 'utf8mb4%' LIMIT 1",
    [db.connectionConfig.database, Object.keys(TABLES)]
  );
  const options = `DEFAULT CHARSET=utf8mb4 COLLATE=${existing?.c || "utf8mb4_unicode_ci"}`;

  for (const [name, body] of Object.entries(TABLES)) {
    if (!tables.has(name)) await db.query(`CREATE TABLE IF NOT EXISTS ${name} ${body} ${options}`);
  }

  for (const [table, column, definition] of COLUMNS) {
    if (!tables.has(table) || columns.has(`${table}.${column}`)) continue;
    await db.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).catch((err) => {
      if (err.code !== "ER_DUP_FIELDNAME") throw err; // another instance got there first
    });
  }

  // Room names can be 100 characters, but the old student table only kept 25.
  if (Number(columns.get("schoolevents.room") || 100) < 100) {
    await db.query("ALTER TABLE schoolevents MODIFY COLUMN room VARCHAR(100) DEFAULT NULL");
  }
}

module.exports = { ensureSchema, TABLES };
