/**
 * Pins `planFromMmd`, the function that decides what the worker publishes from
 * mmd's public schedule. It runs in production against live data, so every case
 * here is one that must not move the feed.
 *
 * Usage: `pnpm test:mmd` (also inside `pnpm check`).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const MIN = 60_000;
const T0 = Date.parse("2026-12-03T10:00:00Z");
const at = (mins) => T0 + mins * MIN;
const iso = (ms) => new Date(ms).toISOString();

// The record on 12-02 14:29:40 Taipei, prev 12-01 16:58:30, no correction.
const feed = {
  anchorMs: Date.parse("2026-12-02T06:29:40Z"),
  prevMs: Date.parse("2026-12-01T08:58:30Z"),
  nextMs: null,
};

/** `prediction` mirrors mmd's `isPrediction`: true means their extrapolation. */
const win = (opens, prediction) => ({
  opens,
  closes: opens + 15 * MIN,
  confirmed: prediction === false,
});

const schedule = (windows, status = "waiting") => ({
  status,
  readAt: T0,
  windows: [...windows].sort((a, b) => a.opens - b.opens),
  confirmed: windows.filter((w) => w.confirmed),
});

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`ok   ${name}`);
    return;
  }
  failures += 1;
  console.log(`FAIL ${name}\n  expected ${e}\n  actual   ${a}`);
}

