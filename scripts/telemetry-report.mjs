#!/usr/bin/env node
/**
 * Read-only Cloudflare Workers Analytics Engine telemetry summary report.
 * Usage: CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/telemetry-report.mjs [days]
 */

const accountId = process.env.CF_ACCOUNT_ID;
const apiToken = process.env.CF_API_TOKEN;
const daysArg = Number(process.argv[2] ?? "7");
const days = Number.isFinite(daysArg) && daysArg > 0 && daysArg <= 90 ? Math.floor(daysArg) : 7;

if (!accountId || !apiToken) {
  console.error("Missing CF_ACCOUNT_ID or CF_API_TOKEN in environment.");
  console.error("Usage: CF_ACCOUNT_ID=... CF_API_TOKEN=... node scripts/telemetry-report.mjs [days]");
  process.exit(1);
}

const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`;

async function querySql(title, sql) {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "text/plain; charset=utf-8",
    },
    body: sql,
  });
  if (!res.ok) {
    throw new Error(`${title}: HTTP ${res.status} ${await res.text()}`);
  }
  const doc = await res.json();
  console.log(`\n=== ${title} (last ${days}d) ===`);
  if (!Array.isArray(doc.data) || doc.data.length === 0) {
    console.log("(no rows)");
    return;
  }
  console.table(doc.data);
}

const windowClause = `timestamp >= NOW() - INTERVAL '${days}' DAY`;

await querySql(
  "Web sessions & Link/Sync/PWA adoption",
  `SELECT toDate(timestamp) AS day,
          count() AS sessions,
          sum(_sample_interval * double9) AS link_on,
          sum(_sample_interval * double10) AS link_connected,
          sum(_sample_interval * double11) AS sync_linked,
          sum(_sample_interval * double12) AS pwa_standalone
   FROM mabiroutine_telemetry
   WHERE ${windowClause} AND blob1 = 'web'
   GROUP BY day
   ORDER BY day DESC`
);

await querySql(
  "Overlay identification hit rates",
  `SELECT blob3 AS version,
          blob4 AS os,
          count() AS reports,
          sum(_sample_interval * double2) AS ocr_hit,
          sum(_sample_interval * double3) AS icon_hit,
          sum(_sample_interval * double4) AS unknown_q,
          sum(_sample_interval * double5) AS mystery,
          sum(_sample_interval * double6) AS fullscreen_skip,
          sum(_sample_interval * double7) AS capture_err
   FROM mabiroutine_telemetry
   WHERE ${windowClause} AND blob1 = 'link' AND blob2 = 'overlay_summary'
   GROUP BY version, os
   ORDER BY reports DESC`
);

await querySql(
  "Link beta downloads & update checks",
  `SELECT blob2 AS path,
          blob3 AS installed_rev,
          count() AS hits
   FROM mabiroutine_telemetry
   WHERE ${windowClause} AND blob1 = 'link_dl'
   GROUP BY path, installed_rev
   ORDER BY hits DESC
   LIMIT 30`
);
