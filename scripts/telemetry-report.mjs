#!/usr/bin/env node
/**
 * Read-only Cloudflare Workers Analytics Engine telemetry summary report.
 * Usage: node --env-file=.env.telemetry.local scripts/telemetry-report.mjs [days] [install id]
 * With an install id (from Link's 複製問題報告) only that install's bag-card history prints.
 */

const accountId = process.env.CF_ACCOUNT_ID;
const apiToken = process.env.CF_API_TOKEN;
const daysArg = Number(process.argv[2] ?? "7");
const days = Number.isFinite(daysArg) && daysArg > 0 && daysArg <= 90 ? Math.floor(daysArg) : 7;

const install = process.argv[3] ?? "";
if (install && !/^[0-9a-f]{8}$/.test(install)) {
  console.error("An install id is eight hex digits.");
  process.exit(1);
}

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
  install ? `Bag card history of ${install}` : "Bag card, newest reports first",
  `SELECT formatDateTime(timestamp, '%m-%d %H:%i') AS utc, blob7 AS id, blob3 AS version, blob4 AS os,
          blob8 AS overlay, blob9 AS ocr, blob10 AS route, blob11 AS err, double15 AS win_err,
          blob12 AS reject, blob13 AS client, double18 AS game, double19 AS admin,
          blob14 AS bag, double20 AS bags, blob15 AS engine,
          double13 AS panels, double14 AS cards, double2 AS ocr_hit, double3 AS icon_hit,
          double4 AS unknown, double7 AS cap_err, double16 AS restarts, double17 AS last_exit
   FROM mabiroutine_telemetry
   WHERE ${windowClause} AND blob1 = 'link' AND blob2 = 'overlay_diag'
         ${install ? `AND blob7 = '${install}'` : ""}
   ORDER BY utc DESC
   LIMIT 60`
);
if (install) process.exit(0);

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
