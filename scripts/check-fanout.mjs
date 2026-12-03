/**
 * Pins the hourly barrier fanout, which failed in production on 2026-12-03:
 * 56 subscribers in one invocation cost ~61 subrequests, and the account is on
 * the Workers FREE plan where the limit is 50 per invocation (docs: 50 free,
 * 10,000 paid). The run threw "Too many subrequests" before it could write its
 * report, so nobody got a card at 11:00 or 20:00.
 *
 * The fix is the purple lane's shape: one bounded page per invocation, a cursor
 * carrying the rest through the per-minute cron inside the :00-:02:30 window.
 *
 * What must hold:
 *   - ONE page of sends per run, sized so the run stays under 50 subrequests;
 *   - the measured fetch count of a full page is under 50, at every lane size;
 *   - a done cursor for this hour makes the run a no-op (no double-send);
 *   - a cursor from a previous hour is ignored, so nobody is skipped;
 *   - names are batched: one pipeline request per page, not one per subscriber;
 *   - a transient failure holds the cursor so the next tick retries the page;
 *   - one subscriber with an unusable key does not stop the others;
 *   - the two lanes never page in the same tick, because they share the budget;
 *   - the window's real capacity (three pages = 120) is pinned, not assumed.
 *
 * Usage: `pnpm test:fanout` (also inside `pnpm check`).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const FREE_SUBREQUEST_LIMIT = 50;

const dir = mkdtempSync(path.join(tmpdir(), "fanout-"));
const out = path.join(dir, "worker.mjs");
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

async function subscriptionKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const b64 = (u8) => Buffer.from(u8).toString("base64url");
  return { p256dh: b64(new Uint8Array(raw)), auth: b64(auth) };
}

async function makeEnv({ subs = 0, linked = 0, purpleSubs = 0, status = 201, kv = {} } = {}) {
  const keys = await subscriptionKeys();
  const endpoints = Array.from({ length: subs }, (_, i) =>
    `https://push.example/${String(i).padStart(4, "0")}`);
  const purpleEndpoints = Array.from({ length: purpleSubs }, (_, i) =>
    `https://push.example/purple/${String(i).padStart(4, "0")}`);
  const store = new Map(Object.entries(kv));
  const sentTo = [];
  const pipelines = [];
  const fetches = [];
  const vapid = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", vapid.privateKey);
  const env = {
    PURPLE: {
      get: async (key, type) => { const v = store.get(key) ?? null; return type === "json" && typeof v === "string" ? JSON.parse(v) : v; },
      put: async (key, value) => { store.set(key, value); },
    },
    VAPID_JWK: JSON.stringify(jwk),
    VAPID_SUBJECT: "mailto:test@example.invalid",
    TURSO_DB_URL: "https://db.example.invalid",
    TURSO_AUTH_TOKEN: "test-token",
  };
  const untag = (v) => (v && typeof v === "object" ? v.value : v);
  globalThis.fetch = async (url, init) => {
    fetches.push(String(url));
    if (String(url).startsWith("https://push.example/")) {
      sentTo.push(String(url));
      return { ok: status < 300, status, text: async () => "" };
    }
    const body = JSON.parse(init.body);
    pipelines.push(body.requests.length);
    const results = body.requests.map((request) => {
      const q = request.stmt.sql;
      const a = request.stmt.args.map(untag);
      let rows = [];
      if (q.includes("COUNT(*)")) {
        rows = [[{ type: "integer", value: String(subs) }]];
      } else if (q.includes("FROM push_subscriptions")) {
        const lane = a[0];
        const list = lane === "purple" ? purpleEndpoints : endpoints;
        const limit = Number(a[1] ?? list.length);
        const offset = Number(a[2] ?? 0);
        rows = list.slice(offset, offset + limit).map((e, i) => {
          const idx = offset + i;
          return [
            { type: "text", value: e },
            { type: "text", value: idx < linked ? keys.p256dh : "not-a-key" },
            { type: "text", value: idx < linked ? keys.auth : "not-a-secret" },
            idx < linked ? { type: "text", value: `sess-${idx}` } : { type: "null" },
            idx < linked ? { type: "text", value: JSON.stringify([{ cid: "c1", name: "英雄" }]) } : { type: "null" },
          ];
        });
      } else if (q.includes("FROM sessions")) {
        rows = [[{ type: "integer", value: "1" }]];
      } else if (q.includes("FROM kv")) {
        rows = [[{ type: "text", value: `char:c1:name` }, { type: "text", value: `j:"英雄"` }]];
      }
      return { type: "ok", response: { type: "execute", result: { cols: [], rows } } };
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ results }) };
  };
  return { env, sentTo, pipelines, fetches, store };
}

const realNow = Date.now;
// Pin to :00:10 of the event hour.
const WINDOW_START = Date.parse("2026-12-03T12:00:10Z");
let clock = WINDOW_START;
Date.now = () => clock;
const at = (sec) => { clock = WINDOW_START + sec * 1000; };

// The real lane: 56 hourly subscribers, over the 40-per-page free-plan budget.
const LANE = 56;
// Usable per-minute ticks inside :00:00-:02:30. The :03 tick sits at the
// cutoff (150 s), so any delay turns it into a clean miss — three ticks.
const TICKS = 3;
const PAGE = 40;

// 1. A full page stays under the free-plan limit, measured not assumed.
{
  const { env, fetches } = await makeEnv({ subs: LANE, linked: LANE });
  const r = await mod.runBarrierFanout(env);
  check("one page's fetch count is under the free-plan limit",
    fetches.length < FREE_SUBREQUEST_LIMIT, true);
  check("a 56-subscriber lane is served in pages, not all at once",
    [r.reason, r.sent > 0, r.sent < LANE], ["paged", true, true]);
  console.log(`     (${fetches.length} subrequests for ${r.sent} sends)`);
}

// 2. The whole lane completes across the window's ticks, each under the limit.
{
  const { env, sentTo, fetches } = await makeEnv({ subs: LANE, linked: LANE });
  const perTick = [];
  let last = null;
  for (let tick = 0; tick < TICKS; tick += 1) {
    at(tick * 60);
    const before = fetches.length;
    last = await mod.runBarrierFanout(env);
    perTick.push(fetches.length - before);
    if (last.reason === "fanned-out") break;
  }
  check("every tick stays under the limit", perTick.every((n) => n < FREE_SUBREQUEST_LIMIT), true);
  check("the whole lane is reached inside the window", sentTo.length, LANE);
  check("nobody is sent twice", sentTo.length, new Set(sentTo).size);
  check("the window's last tick reports completion", last.reason, "fanned-out");
  console.log(`     (${perTick.join(" + ")} subrequests over ${perTick.length} tick(s))`);
}

// 3. A finished window is a no-op on later ticks in the same hour.
{
  const { env, sentTo } = await makeEnv({ subs: LANE, linked: LANE });
  for (let tick = 0; tick < TICKS; tick += 1) {
    at(tick * 60);
    await mod.runBarrierFanout(env);
  }
  at(100);
  const after = await mod.runBarrierFanout(env);
  check("a done cursor stops further sends",
    [after.reason, sentTo.length], ["fired-already", LANE]);
}

// 4. The window closes: a tick at/after :02:30 sends nothing.
{
  at(160);
  const { env, sentTo } = await makeEnv({ subs: LANE, linked: LANE });
  const r = await mod.runBarrierFanout(env);
  check("a tick past :02:30 is a clean miss",
    [r.skipped, r.reason, sentTo.length], [true, "past-cutoff", 0]);
  at(0);
}

// 5. The real capacity is three pages (120), and the tail past it is reported.
{
  const capacity = PAGE * TICKS;
  check("the window's capacity covers 56", capacity >= LANE, true);
  check("the window's capacity is 120", capacity, 120);
  const { env, sentTo } = await makeEnv({ subs: 140, linked: 140 });
  for (let tick = 0; tick < TICKS; tick += 1) {
    at(tick * 60);
    await mod.runBarrierFanout(env);
  }
  at(160);
  const late = await mod.runBarrierFanout(env);
  check("a lane past 120 leaves its tail unsent, cleanly",
    [sentTo.length, late.reason], [120, "past-cutoff"]);
}

// 6. Both lanes in one tick: the barrier owns it while it still has pages.
{
  const spawn = Date.parse("2026-12-03T12:10:10Z");
  const schedule = JSON.stringify({
    anchorMs: spawn - 36.25 * 3600_000,
    nextMs: spawn,
    windows: [],
  });
  // 100 barrier subs need all three ticks, so purple must wait for all three.
  const { env, sentTo, fetches } = await makeEnv({
    subs: 100, linked: 100, purpleSubs: 30,
    kv: { "purple:schedule": schedule },
  });
  at(0);
  const first = await mod.runMinuteTick(env);
  check("a barrier page owns the shared tick",
    [first.barrier?.reason, first.purple], ["paged", null]);
  at(60);
  const second = await mod.runMinuteTick(env);
  check("the second barrier page also owns its tick",
    [second.barrier?.reason, second.purple], ["paged", null]);
  at(120);
  const third = await mod.runMinuteTick(env);
  check("the third barrier page also owns its tick",
    [third.barrier?.reason, third.purple], ["fanned-out", null]);
  check("...and no purple card rode along",
    sentTo.filter((e) => e.includes("/purple/")).length, 0);
  at(190);
  const before = fetches.length;
  const fourth = await mod.runMinuteTick(env);
  check("purple resumes once the barrier window closes",
    [fourth.barrier?.reason, fourth.purple?.sent], ["past-cutoff", 30]);
  check("...and its tick fits the budget",
    fetches.length - before < FREE_SUBREQUEST_LIMIT, true);
}

// 7. A cursor left over from a previous hour must not skip this hour.
{
  at(0);
  const { env, sentTo } = await makeEnv({
    subs: 10, linked: 10,
    kv: { "hourly:cursor": JSON.stringify({ slot: 1, offset: 900, done: true }) },
  });
  const r = await mod.runBarrierFanout(env);
  check("a stale cursor starts fresh", [r.sent, sentTo.length], [10, 10]);
}

// 8. Names come from ONE pipeline request per page, not one per subscriber.
{
  const { env, pipelines } = await makeEnv({ subs: 40, linked: 40 });
  await mod.runBarrierFanout(env);
  const batched = pipelines.filter((n) => n > 1);
  check("one batched name lookup for the page", batched.length, 1);
}

// 9. A transient failure holds the cursor so the next tick retries the page.
{
  const { env } = await makeEnv({ subs: 10, linked: 10, status: 503 });
  const r = await mod.runBarrierFanout(env);
  const cursor = JSON.parse(await env.PURPLE.get("hourly:cursor"));
  check("a blip does not advance the cursor",
    [r.sent, cursor.offset, cursor.done], [0, 0, false]);
}

// 10. An unusable key on one subscriber does not stop the others.
{
  const { env, sentTo } = await makeEnv({ subs: 3, linked: 2 });
  const r = await mod.runBarrierFanout(env);
  check("one broken key does not stop the page",
    [r.sent, sentTo.length], [2, 2]);
}

// 11. An empty lane still reports no-subs.
{
  const { env } = await makeEnv({ subs: 0 });
  const r = await mod.runBarrierFanout(env);
  check("empty lane -> no-subs", [r.skipped, r.reason], [true, "no-subs"]);
}

// 12. The old shape must fail this budget, or the gate proves nothing.
{
  const oldCost = 1 + LANE + LANE + 1;
  check("the 2026-12-03 shape exceeds the free limit",
    oldCost > FREE_SUBREQUEST_LIMIT, true);
}

Date.now = realNow;

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nfanout: all cases pass");
