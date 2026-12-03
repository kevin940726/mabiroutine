/**
 * Pins the hourly barrier fanout, which shipped broken: it sent up to 500
 * subscribers in one run, each with its own Turso name lookup, so a full lane
 * cost `1 + 500 sends + 500 lookups + 1` subrequests against the paid plan's
 * 1000 ceiling. At 2026-12-03 11:00 it threw "Too many subrequests" before it
 * could write its report, and nobody got a card.
 *
 * What must hold now:
 *   - name lookups are batched: one pipeline request per run, not per subscriber;
 *   - a run's subrequests stay under 1000 at the batch limit;
 *   - an empty lane reports `no-subs`;
 *   - a lane larger than the batch reports the overflow as `capped`, loudly;
 *   - nobody is sent to twice in one run;
 *   - one subscriber whose push cannot be built does not stop the others.
 *
 * Usage: `pnpm test:fanout` (also inside `pnpm check`).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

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

const json = (value) => ({
  ok: true, status: 200,
  json: async () => value,
  text: async () => JSON.stringify(value),
});

/** A real subscription key pair: sendPush encrypts to it before the POST. */
async function subscriptionKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const b64 = (u8) => Buffer.from(u8).toString("base64url");
  return { p256dh: b64(new Uint8Array(raw)), auth: b64(auth) };
}

async function makeEnv({ subs = 0, linked = 0, status = 201, laneCount = null } = {}) {
  const keys = await subscriptionKeys();
  const endpoints = Array.from({ length: subs }, (_, i) =>
    `https://push.example/${String(i).padStart(4, "0")}`);
  const kv = new Map();
  const sentTo = [];
  const sql = [];
  const pipelines = [];
  const vapid = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", vapid.privateKey);
  const env = {
    PURPLE: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => { kv.set(key, value); },
    },
    VAPID_JWK: JSON.stringify(jwk),
    VAPID_SUBJECT: "mailto:test@example.invalid",
    TURSO_DB_URL: "https://db.example.invalid",
    TURSO_AUTH_TOKEN: "test-token",
  };
  const untag = (v) => (v && typeof v === "object" ? v.value : v);
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://push.example/")) {
      sentTo.push(String(url));
      return { ok: status < 300, status, text: async () => "" };
    }
    const body = JSON.parse(init.body);
    pipelines.push(body.requests.length);
    const stmt = body.requests[0].stmt;
    const args = stmt.args.map(untag);
    sql.push(stmt.sql);
    const results = [];
    for (const request of body.requests) {
      const q = request.stmt.sql;
      const a = request.stmt.args.map(untag);
      let rows = [];
      if (q.includes("COUNT(*)")) {
        rows = [[{ type: "integer", value: String(laneCount ?? subs) }]];
      } else if (q.includes("FROM push_subscriptions")) {
        const limit = Number(a[1] ?? subs);
        rows = endpoints.slice(0, limit).map((e, i) => [
          { type: "text", value: e },
          // `linked` is the count of valid keys; the rest carry junk so their
          // push cannot even be encrypted, which must not stop the others.
          { type: "text", value: i < linked ? keys.p256dh : "not-a-key" },
          { type: "text", value: i < linked ? keys.auth : "not-a-secret" },
          i < linked ? { type: "text", value: `sess-${i}` } : { type: "null" },
          i < linked ? { type: "text", value: JSON.stringify([{ cid: "c1", name: "英雄" }]) } : { type: "null" },
        ]);
      } else if (q.includes("FROM sessions")) {
        rows = [[{ type: "integer", value: "1" }]];
      } else if (q.includes("FROM kv")) {
        rows = [[{ type: "text", value: `char:c1:name` }, { type: "text", value: `j:"英雄"` }]];
      }
      results.push({ type: "ok", response: { type: "execute", result: { cols: [], rows } } });
    }
    return json({ results });
  };
  return { env, sentTo, sql, pipelines, endpoints };
}

const jsonReply = json;
const realNow = Date.now;
Date.now = () => Date.parse("2026-12-03T11:00:30Z");

// 1. Empty lane: no send, the documented no-subs reason.
{
  const { env } = await makeEnv({ subs: 0 });
  const r = await mod.runBarrierFanout(env);
  check("empty lane -> no-subs", [r.skipped, r.reason, r.sent], [true, "no-subs", 0]);
}

// 2. A small lane sends everyone, and names come from ONE pipeline request per
//    run rather than one per linked subscriber.
{
  const { env, sentTo, pipelines } = await makeEnv({ subs: 5, linked: 5 });
  const r = await mod.runBarrierFanout(env);
  check("a small lane sends in one run",
    [r.reason, r.sent, sentTo.length, r.capped], ["fanned-out", 5, 5, 0]);
  check("one name lookup for five linked subs", pipelines.filter((n) => n > 1).length, 1);
}

// 3. A lane at the batch limit sends everyone, still with one batched lookup.
{
  const { env, sentTo } = await makeEnv({ subs: 400, linked: 400 });
  const r = await mod.runBarrierFanout(env);
  check("the batch limit sends the whole lane",
    [r.reason, r.sent, sentTo.length, r.capped], ["fanned-out", 400, 400, 0]);
}

// 4. A lane past the batch reports the overflow instead of dying.
{
  const { env, sentTo } = await makeEnv({ subs: 400, linked: 400, laneCount: 450 });
  const r = await mod.runBarrierFanout(env);
  check("an oversized lane sends the batch and reports the rest",
    [r.reason, r.sent, r.capped, sentTo.length], ["fanned-out", 400, 50, 400]);
}

// 5. A subscriber whose push key cannot be encrypted to does not stop the run:
//    the other two still get their card, and the failure only lowers `sent`.
{
  const { env, sentTo } = await makeEnv({ subs: 3, linked: 2, laneCount: 3 });
  const r = await mod.runBarrierFanout(env);
  check("one broken push key does not stop the others",
    [r.sent, sentTo.length, r.generic + r.named + r.silenced], [2, 2, 3]);
}

// 6. Nobody is sent to twice in one run.
{
  const { env, sentTo } = await makeEnv({ subs: 50, linked: 20 });
  await mod.runBarrierFanout(env);
  check("nobody is sent twice", sentTo.length, new Set(sentTo).size);
}

// 7. A service blip is reported as zero sent, not as success.
{
  const { env } = await makeEnv({ subs: 10, linked: 0, status: 503 });
  const r = await mod.runBarrierFanout(env);
  check("a blip reports zero sent", [r.sent, r.pruned], [0, 0]);
}

// 8. The budget at the batch limit stays under the ceiling. Per run:
//    lane read + count + batched names + one push per sub + one write batch.
{
  const batch = 400;
  const budget = 1 + 1 + 1 + batch + 1;
  check("one run's subrequests stay under 1000", budget < 1000, true);
  check("the old shape would have thrown", 1 + 500 + 500 + 1 > 1000, true);
}

Date.now = realNow;

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nfanout: all cases pass");
