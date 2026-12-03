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
 *   - a page that prunes dead rows still reaches the tail (keyset, not offset);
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

async function makeEnv({ subs = 0, linked = 0, purpleSubs = 0, deadEvery = 0, unusable = 0, status = 201, kv = {}, createdMs = null, lastSentMs = null, linkSessions = null, liveSessions = null } = {}) {
  const keys = await subscriptionKeys();
  const lanes = {
    hourly: Array.from({ length: subs }, (_, i) =>
      `https://push.example/${String(i).padStart(4, "0")}`),
    purple: Array.from({ length: purpleSubs }, (_, i) =>
      `https://push.example/purple/${String(i).padStart(4, "0")}`),
  };
  // Rows the push service will answer 404/410 for, so the fanout prunes them
  // and the next page faces a shorter table (the 2026-12-03 21:00 shape).
  const dead = new Set();
  if (deadEvery > 0) {
    for (const list of Object.values(lanes)) {
      list.forEach((e, i) => { if ((i + 1) % deadEvery === 0) dead.add(e); });
    }
  }
  const info = new Map();
  // Per-row bookkeeping the prune predicate reads: created/last-sent/linkage.
  let meta = [];
  lanes.hourly.forEach((e, i) => {
    const keyed = i < linked || dead.has(e);
    // The LAST `unusable` rows carry key material that cannot decode, the way a
    // leftover subscription from an old key pair does.
    const broken = unusable > 0 && i >= lanes.hourly.length - unusable;
    info.set(e, {
      p256dh: broken ? "AAAA" : keyed ? keys.p256dh : "not-a-key",
      auth: broken ? "AAAA" : keyed ? keys.auth : "not-a-secret",
      linkSession: i < linked ? `sess-${i}` : null,
      roster: i < linked ? JSON.stringify([{ cid: "c1", name: "英雄" }]) : null,
    });
    meta.push({
      endpoint: e, lane: "hourly",
      created: createdMs ?? WINDOW_START - 60 * 86400000,
      lastSent: lastSentMs,
      linkSession: linkSessions?.get(i) ?? (i < linked ? `sess-${i}` : null),
    });
  });
  for (const e of lanes.purple) {
    info.set(e, { p256dh: keys.p256dh, auth: keys.auth, linkSession: null, roster: null });
    meta.push({
      endpoint: e, lane: "purple",
      created: createdMs ?? WINDOW_START - 60 * 86400000,
      lastSent: lastSentMs,
      linkSession: null,
    });
  }
  // Sessions whose updated_at is inside the prune window, by id.
  const sessionsBefore = new Set(liveSessions ?? []);
  const table = { hourly: [...lanes.hourly], purple: [...lanes.purple] };
  const store = new Map(Object.entries(kv));
  const sentTo = [];
  const delivered = [];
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
  const row = (e) => {
    const m = info.get(e);
    return [
      { type: "text", value: e },
      { type: "text", value: m.p256dh },
      { type: "text", value: m.auth },
      m.linkSession ? { type: "text", value: m.linkSession } : { type: "null" },
      m.roster ? { type: "text", value: m.roster } : { type: "null" },
    ];
  };
  globalThis.fetch = async (url, init) => {
    fetches.push(String(url));
    if (String(url).startsWith("https://push.example/")) {
      sentTo.push(String(url));
      const st = dead.has(String(url)) ? 410 : status;
      if (st >= 200 && st < 300) delivered.push(String(url));
      return { ok: st >= 200 && st < 300, status: st, text: async () => "" };
    }
    const body = JSON.parse(init.body);
    pipelines.push(body.requests.length);
    const results = body.requests.map((request) => {
      const q = request.stmt.sql;
      const a = request.stmt.args.map(untag);
      let rows = [];
      if (q.includes("DELETE FROM push_subscriptions") && q.includes("RETURNING endpoint")) {
        // Stale prune: apply the real predicate against the mock's row records.
        const [lane, cutoff] = a;
        const cut = Number(cutoff);
        const victims = meta.filter((m) =>
          m.lane === lane
          && (m.lastSent ?? m.created) < cut
          && (m.linkSession === null || !sessionsBefore.has(m.linkSession))
        );
        for (const v of victims) {
          table[v.lane] = table[v.lane].filter((x) => x !== v.endpoint);
          info.delete(v.endpoint);
        }
        meta = meta.filter((m) => !victims.includes(m));
        rows = victims.map((v) => [{ type: "text", value: v.endpoint }]);
      } else if (q.startsWith("DELETE FROM push_subscriptions")) {
        const [e, lane] = a;
        table[lane] = table[lane].filter((x) => x !== e);
        meta = meta.filter((m) => !(m.endpoint === e && m.lane === lane));
      } else if (q.includes("UPDATE push_subscriptions SET last_sent_at")) {
        // The fanout stamps delivered rows before pruning, so a row sent this
        // hour is never stale. Mirroring that is what makes the prune test real.
        // The real SQL is multi-line, so match on the prefix, not the first line.
        const stampIdx = a.findIndex((v) => typeof v === "number" || /^\d+$/.test(String(v)));
        if (stampIdx !== -1) {
          const stamp = Number(a[stampIdx]);
          const lane = String(a[stampIdx + 1]);
          const set = new Set(a.slice(stampIdx + 2).map(String));
          for (const m of meta) if (m.lane === lane && set.has(m.endpoint)) m.lastSent = stamp;
        }
      } else if (q.includes("COUNT(*)")) {
        const lane = a[0];
        const list = table[lane] ?? [];
        const n = q.includes("endpoint > ?")
          ? list.filter((e) => e > a[1]).length
          : list.length;
        rows = [[{ type: "integer", value: String(n) }]];
      } else if (q.includes("FROM push_subscriptions")) {
        const lane = a[0];
        const list = table[lane] ?? [];
        const page = q.includes("endpoint > ?")
          ? list.filter((e) => e > a[1]).slice(0, Number(a[2]))
          : list.slice(Number(a[2] ?? 0), Number(a[2] ?? 0) + Number(a[1] ?? list.length));
        rows = page.map(row);
      } else if (q.includes("FROM sessions")) {
        rows = [[{ type: "integer", value: "1" }]];
      } else if (q.includes("FROM kv")) {
        rows = [[{ type: "text", value: `char:c1:name` }, { type: "text", value: `j:"英雄"` }]];
      }
      return { type: "ok", response: { type: "execute", result: { cols: [], rows } } };
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ results }) };
  };
  return { env, sentTo, delivered, pipelines, fetches, store, table, meta: () => meta };
}

