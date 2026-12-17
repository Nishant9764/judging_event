// npm test — runs the real app against a temporary database.
// Uses the DB_* settings from .env, but always its own "nandotsav_test" database.
"use strict";
require("dotenv").config({ quiet: true });
const DB = "nandotsav_test";
delete process.env.DATABASE_URL;
for (const key of ["BREVO_API_KEY", "EMAIL_USER", "EMAIL_PASS", "VERCEL"]) process.env[key] = ""; // never send mail
Object.assign(process.env, {
  DB_NAME: DB,
  DEMO_MODE: "false",
  SESSION_SECRET: "test",
  ADMIN_NAME: "boss",
  ADMIN_EMAIL: "boss@example.com",
  ADMIN_PASSWORD: "Secret#1",
});

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const app = require("../server");
const db = require("../config/db_admin");
const { ensureSchema } = require("../config/schema");

let server, base, admin;

async function dropDatabase() {
  const { database, ...config } = db.connectionConfig;
  assert.equal(database, DB); // never touch a real database
  const conn = await mysql.createConnection(config);
  await conn.query(`DROP DATABASE IF EXISTS ${DB}`);
  await conn.end();
}

/** A tiny browser: remembers the cookie and sends JSON. */
function client() {
  let cookie = "";
  const call = async (method, path, body, { form = false } = {}) => {
    const isForm = body instanceof FormData;
    const res = await fetch(base + path, {
      method,
      redirect: "manual",
      headers: {
        cookie,
        ...(body && !isForm && { "Content-Type": form ? "application/x-www-form-urlencoded" : "application/json" }),
      },
      body: !body ? undefined : isForm ? body : form ? new URLSearchParams(body) : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie().find((c) => c.startsWith("nrjd.sid="));
    if (set) cookie = set.split(";")[0];
    const type = res.headers.get("content-type") || "";
    return { status: res.status, location: res.headers.get("location"), data: type.includes("json") ? await res.json() : await res.text() };
  };
  return {
    get: (p) => call("GET", p),
    post: (p, b) => call("POST", p, b),
    put: (p, b) => call("PUT", p, b),
    del: (p) => call("DELETE", p),
    login: (username, password, role) => call("POST", "/login", { username, password, role }, { form: true }),
  };
}
const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.data).slice(0, 300));
  return res.data;
};
async function importCsv(text) {
  const fd = new FormData();
  fd.append("csvFile", new Blob([text], { type: "text/csv" }), "students.csv");
  return admin.post("/api/admin/students/import", fd);
}
async function newJudge(name, email, room) {
  const { credentials } = ok(await admin.post("/api/admin/judges/assign", { judgeName: name, judgeEmail: email, roomNumber: room }));
  const c = client();
  assert.equal((await c.login(name, credentials.password, "Judge")).location, "/judge/dashboard");
  return c;
}
const students = async () => ok(await admin.get("/api/admin/students"));
const idsOf = async (event) => (await students()).filter((s) => s.event === event).map((s) => s.id);

const CSV = `School,Group_ID,Event,Class,Sec,Name
Lotus,A,Painting,5,A,Asha
Lotus,A,Painting,5,A,Bala
River,A,Painting,6,B,Asha
River,B,Drawing,7,A,"O'Brien, <b>Dev</b>"
River,B,Drawing,7,A,
`;

