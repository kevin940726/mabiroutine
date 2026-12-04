#!/usr/bin/env node
/**
 * Strictly read-only Turso cohort and push health report.
 * Usage: TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... node --env-file=.env.local scripts/db-insights.mjs
 */
import { createClient } from "@libsql/client";

const url = process.env.TURSO_DATABASE_URL;
const authToken = process.env.TURSO_AUTH_TOKEN;

if (!url || !authToken) {
  console.error("Missing TURSO_DATABASE_URL or TURSO_AUTH_TOKEN in environment.");
  process.exit(1);
}

const db = createClient({ url, authToken });
const nowMs = Date.now();
const dayMs = 24 * 60 * 60 * 1000;

async function readOnlyQuery(title, sql, args = []) {
  if (!/^\s*SELECT\b/i.test(sql) || /;/.test(sql.trim())) {
    throw new Error(`Refusing non-read-only query in db-insights: ${title}`);
  }
  const rs = await db.execute({ sql, args });
  console.log(`\n=== ${title} ===`);
  if (!rs.rows.length) {
    console.log("(no rows)");
    return;
  }
  console.table(rs.rows);
}

try {
  await readOnlyQuery(
    "Sync sessions recency cohorts",
    `SELECT
       count(*) AS total_sessions,
       sum(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS active_1d,
       sum(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS active_7d,
       sum(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS active_30d,
       sum(CASE WHEN updated_at < ? THEN 1 ELSE 0 END) AS stale_30d_plus
     FROM sessions`,
    [nowMs - dayMs, nowMs - 7 * dayMs, nowMs - 30 * dayMs, nowMs - 30 * dayMs]
  );

  await readOnlyQuery(
    "Push subscriptions by lane & delivery status",
    `SELECT
       coalesce(lane, 'hourly') AS lane,
       count(*) AS total,
       sum(CASE WHEN link_session IS NOT NULL THEN 1 ELSE 0 END) AS linked,
       sum(CASE WHEN last_sent_at >= ? THEN 1 ELSE 0 END) AS sent_1d,
       sum(CASE WHEN last_sent_at IS NULL THEN 1 ELSE 0 END) AS never_sent
     FROM push_subscriptions
     GROUP BY coalesce(lane, 'hourly')
     ORDER BY total DESC`,
    [nowMs - dayMs]
  );

  await readOnlyQuery(
    "Push subscriptions by platform",
    `SELECT
       coalesce(nullif(platform, ''), 'unknown') AS platform,
       count(*) AS total,
       sum(CASE WHEN link_session IS NOT NULL THEN 1 ELSE 0 END) AS linked
     FROM push_subscriptions
     GROUP BY coalesce(nullif(platform, ''), 'unknown')
     ORDER BY total DESC`
  );
} finally {
  db.close();
}
