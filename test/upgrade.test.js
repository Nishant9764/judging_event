// Checks that a database made with the original schema is upgraded without losing data.
"use strict";
require("dotenv").config({ quiet: true });
const DB = "nandotsav_upgrade_test";
delete process.env.DATABASE_URL;
Object.assign(process.env, { DB_NAME: DB, DEMO_MODE: "false" });

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const db = require("../config/db_admin");
const { ensureSchema, TABLES } = require("../config/schema");

const OLD_SCHEMA = `
CREATE TABLE rooms (id int NOT NULL AUTO_INCREMENT, room_number varchar(100) NOT NULL, event_name varchar(255) NOT NULL, capacity int NOT NULL DEFAULT '3', created_at timestamp NULL DEFAULT CURRENT_TIMESTAMP, status enum('open','closed') DEFAULT 'open', PRIMARY KEY (id), UNIQUE KEY room_number (room_number));
CREATE TABLE users (id int NOT NULL AUTO_INCREMENT, name varchar(100) NOT NULL, email varchar(255) DEFAULT NULL, password varchar(255) NOT NULL, role varchar(50) DEFAULT NULL, room_id int DEFAULT NULL, assigned_at timestamp NULL DEFAULT NULL, assignment_status enum('pending','completed') DEFAULT 'pending', PRIMARY KEY (id));
CREATE TABLE events (event_id int NOT NULL AUTO_INCREMENT, event_name varchar(100) DEFAULT NULL, PRIMARY KEY (event_id));
CREATE TABLE event_parameters (parameter_id int NOT NULL AUTO_INCREMENT, event_id int DEFAULT NULL, parameter_name varchar(100) DEFAULT NULL, max_score int DEFAULT NULL, PRIMARY KEY (parameter_id));
CREATE TABLE schoolevents (SCHOOL varchar(50) DEFAULT NULL, GROUP_ID varchar(10) DEFAULT NULL, EVENT varchar(50) DEFAULT NULL, CLASS varchar(20) DEFAULT NULL, SEC varchar(5) DEFAULT NULL, NAME varchar(50) DEFAULT NULL, room varchar(25) DEFAULT NULL, is_selected tinyint(1) NOT NULL DEFAULT '0', unique_id varchar(255) DEFAULT NULL, comments text, UNIQUE KEY unique_id (unique_id));
CREATE TABLE student_scores (score_id int NOT NULL AUTO_INCREMENT, student_id varchar(255) DEFAULT NULL, event_id int DEFAULT NULL, parameter_id int DEFAULT NULL, score int DEFAULT NULL, judge_id int DEFAULT NULL, PRIMARY KEY (score_id), CONSTRAINT student_scores_ibfk_1 FOREIGN KEY (student_id) REFERENCES schoolevents (unique_id));
INSERT INTO rooms (room_number, event_name) VALUES ('R1', 'Quiz');
INSERT INTO schoolevents (NAME, EVENT, room, unique_id, comments) VALUES ('Asha', 'Quiz', 'R1', 'QU01', 'Good'), ('Bala', 'Quiz', NULL, NULL, NULL);
INSERT INTO events (event_name) VALUES ('Quiz');
INSERT INTO event_parameters (event_id, parameter_name, max_score) VALUES (1, 'Speed', 10);
INSERT INTO student_scores (student_id, event_id, parameter_id, score, judge_id) VALUES ('QU01', 1, 1, 7, 1);`;

async function admin(fn) {
  const { database, ...config } = db.connectionConfig;
  assert.equal(database, DB); // never touch a real database
  const conn = await mysql.createConnection({ ...config, multipleStatements: true });
  await fn(conn);
  await conn.end();
}
before(() =>
  admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${DB}; CREATE DATABASE ${DB}; USE ${DB}; ${OLD_SCHEMA}`);
  })
);
after(async () => {
  await admin((c) => c.query(`DROP DATABASE IF EXISTS ${DB}`));
  await db.end();
});

test("upgrades an original database and keeps its data", async () => {
  await ensureSchema();
  await ensureSchema(); // safe to repeat
  const [tables] = await db.query("SHOW TABLES");
  assert.deepEqual(tables.map((t) => Object.values(t)[0]).sort(), Object.keys(TABLES).sort());

  const [students] = await db.query("SELECT * FROM schoolevents ORDER BY NAME");
  assert.deepEqual(students.map((s) => [s.NAME, s.unique_id, s.comments]), [["Asha", "QU01", "Good"], ["Bala", null, null]]);
  assert.equal(new Set(students.map((s) => s.id)).size, 2);
  const [[score]] = await db.query("SELECT * FROM student_scores");
  assert.deepEqual([score.score, score.created_at], [7, null]);
  const [[room]] = await db.query("SELECT * FROM rooms");
  assert.deepEqual([room.judge_done, room.admin_closed], [0, 0]);
  await db.query("UPDATE schoolevents SET room = ?", ["x".repeat(100)]);
});