before(async () => {
  await dropDatabase();
  await new Promise((resolve) => (server = app.listen(0, "127.0.0.1", resolve)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await dropDatabase();
  await db.end();
});

let j1, j2, criteria;

test("creates the database, tables and admin by itself", async () => {
  ok(await client().get("/healthz"));
  ok(await client().get("/"));
  ok(await client().get("/login"));
  await ensureSchema(); // a second run changes nothing
});

test("rejects everything without the right login", async () => {
  const anon = client();
  for (const p of ["/api/admin/students", "/api/admin/leaderboard", "/api/admin/events", "/api/messages", "/api/judge/room", "/admin/dashboard-data"]) {
    assert.equal((await anon.get(p)).status, 401, p);
  }
  assert.equal((await anon.post("/api/admin/rooms", { roomNumber: "X", eventName: "Y" })).status, 401);
  assert.equal((await anon.get("/admin/dashboard")).location, "/login");
  assert.equal((await anon.get("/judge/dashboard")).location, "/login");
  assert.equal((await anon.login("boss", "wrong", "Administrator")).status, 401);
  assert.equal((await anon.login("boss", "Secret#1", "Judge")).status, 401);
  assert.equal((await anon.login("", "", "")).status, 400);

  admin = client();
  assert.equal((await admin.login("boss", "Secret#1", "Administrator")).location, "/admin/dashboard");
  ok(await admin.get("/admin/dashboard"));
  assert.equal((await admin.get("/api/judge/room")).status, 403);
  assert.equal((await admin.get("/api/nothing")).status, 404);
  assert.equal((await admin.get("/nothing")).status, 404);
});

test("locks an account after repeated wrong passwords", async () => {
  const c = client();
  for (let i = 0; i < 8; i++) assert.equal((await c.login("victim", "x", "Judge")).status, 401);
  assert.equal((await c.login("victim", "x", "Judge")).status, 429);
});

test("imports a CSV once, and reports bad rows", async () => {
  const first = ok(await importCsv(CSV));
  assert.deepEqual([first.inserted, first.duplicates, first.skipped], [4, 0, 1]);
  const again = ok(await importCsv("\uFEFF" + CSV));
  assert.deepEqual([again.inserted, again.duplicates], [0, 4]);
  assert.equal((await importCsv("NAME,EVENT\nA,B\n")).status, 400);
  assert.equal((await importCsv(`SCHOOL,GROUP_ID,EVENT,CLASS,SEC,NAME\nS,G,E,1,A,${"x".repeat(60)}\n`)).data.skipped, 1);
  assert.equal((await students()).length, 4);
});

test("gives chest numbers that are unique and never change", async () => {
  const ids = await idsOf("Painting");
  const put = async (list, present) => ok(await admin.put("/api/admin/students/attendance", { ids: list, present })).students;
  // Two students are called Asha: only the chosen one may change.
  assert.equal((await put([ids[0]], true))[0].unique_id, "PA01");
  assert.equal((await students()).filter((s) => s.present).length, 1);
  const rest = await put(ids, true);
  assert.deepEqual(rest.map((s) => s.unique_id).sort(), ["PA01", "PA02", "PA03"]);
  await put([ids[0]], false);
  assert.equal((await put([ids[0]], true))[0].unique_id, "PA01");
  assert.equal((await admin.put("/api/admin/students/attendance", { ids: ["1 OR 1"], present: true })).status, 400);
});

test("creates rooms and only accepts students of the right event", async () => {
  ok(await admin.post("/api/admin/rooms", { roomNumber: "Hall-A", eventName: "Painting", capacity: 2 }), 201);
  ok(await admin.post("/api/admin/rooms", { roomNumber: "Hall-B", eventName: "Drawing" }), 201);
  assert.equal((await admin.post("/api/admin/rooms", { roomNumber: "hall-a", eventName: "Painting" })).status, 409);
  const painting = await idsOf("Painting");
  const drawing = await idsOf("Drawing");
  assert.equal((await admin.put("/api/admin/students/room", { ids: drawing, room: "Hall-A" })).status, 422);
  ok(await admin.put("/api/admin/students/room", { ids: painting, room: "Hall-A" }));
  ok(await admin.put("/api/admin/students/room", { ids: drawing, room: "Hall-B" }));
});

test("adds judges up to the room's capacity", async () => {
  j1 = await newJudge("Ram Das", "ram@example.com", "Hall-A");
  j2 = await newJudge("Ram Das", "ram2@example.com", "Hall-A"); // same name, different person
  const full = await admin.post("/api/admin/judges/assign", { judgeName: "C", judgeEmail: "c@example.com", roomNumber: "Hall-A" });
  assert.equal(full.status, 409);
  assert.equal((await j1.get("/api/admin/students")).status, 403);
  ok(await j1.get("/judge/dashboard"));
});

test("manages scoring criteria", async () => {
  const someone = (await idsOf("Painting"))[0];
  assert.equal((await j1.post("/api/judge/scores", { studentId: someone, scores: {} })).status, 422); // none yet
  ok(await admin.post("/api/admin/criteria", { event: "Painting", name: "Colour", max: 10 }), 201);
  ok(await admin.post("/api/admin/criteria", { event: "painting", name: "Theme", max: 20 }), 201);
  assert.equal((await admin.post("/api/admin/criteria", { event: "Painting", name: "colour", max: 5 })).status, 409);
  assert.equal((await admin.post("/api/admin/criteria", { event: "Painting", name: "Bad", max: 0 })).status, 400);
  ok(await admin.post("/api/admin/criteria/copy", { from: "Painting", to: "Drawing" }));
  const events = ok(await admin.get("/api/admin/events"));
  assert.equal(events.find((e) => e.name === "Drawing").criteria.length, 2);
  criteria = events.find((e) => e.name === "Painting").criteria;
});

test("accepts only complete, valid scores from the right room", async () => {
  const [a, b, c] = await idsOf("Painting");
  const [d] = await idsOf("Drawing");
  const [colour, theme] = criteria.map((x) => x.id);
  const send = (judge, studentId, x, y, comment = "") =>
    judge.post("/api/judge/scores", { studentId, comment, scores: { [colour]: x, [theme]: y } });

  assert.equal((await send(j1, a, 11, 5)).status, 400);
  assert.equal((await send(j1, a, -1, 5)).status, 400);
  assert.equal((await send(j1, a, "5", 5)).status, 400);
  assert.equal((await send(j1, a, undefined, 5)).status, 400);
  assert.equal((await send(j1, d, 5, 5)).status, 404); // other room

  ok(await send(j1, a, 8, 15, "Lovely"));
  ok(await send(j2, a, 10, 20, "Excellent"));
  ok(await send(j1, b, 9, 18));
  ok(await send(j1, c, 1, 1));
  await Promise.all([send(j1, b, 9, 18), send(j1, b, 9, 18), send(j1, b, 9, 18)]); // impatient taps
  const [[{ cnt }]] = await db.query("SELECT COUNT(*) AS cnt FROM student_scores");
  assert.equal(cnt, 8);

  const mine = ok(await j1.get("/api/judge/room")).students.find((s) => s.id === a);
  assert.deepEqual([mine.scores[colour], mine.comment], [8, "Lovely"]); // not the other judge's comment
  // Criteria are fixed once scoring has started.
  assert.equal((await admin.del(`/api/admin/criteria/${colour}`)).status, 409);
  assert.equal((await admin.put(`/api/admin/criteria/${colour}`, { name: "Colour", max: 5 })).status, 409);
  ok(await admin.put(`/api/admin/criteria/${colour}`, { name: "Colours", max: 12 }));
});

test("ranks by total or by average, and school filters keep the real rank", async () => {
  const top = ok(await admin.get("/api/admin/leaderboard"));
  assert.deepEqual(top.map((r) => [r.student_name, r.total_score, r.rank]), [["Asha", 53, 1], ["Asha", 27, 2], ["Bala", 2, 3]]);
  const avg = ok(await admin.get("/api/admin/leaderboard?by=average"));
  assert.deepEqual(avg.map((r) => [r.student_name, r.average_score]), [["Asha", 27], ["Asha", 26.5], ["Bala", 2]]);
  const river = ok(await admin.get("/api/admin/leaderboard?school=river&event=Painting"));
  assert.deepEqual(river.map((r) => r.rank), [2]);
  const detail = ok(await admin.get(`/api/admin/leaderboard/${top[0].id}`));
  assert.deepEqual(detail.judges.map((j) => j.total).sort(), [23, 30]);
  assert.deepEqual(detail.judges.map((j) => j.comment).sort(), ["Excellent", "Lovely"]);
});

test("closes a room step by step", async () => {
  const state = async (j) => ok(await j.get("/api/judge/status")).state;
  const hall = async () => ok(await admin.get("/admin/dashboard-data")).rooms.find((r) => r.room_number === "Hall-A");
  assert.equal(await state(j1), "scoring");
  ok(await j1.post("/api/judge/finish"));
  assert.equal(await state(j1), "waiting");
  assert.equal((await hall()).judge_done, false);
  ok(await j2.post("/api/judge/finish"));
  assert.equal(await state(j1), "ready");
  assert.equal((await hall()).judge_done, true);
  ok(await j1.get("/judge/room-closed"));
  ok(await j1.post("/api/judge/resume"));
  assert.equal((await hall()).judge_done, false);

  const { id } = await hall();
  ok(await admin.post(`/api/admin/rooms/${id}/close`));
  assert.equal(await state(j1), "closed");
  const [a] = await idsOf("Painting");
  const scores = { [criteria[0].id]: 1, [criteria[1].id]: 1 };
  assert.equal((await j1.post("/api/judge/scores", { studentId: a, scores })).status, 403);
  assert.equal((await j1.post("/api/judge/resume")).status, 409);
  ok(await admin.post(`/api/admin/rooms/${id}/reopen`));
  ok(await j1.post("/api/judge/scores", { studentId: a, scores }));
  assert.equal((await admin.del(`/api/admin/rooms/${id}`)).status, 409); // still in use
});

test("moves judges at once, without a new login", async () => {
  ok(await admin.post("/api/admin/judges/assign", { judgeName: "Ram Das", judgeEmail: "ram@example.com", roomNumber: "Hall-B" }));
  const now = ok(await j1.get("/api/judge/room"));
  assert.equal(now.room.room_number, "Hall-B");
  assert.deepEqual(now.history.map((h) => h.scored), [3]);
  const { judges } = ok(await admin.get("/admin/dashboard-data"));
  const id = judges.find((j) => j.email === "ram@example.com").id;
  const { credentials } = ok(await admin.post(`/api/admin/judges/${id}/reset-password`));
  assert.equal((await client().login("ram@example.com", credentials.password, "Judge")).status, 302);
  ok(await admin.post(`/api/admin/judges/${id}/unassign`));
  assert.equal(ok(await j1.get("/api/judge/room")).room, null);
  assert.equal((await j1.get("/judge/room-closed")).location, "/judge/dashboard");
});

test("keeps messages private and tracks who has read them", async () => {
  const unread = async (c) => ok(await c.get("/api/messages/unread")).unread;
  const { judges } = ok(await admin.get("/admin/dashboard-data"));
  const first = judges.find((j) => j.email === "ram@example.com");
  ok(await admin.post("/api/messages", { body: "Only you", to_id: first.id }), 201);
  ok(await admin.post("/api/messages", { body: "Everyone" }), 201);
  assert.deepEqual([await unread(j1), await unread(j2)], [2, 1]);
  ok(await j1.put("/api/messages/read"));
  assert.deepEqual([await unread(j1), await unread(j2)], [0, 1]); // one reader does not clear it for all
  ok(await j2.post("/api/messages", { body: "Hi" }), 201);
  assert.equal(await unread(admin), 1);
  assert.deepEqual(ok(await j1.get("/api/messages")).map((m) => m.body), ["Only you", "Everyone"]);

  ok(await j2.post("/api/help-request", { message: "Pens!" }), 201);
  assert.equal((await j2.post("/api/help-request", { message: "Again" })).status, 429);
  const { help } = ok(await admin.get("/admin/dashboard-data"));
  ok(await admin.put(`/api/help-requests/${help[0].id}`, { status: "resolved" }));
  assert.equal(ok(await admin.get("/admin/dashboard-data")).help.length, 0);

  ok(await admin.post("/api/announcements", { message: "Lunch", priority: "urgent" }), 201);
  assert.equal(ok(await j1.get("/api/announcements"))[0].message, "Lunch");
  ok(await admin.del("/api/announcements"));
  assert.equal(ok(await j1.get("/api/announcements")).length, 0);
});

test("signs out", async () => {
  assert.equal((await j2.post("/logout")).location, "/login");
  assert.equal((await j2.get("/api/judge/room")).status, 401);
});
