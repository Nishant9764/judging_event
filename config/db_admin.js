// config/db_admin.js — shared MySQL connection pool (promise API)
"use strict";
require("dotenv").config({ quiet: true });
const mysql = require("mysql2/promise");

const bool = (v) => /^(1|true|yes|on)$/i.test(String(v || "").trim());

// Either one DATABASE_URL (mysql://user:pass@host:port/db) or separate DB_* variables.
function readConfig() {
  const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : null;
  const host = url ? url.hostname : process.env.DB_HOST || "localhost";
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(host);
  // Hosted databases need TLS; local ones normally do not.
  const useSsl = process.env.DB_SSL ? bool(process.env.DB_SSL) : !isLocal;

  return {
    host,
    port: Number((url ? url.port : process.env.DB_PORT) || 3306),
    user: url ? decodeURIComponent(url.username) : process.env.DB_USER || "root",
    password: url ? decodeURIComponent(url.password) : process.env.DB_PASS || "",
    database:
      (url ? decodeURIComponent(url.pathname.slice(1)) : process.env.DB_NAME) || "auth_db",
    charset: "utf8mb4",
    timezone: "Z",
    decimalNumbers: true, // SUM()/AVG() come back as numbers instead of strings
    connectTimeout: 15000,
    ...(useSsl && {
      ssl: {
        minVersion: "TLSv1.2",
        ...(process.env.DB_SSL_CA && { ca: process.env.DB_SSL_CA.replace(/\\n/g, "\n") }),
      },
    }),
  };
}

const config = readConfig();

const pool = mysql.createPool({
  ...config,
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_POOL_SIZE) || (process.env.VERCEL ? 3 : 10),
  maxIdle: 0, // hosted databases drop idle connections, so release them ourselves first
  idleTimeout: 60000,
  queueLimit: 0,
  enableKeepAlive: true,
});

// Read and write timestamps in UTC whatever the server's time zone is.
pool.pool.on("connection", (conn) => conn.query("SET time_zone = '+00:00'"));

// A sleeping host can wake up holding a dead connection. Retry reads once.
const STALE = new Set(["ECONNRESET", "EPIPE", "PROTOCOL_CONNECTION_LOST", "ETIMEDOUT"]);
const rawQuery = pool.query.bind(pool);
pool.query = async (sql, params) => {
  try {
    return await rawQuery(sql, params);
  } catch (err) {
    if (STALE.has(err.code) && /^\s*SELECT\b/i.test(sql)) return rawQuery(sql, params);
    throw err;
  }
};

/** Run fn inside a transaction; commits on success, rolls back on any error. */
pool.withTransaction = async (fn) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
};

pool.connectionConfig = config;
module.exports = pool;