const dir = mkdtempSync(path.join(tmpdir(), "mmd-plan-"));
const out = path.join(dir, "plan.mjs");
await build({
  entryPoints: ["workers/mabiroutine-worker/src/index.ts"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: out,
  external: ["cloudflare:workers"],
  logLevel: "silent",
});
const mod = await import(pathToFileURL(out).href);
const plan = mod.planFromMmd;

// 1. A confirmed window ahead is an exact future spawn: forward ray, record
//    untouched. A later prediction does not displace it.
check("confirmed future -> nextMs, record untouched",
  plan(schedule([win(at(600), false), win(at(2600), true)]), feed, T0),
  { anchorMs: feed.anchorMs, prevMs: feed.prevMs, nextMs: at(600) });

// 2. A confirmed window already open is the spawn that happened: record moves,
//    the old record becomes prev, and the next prediction projects forward.
check("confirmed past -> record, prediction -> next",
  plan(schedule([win(at(-30), false), win(at(2145), true)]), feed, T0),
  { anchorMs: at(-30), prevMs: feed.anchorMs, nextMs: at(2145) });

// 2b. A confirmed window the worker published as `nextMs` falls out of mmd's
//     list once it closes (2026-12-04 02:44: confirmed at 02:30, gone by
//     03:00). Its confirmation clock is the evidence: record it, then project
//     the new confirmed next. Without this the spawn is lost from both rays.
{
  const passed = { ...feed, nextMs: at(-30) };
  check("a passed confirmed next is recorded, not dropped",
    plan(schedule([win(at(2145), false)]), passed, T0, at(-30)),
    { anchorMs: at(-30), prevMs: feed.anchorMs, nextMs: at(2145) });
}

// 2c. A passed *prediction* is not evidence: it must not become the record.
{
  const passed = { ...feed, nextMs: at(-30) };
  check("a passed prediction is not recorded",
    plan(schedule([win(at(2145), false)]), passed, T0, null),
    { anchorMs: feed.anchorMs, prevMs: feed.prevMs, nextMs: at(2145) });
}

// 3. Predictions only: the nearest fills the forward ray.
check("prediction only -> nextMs",
  plan(schedule([win(at(960), true), win(at(3135), true)]), feed, T0),
  { anchorMs: feed.anchorMs, prevMs: feed.prevMs, nextMs: at(960) });

// 4. Nothing ahead and nothing started: no publish.
check("nothing ahead -> null", plan(schedule([win(at(-3000), true)]), feed, T0), null);

// 5. Already current: no write, so the 30-min cron cannot churn the doc.
check("already current -> null",
  plan(schedule([win(at(600), false)]), { ...feed, nextMs: at(600) }, T0), null);

// 6. A record ahead of every window is left alone (a manual record wins).
check("record ahead -> null",
  plan(schedule([win(at(-4000), false), win(at(-3000), true)]),
    { ...feed, anchorMs: at(-2000), nextMs: null }, T0), null);

// 7. A stale confirmed window is not a record candidate on its own.
check("old confirmed does not rewrite an equal record",
  plan(schedule([win(feed.anchorMs, false)]), feed, T0), null);

// 8. Maintenance and unconfigured publish nothing.
for (const status of ["maintenance", "unconfigured"]) {
  check(`${status} -> null`,
    plan(schedule([win(at(600), false)], status), feed, T0), null);
}

// 9. The parser is the gate for shape: a stale read, a wrong window, a missing
//    boolean, or a wrong schema version each reject the whole payload.
const good = {
  schemaVersion: 1,
  status: "waiting",
  dataReadAt: iso(T0 - 60_000),
  upcoming: [{ opensAt: iso(at(600)), closesAt: iso(at(615)), isPrediction: false }],
};
const rejects = {
  "stale dataReadAt": { ...good, dataReadAt: iso(T0 - 7 * 3600e3) },
  "15-minute window": { ...good,
    upcoming: [{ opensAt: iso(at(600)), closesAt: iso(at(630)), isPrediction: false }] },
  "isPrediction boolean": { ...good,
    upcoming: [{ opensAt: iso(at(600)), closesAt: iso(at(615)) }] },
  "schemaVersion 1": { ...good, schemaVersion: 2 },
  "a known status": { ...good, status: "soon" },
};
for (const [name, payload] of Object.entries(rejects)) {
  check(`parser rejects ${name}`, mod.parseMmdSchedule(payload, T0), null);
}
check("parser accepts a well-formed payload",
  mod.parseMmdSchedule(good, T0)?.windows.length, 1);

// 10. The stored correction expires on the shipped function, against a mock KV:
//     a dead source must hand the app back to the record lattice.
function mockEnv(state, putLog) {
  return {
    PURPLE: {
      get: async (key) => (key === "purple:mmd" ? state : null),
      put: async (key, value) => { putLog.push({ key, value: JSON.parse(value) }); },
    },
  };
}

const TTL = 2175 * MIN + 4 * 3600e3;
const withNext = { ...feed, nextMs: at(600), windows: [], updatedAt: T0,
  updatedBy: "mmd", auto: true, confidence: "verified" };

{
  const puts = [];
  const env = mockEnv({ fetchedAt: T0, sourceUpdatedAt: T0, confirmedAt: at(600) }, puts);
  const cleared = await mod.expireMmdCorrection(env, withNext, T0 + 60_000);
  check("fresh confirmation keeps the correction", [cleared, puts.length], [false, 0]);
}
{
  const puts = [];
  const env = mockEnv({ fetchedAt: T0, sourceUpdatedAt: T0, confirmedAt: at(600) }, puts);
  const later = at(600) + TTL + 60_000;
  const cleared = await mod.expireMmdCorrection(env, withNext, later);
  const doc = puts.find((p) => p.key === "purple:schedule")?.value;
  check("a stale confirmation clears nextMs and keeps the record",
    [cleared, doc?.nextMs, doc?.anchorMs, doc?.updatedBy],
    [true, null, feed.anchorMs, "mmd-expired"]);
}
{
  const puts = [];
  const env = mockEnv({ fetchedAt: T0, sourceUpdatedAt: T0, confirmedAt: at(600) }, puts);
  const later = at(600) + TTL + 60_000;
  check("a locked doc is never aged",
    await mod.expireMmdCorrection(env, { ...withNext, auto: false }, later), false);
}
{
  const puts = [];
  // A correction the worker did not write (a hand publish) has no clock.
  const env = mockEnv({ fetchedAt: T0, sourceUpdatedAt: T0 }, puts);
  check("a correction with no confirmation clock is left alone",
    await mod.expireMmdCorrection(env, withNext, at(600) + TTL + 60_000), false);
}
{
  const puts = [];
  const env = mockEnv({ fetchedAt: T0, sourceUpdatedAt: T0, confirmedAt: at(600) }, puts);
  check("no correction means nothing to age",
    await mod.expireMmdCorrection(env, { ...withNext, nextMs: null }, T0 + 10 * TTL), false);
}

// 11. A confirmed window arriving as `nextMs` is what the expiry clock dates;
//     a prediction must not restart it, or a moving estimate would never age.
{
  const s = schedule([win(at(600), true)]);
  const planned = plan(s, feed, T0);
  const confirmedNext = planned.nextMs !== null &&
    s.confirmed.some((w) => w.opens === planned.nextMs);
  check("a prediction does not date itself as confirmed", confirmedNext, false);
}
{
  const s = schedule([win(at(600), false)]);
  const planned = plan(s, feed, T0);
  const confirmedNext = planned.nextMs !== null &&
    s.confirmed.some((w) => w.opens === planned.nextMs);
  check("a confirmed nextMs dates itself", confirmedNext, true);
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nmmd plan: all cases pass");
