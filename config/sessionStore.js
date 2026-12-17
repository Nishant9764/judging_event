// config/sessionStore.js — keeps sessions in MySQL, so logins survive restarts
// and work across serverless instances (the default in-memory store does neither).
"use strict";
const { Store } = require("express-session");
const db = require("./db_admin");

const DAY = 86400000;
const TOUCH_INTERVAL = 10 * 60000;

const expiryOf = (sess) =>
  sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + DAY;

const reply = (promise, cb = () => {}) =>
  promise.then((value) => cb(null, value), (err) => cb(err));

class MySQLSessionStore extends Store {
  get(sid, cb) {
    reply(
      db
        .query("SELECT data FROM sessions WHERE sid = ? AND expires > ?", [sid, Date.now()])
        .then(([rows]) => (rows.length ? JSON.parse(rows[0].data) : null)),
      cb
    );
  }

  set(sid, sess, cb) {
    if (Math.random() < 0.05) {
      db.query("DELETE FROM sessions WHERE expires < ?", [Date.now()]).catch(() => {});
    }
    reply(
      db
        .query(
          `INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE data = VALUES(data), expires = VALUES(expires)`,
          [sid, JSON.stringify(sess), expiryOf(sess)]
        )
        .then(() => undefined),
      cb
    );
  }

  destroy(sid, cb) {
    reply(db.query("DELETE FROM sessions WHERE sid = ?", [sid]).then(() => undefined), cb);
  }

  // Called on every request; only writes when the expiry has really moved on.
  touch(sid, sess, cb) {
    const expires = expiryOf(sess);
    reply(
      db
        .query("UPDATE sessions SET expires = ? WHERE sid = ? AND expires < ?", [
          expires,
          sid,
          expires - TOUCH_INTERVAL,
        ])
        .then(() => undefined),
      cb
    );
  }
}

module.exports = MySQLSessionStore;