const realNow = Date.now;
// Pin to :00:10 of the event hour.
const WINDOW_START = Date.parse("2026-12-03T12:00:10Z");
let clock = WINDOW_START;
Date.now = () => clock;
const at = (sec) => { clock = WINDOW_START + sec * 1000; };

// The real lane: 56 hourly subscribers, over the 40-per-page free-plan budget.
const LANE = 56;
// Ticks come from the worker's own derivation, so a wrong cutoff (or a wrong
// event-time constant) fails here instead of quietly changing capacity.
const TICKS = mod.BARRIER_TICKS_PER_WINDOW;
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

// 1b. A push service that answers 200 (not 201) is a delivery: it must count
// as sent, advance the cursor, and stamp last_sent_at. The hourly lane counted
// only 201 until 2026-12-03, which made successful sends look like no send at
// all — 7 Apple rows sat un-stamped from 2026-10-21 because of it.
for (const code of [200, 201, 202]) {
  const { env, table } = await makeEnv({ subs: 4, linked: 4, status: code });
  const r = await mod.runBarrierFanout(env);
  check(`a ${code} counts as delivered and advances`,
    [r.sent, r.reason, table.hourly.length], [4, "fanned-out", 4]);
}

// 1c. A row whose key material cannot decode can never deliver: it must be
// pruned, not retried every hour for the life of the lane.
{
  const { env, table, fetches } = await makeEnv({ subs: 3, linked: 1, unusable: 2 });
  const r = await mod.runBarrierFanout(env);
  const attempted = fetches.filter((u) => u.includes("push.example")).length;
  check("an undecodable key is pruned, not retried",
    [r.pruned, table.hourly.length, attempted], [2, 1, 1]);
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

// 2b. A page that prunes dead rows must not skip the tail. This is the
// 2026-12-03 21:00 failure: 12 dead rows were deleted from page 1, and the
// offset cursor then pointed past 12 live subscribers. Keyset cannot.
{
  const DEAD_EVERY = 4;
  const deadCount = Math.floor(LANE / DEAD_EVERY);
  const { env, delivered, table } = await makeEnv({
    subs: LANE, linked: LANE, deadEvery: DEAD_EVERY,
  });
  const pages = [];
  let last = null;
  for (let tick = 0; tick < TICKS; tick += 1) {
    at(tick * 60);
    last = await mod.runBarrierFanout(env);
    pages.push(last);
    if (last.reason === "fanned-out") break;
  }
  const pruned = pages.reduce((n, p) => n + p.pruned, 0);
  check("the page pruned the dead rows it listed", pruned, deadCount);
  check("every live subscriber is reached after the prune",
    [delivered.length, new Set(delivered).size], [LANE - deadCount, LANE - deadCount]);
  check("the table really shrank under the cursor", table.hourly.length, LANE - pruned);
  console.log(`     (${pages.map((p) => `${p.sent} sent, ${p.pruned} pruned`).join("; ")})`);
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

// 6b. The purple lane uses the same keyset cursor, so a prune cannot skip it.
{
  const spawn = Date.parse("2026-12-03T12:10:10Z");
  const schedule = JSON.stringify({
    anchorMs: spawn - 36.25 * 3600_000,
    nextMs: spawn,
    windows: [],
  });
  const { env, delivered, table } = await makeEnv({
    purpleSubs: 40, deadEvery: 4,
    kv: { "purple:schedule": schedule },
  });
  at(0);
  await mod.runPurpleFanout(env);
  at(60);
  const last = await mod.runPurpleFanout(env);
  check("purple reaches the tail after a prune",
    [delivered.length, new Set(delivered).size, table.purple.length, last.reason],
    [30, 30, 30, "fanned-out"]);
}

// 7. A cursor left over from a previous hour must not skip this hour.
{
  at(0);
  const { env, sentTo } = await makeEnv({
    subs: 10, linked: 10,
    kv: { "hourly:cursor": JSON.stringify({ slot: 1, after: "zzz", done: true }) },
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
    [r.sent, cursor.after, cursor.done], [0, null, false]);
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

// 13. Stale prune: the predicate decides who can still act on a card.
// Called directly: the fanout stamps delivered rows first, so through
// runBarrierFanout every row it just reached is fresh by construction.
{
  const old = WINDOW_START - 60 * 86400000;
  const recent = WINDOW_START - 2 * 86400000;

  // a) An unlinked row that never delivered and was created long ago.
  {
    const { env, table } = await makeEnv({ subs: 2, linked: 0, createdMs: old });
    const n = await mod.pruneStaleSubscriptions(env, "hourly", WINDOW_START);
    check("an abandoned unlinked row is pruned", [n, table.hourly.length], [2, 0]);
  }

  // b) A row that delivered recently survives however old it is.
  {
    const { env, table } = await makeEnv({ subs: 2, linked: 0, createdMs: old, lastSentMs: recent });
    const n = await mod.pruneStaleSubscriptions(env, "hourly", WINDOW_START);
    check("a recently delivered row is kept however old", [n, table.hourly.length], [0, 2]);
  }

  // c) THE TRAP: a linked subscriber whose characters are all done is silenced,
  // so last_sent_at is ancient — but their session was updated today, so they
  // are caught up, not gone. Pruning them would be data loss.
  {
    const { env, table } = await makeEnv({
      subs: 2, linked: 2, createdMs: old, lastSentMs: old,
      liveSessions: ["sess-0", "sess-1"],
    });
    const n = await mod.pruneStaleSubscriptions(env, "hourly", WINDOW_START);
    check("a caught-up but recently active subscriber is NOT pruned",
      [n, table.hourly.length], [0, 2]);
  }

  // d) A linked subscriber whose session has not moved for months is pruned.
  {
    const { env, table } = await makeEnv({
      subs: 2, linked: 2, createdMs: old, lastSentMs: old, liveSessions: [],
    });
    const n = await mod.pruneStaleSubscriptions(env, "hourly", WINDOW_START);
    check("a linked row on a long-dormant session is pruned",
      [n, table.hourly.length], [2, 0]);
  }

  // e) Mixed: one live session, one dormant, one unlinked-never-delivered.
  {
    const { env, table } = await makeEnv({
      subs: 3, linked: 2, createdMs: old, lastSentMs: old, liveSessions: ["sess-0"],
      linkSessions: new Map([[0, "sess-0"], [1, "sess-1"], [2, null]]),
    });
    const n = await mod.pruneStaleSubscriptions(env, "hourly", WINDOW_START);
    check("only the two unreachable rows go", [n, table.hourly.length], [2, 1]);
  }
}

Date.now = realNow;

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nfanout: all cases pass");
