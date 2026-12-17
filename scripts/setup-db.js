// npm run db:setup — create or upgrade the database, then exit
"use strict";
const db = require("../config/db_admin");
const { ensureSchema } = require("../config/schema");
const { seed } = require("../seed");

(async () => {
  try {
    await ensureSchema();
    await seed();
    console.log(`✅ Database "${db.connectionConfig.database}" is ready.`);
  } catch (err) {
    console.error("❌ Database setup failed:", err.message || err.code);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
})();
