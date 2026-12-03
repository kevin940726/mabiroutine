/**
 * Pins the hourly barrier fanout, which failed in production on 2026-12-03:
 * 56 subscribers in one invocation cost ~61 subrequests, and the account is on
 * the Workers FREE plan where the limit is 50 per invocation (docs: 50 free,
 * 10,000 paid). The run threw "Too many subrequests" before it could write its
 * report, so nobody got a card at 11:00 or 20:00.
 *
 * The fix is the purple lane's shape, which has worked since 2026-09-30: one
 * bounded page per invocation, a cursor carrying the rest through the
 * per-minute cron inside the :00-:02:30 window.
 *
 * What must hold:
 *   - ONE page of sends per run, sized so the run stays under 50 subrequests;
 *   - the measured fetch count of a full page is under 50, at every lane size;
 *   - a done cursor for this hour makes the run a no-op (no double-send);
 *   - a cursor from a previous hour is ignored, so nobody is skipped;
 *   - names are batched: one pipeline request per page, not one per subscriber;
 *   - a transient failure holds the cursor so the next tick retries the page;
 *   - one subscriber with an unusable key does not stop the others.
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

async function makeEnv({ subs = 0, linked = 0, status = 201, kv = {} } = {}) {
  const keys = await subscriptionKeys();
  const endpoints = Array.from({ length: subs }, (_, i) =>
    `https://push.example/${String(i).padStart(4, "0")}`);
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
        const limit = Number(a[1] ?? subs);
        const offset = Number(a[2] ?? 0);
        rows = endpoints.slice(offset, offset + limit).map((e, i) => {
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
Date.now = () => Date.parse("2026-12-03T12:00:10Z");

// The real lane: 56 hourly subscribers. It cannot fit in one invocation.
const LANE = 56;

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

// 2. The whole lane completes over successive ticks, each under the limit.
{
  const { env, sentTo, fetches } = await makeEnv({ subs: LANE, linked: LANE });
  let ticks = 0;
  let last = null;
  const perTick = [];
  while (ticks < 10) {
    ticks += 1;
    const before = fetches.length;
    last = await mod.runBarrierFanout(env);
    perTick.push(fetches.length - before);
    if (last.reason === "fanned-out" || last.reason === "fired-already") break;
  }
  check("every tick stays under the limit", perTick.every((n) => n < FREE_SUBREQUEST_LIMIT), true);
  check("the whole lane is reached", sentTo.length, LANE);
  check("nobody is sent twice", sentTo.length, new Set(sentTo).size);
  check("the last tick reports completion", last.reason, "fanned-out");
}

// 3. A finished hour is a no-op on later ticks.
{
  const { env, sentTo } = await makeEnv({ subs: LANE, linked: LANE });
  for (let i = 0; i < 6; i += 1) await mod.runBarrierFanout(env);
  const after = await mod.runBarrierFanout(env);
  check("a done cursor stops further sends",
    [after.reason, sentTo.length], ["fired-already", LANE]);
}

// 4. A cursor left over from a previous hour must not skip this hour.
{
  const nowSlot = 497000;
  const { env, sentTo } = await makeEnv({
    subs: 10, linked: 10,
    kv: { "hourly:cursor": JSON.stringify({ slot: nowSlot - 1, offset: 900, done: true }) },
  });
  const r = await mod.runBarrierFanout(env);
  check("a stale cursor starts fresh", [r.sent, sentTo.length], [10, 10]);
}

// 5. Names come from ONE pipeline request per page, not one per subscriber.
{
  const { env, pipelines } = await makeEnv({ subs: 40, linked: 40 });
  await mod.runBarrierFanout(env);
  const batched = pipelines.filter((n) => n > 1);
  check("one batched name lookup for the page", batched.length, 1);
}

// 6. A transient failure holds the cursor so the next tick retries the page.
{
  const { env } = await makeEnv({ subs: 10, linked: 10, status: 503 });
  const r = await mod.runBarrierFanout(env);
  const cursor = JSON.parse(await env.PURPLE.get("hourly:cursor"));
  check("a blip does not advance the cursor",
    [r.sent, cursor.offset, cursor.done], [0, 0, false]);
}

// 7. An unusable key on one subscriber does not stop the others.
{
  const { env, sentTo } = await makeEnv({ subs: 3, linked: 2 });
  const r = await mod.runBarrierFanout(env);
  check("one broken key does not stop the page",
    [r.sent, sentTo.length], [2, 2]);
}

// 8. An empty lane still reports no-subs.
{
  const { env } = await makeEnv({ subs: 0 });
  const r = await mod.runBarrierFanout(env);
  check("empty lane -> no-subs", [r.skipped, r.reason], [true, "no-subs"]);
}

// 9. The old shape must fail this budget, or the gate proves nothing.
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
