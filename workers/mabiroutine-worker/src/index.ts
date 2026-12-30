// mabiroutine-worker: push fanout + purple schedule feed + watcher + admin.
// Full-worker fanout (verdict A, proven 2026-09-17): the hourly cron reads
// push_subscriptions straight from Turso and sends here — no Vercel fanout
// route exists. Timing/tag math is imported from the app source (one module,
// two runtimes — the lib is DOM-free, window refs guarded).
//
// Purple feed (phase 2B, live 2026-09-18): GET /purple-schedule serves the
// published KV doc (CORS *, 60s cache), hardcoded fallback when KV is empty
// or corrupt. The 2x/day watcher fetches the Bahamut maintenance search,
// regexes scheduled windows into KV candidates — never auto-truth. /admin
// (bearer ADMIN_SECRET) is the graduation editor: verify/state/publish/
// promote over the same KV docs. Purple server fanout rides the 1-min tick
// (unfiltered lane=purple subs, skip-past-spawns cutoff).
//
// Secrets (wrangler secret put, never committed): VAPID_JWK (app P-256 key,
// JWK JSON), VAPID_SUBJECT (mailto:/URL contact), TURSO_DB_URL (https),
// TURSO_AUTH_TOKEN (same token as Vercel; full-access — Turso issues no
// read-only tokens at our tier), ADMIN_SECRET (admin page bearer —
// sessionStorage in the browser, never committed), VERCEL_ACCOUNT_WEBHOOK_SECRET
// + VERCEL_ALERTS_WEBHOOK_SECRET + DISCORD_WEBHOOK_URL (the POST /hooks/vercel
// relay at the bottom of this file; the two webhook types have separate
// secrets, so the route accepts either), EMAIL_FORWARD_TO (optional: keep a
// mailbox copy of routed mail, the address must be verified in Email Routing).
// The same file's email() handler is the plan-independent half: Cloudflare
// Email Routing can deliver zone mail to it, no Vercel feature required.
// (SPIKE_SECRET + the temporary /spike-send + /fanout-test + /db-test routes
// died 2026-09-17 with the proven fanout.)

import {
  CATCHUP_MIN_SEC,
  EVENT_SEC_PAST_HOUR,
  HOURLY_TAG,
  eventHourOf,
  secIntoHour,
} from "../../../src/lib/hourlyReminders";
import { getTaipeiWeekKey } from "../../../src/lib/reset";
import {
  MAINTENANCE_WINDOWS,
  PURPLE_ANCHOR_MS,
  PURPLE_LEAD_MS,
  PURPLE_TAG,
  correctionSupersedeError,
  isInMaintenance,
  nextOccurrence,
  normalizeWindows,
  parseHistoryDoc,
  parseScheduleDoc,
  scheduleHistoryEntries,
  validWindowsList,
  type MaintenanceWindow,
  type PurpleHistoryEntry,
} from "../../../src/lib/purpleHole";

type AnalyticsEnginePoint = {
  blobs?: string[];
  doubles?: number[];
  indexes?: string[];
};

type Env = {
  PURPLE: KVNamespace;
  LINK: R2Bucket;
  TELEMETRY?: {
    writeDataPoint(event?: AnalyticsEnginePoint): void;
  };
  VAPID_JWK?: string;
  VAPID_SUBJECT?: string;
  TURSO_DB_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  ADMIN_SECRET?: string;
  VERCEL_ACCOUNT_WEBHOOK_SECRET?: string;
  VERCEL_ALERTS_WEBHOOK_SECRET?: string;
  DISCORD_WEBHOOK_URL?: string;
  EMAIL_FORWARD_TO?: string;
};

type PushSubscriptionJson = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function b64urlToBytes(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * VAPID Authorization header (RFC 8292): ES256 JWT over the push origin.
 * Signed once per origin per fanout run (the cache): every FCM sub shares
 * one JWT, Mozilla/Apple subs share theirs — a 1000-sub run signs ~3 times.
 */
async function vapidAuthHeader(
  endpoint: string,
  jwk: JsonWebKey,
  subject: string,
  cache?: Map<string, string>,
): Promise<string> {
  const u = new URL(endpoint);
  const aud = `${u.protocol}//${u.host}`;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const te = new TextEncoder();
  const head = bytesToB64url(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = bytesToB64url(te.encode(JSON.stringify({ aud, exp, sub: subject })));
  const key = await crypto.subtle.importKey(
    "jwk",
    { ...jwk, key_ops: ["sign"], ext: true },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(`${head}.${body}`)),
  );
  const pub = concat(new Uint8Array([4]), b64urlToBytes(jwk.x!), b64urlToBytes(jwk.y!));
  const header = `vapid t=${head}.${body}.${bytesToB64url(sig)}, k=${bytesToB64url(pub)}`;
  cache?.set(aud, header);
  return header;
}

/**
 * RFC 8188 aes128gcm body: salt || rs || idlen || server-pub || ciphertext.
 * HKDF(salt, IKM, info, L) in one WebCrypto deriveBits == the RFC's
 * extract-then-expand. RS is 4000, not 4096: FCM caps the whole body
 * strictly under 4096 bytes, and 86 header + 4096 record overshoots
 * (proven 2026-09-18: 4182-byte body → 400). Our payloads are ~200 bytes.
 */
async function encryptAes128gcm(
  plaintext: Uint8Array,
  clientPub: Uint8Array,
  authSecret: Uint8Array,
): Promise<Uint8Array> {
  const RS = 4000;
  const te = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const serverKeys = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const serverPub = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey));
  const clientKey = await crypto.subtle.importKey(
    "raw",
    clientPub.slice().buffer as ArrayBuffer,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: clientKey }, serverKeys.privateKey, 256),
  );
  async function hkdf(ikm: Uint8Array, saltB: Uint8Array, info: Uint8Array, len: number) {
    const k = await crypto.subtle.importKey(
      "raw",
      ikm.slice().buffer as ArrayBuffer,
      "HKDF",
      false,
      ["deriveBits"],
    );
    return new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: saltB.slice().buffer as ArrayBuffer,
          info: info.slice().buffer as ArrayBuffer,
        },
        k,
        len * 8,
      ),
    );
  }
  const zero = new Uint8Array([0]);
  const ikm = await hkdf(shared, authSecret, concat(te.encode("WebPush: info"), zero, clientPub, serverPub), 32);
  const cek = await hkdf(ikm, salt, concat(te.encode("Content-Encoding: aes128gcm"), zero), 16);
  const nonce = await hkdf(ikm, salt, concat(te.encode("Content-Encoding: nonce"), zero), 12);
  const padLen = RS - 16 - plaintext.length - 1;
  if (padLen < 0) throw new Error("spike payload exceeds one record");
  const record = concat(plaintext, new Uint8Array([2]), new Uint8Array(padLen));
  const aesKey = await crypto.subtle.importKey(
    "raw",
    cek.slice().buffer as ArrayBuffer,
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce.slice().buffer as ArrayBuffer },
      aesKey,
      record.slice().buffer as ArrayBuffer,
    ),
  );
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, RS);
  return concat(salt, rs, new Uint8Array([serverPub.length]), serverPub, ct);
}

async function sendPush(
  sub: PushSubscriptionJson,
  payload: unknown,
  env: Env,
  jwtCache?: Map<string, string>,
): Promise<{ status: number; detail: string }> {
  if (!env.VAPID_JWK || !env.VAPID_SUBJECT) throw new Error("VAPID secrets missing");
  const data = new TextEncoder().encode(JSON.stringify(payload));
  const [body, authz] = await Promise.all([
    encryptAes128gcm(data, b64urlToBytes(sub.keys.p256dh), b64urlToBytes(sub.keys.auth)),
    vapidAuthHeader(sub.endpoint, JSON.parse(env.VAPID_JWK) as JsonWebKey, env.VAPID_SUBJECT, jwtCache),
  ]);
  const res = await fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: "3600",
      Authorization: authz,
    },
    body,
  });
  return { status: res.status, detail: (await res.text()).slice(0, 300) };
}

// ---- Turso reads/writes (raw /v2/pipeline over fetch — dependency-free;
// the worker needs no ORM for one SELECT plus prune/update batches). ----

type TursoValue = { type: "text" | "integer" | "float" | "blob" | "null"; value?: unknown };
type TursoResult = {
  cols: string[];
  rows: TursoValue[][];
};

// Pipeline args must be explicitly tagged: bare strings happen to pass,
// but a bare number 400s ("invalid type: integer, expected internally
// tagged enum Value" — proven 2026-09-17: the 16:00 fanout sent fine, then
// its write batch died on the bare `now` timestamp). Tag everything here
// so no caller can repeat it. Integer values are string-encoded per sqld.
function tagArg(v: unknown): { type: string; value: unknown } {
  if (v === null || v === undefined) return { type: "null", value: null };
  if (typeof v === "number") return { type: Number.isInteger(v) ? "integer" : "float", value: String(v) };
  if (typeof v === "boolean") return { type: "integer", value: v ? "1" : "0" };
  return { type: "text", value: String(v) };
}

async function tursoPipeline(
  env: Env,
  stmts: { sql: string; args?: unknown[] }[],
): Promise<TursoResult[]> {
  if (!env.TURSO_DB_URL || !env.TURSO_AUTH_TOKEN) throw new Error("turso secrets missing");
  const res = await fetch(`${env.TURSO_DB_URL}/v2/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.TURSO_AUTH_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      requests: stmts.map((s) => ({
        type: "execute",
        stmt: { sql: s.sql, args: (s.args ?? []).map(tagArg) },
      })),
    }),
  });
  // Read the body as text first: on failure sqld's error names the exact
  // complaint (bare-vs-tagged args, bad shape), and a masked status cost an
  // hour of guessing on 2026-09-17. Never throw a bare status again.
  const text = await res.text();
  let doc: {
    results?: { type: string; response?: { type: string; result?: { cols: ({ name: string } | string)[]; rows: TursoValue[][] } } }[];
  };
  try {
    doc = JSON.parse(text) as typeof doc;
  } catch {
    throw new Error(`turso ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new Error(`turso ${res.status}: ${text.slice(0, 200)}`);
  return (doc.results ?? []).map((r) => {
    // Success response types observed live: "execute" (verified 2026-09-17
    // against the real endpoint — NOT "execution"; demanding that string
    // would turn every success into a "bad shape" throw).
    if (r?.type !== "ok" || (r.response?.type !== "execute" && r.response?.type !== "execution") || !r.response.result) {
      throw new Error(`turso bad shape: ${text.slice(0, 200)}`);
    }
    return {
      cols: r.response.result.cols.map((c) => (typeof c === "string" ? c : c.name)),
      rows: r.response.result.rows ?? [],
    };
  });
}

const textOf = (v: TursoValue | undefined): string =>
  v && v.type === "text" ? String(v.value) : "";

// Bounded fan-in: 20 concurrent sends (plan §7: 20–50), results in order.
async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  });
  await Promise.all(runners);
  return out;
}

export type FanoutReport = {
  skipped: boolean;
  reason: string;
  subs: number;
  /** How many subs are still beyond this page (carried by the cursor to the next tick). */
  capped: number;
  sent: number;
  pruned: number;
  named: number;
  generic: number;
  silenced: number;
};

// Barrier task shape for the done mirror (src/data/tracker.json `barrier`:
// type countdown, max 7 — hardcoded like the EVENT constants, same file the
// local predicate reads). Mirror isTaskDone exactly: whatever it means
// locally, the server means too.
const BARRIER_MAX = 7;
const BARRIER_TITLE = "不祥的召喚結界出現了";

function barrierDone(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value >= BARRIER_MAX;
  return false;
}

// Tagged session value → raw (`j:` + JSON, the sync codec). Garbage reads as
// missing (undone), never as done — a corrupt row must nag, not silence.
function decTagged(raw: string): unknown {
  if (!raw.startsWith("j:")) return undefined;
  try {
    return JSON.parse(raw.slice(2)) as unknown;
  } catch {
    return undefined;
  }
}

type RosterEntry = { cid: string; name: string };

function parseRoster(raw: string | null): RosterEntry[] | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v) || v.length === 0) return null;
    const out: RosterEntry[] = [];
    for (const e of v.slice(0, 32)) {
      if (e && typeof e === "object") {
        const { cid, name } = e as { cid?: unknown; name?: unknown };
        if (typeof cid === "string" && cid && !cid.includes(":")) {
          out.push({ cid, name: typeof name === "string" ? name.slice(0, 32) : "" });
        }
      }
    }
    return out.length ? out : null;
  } catch {
    return null;
  }
}

type NamedCard = { body: string; chars: string } | null;

/**
 * Named card for a linked sub (D1a): read the session's current-bucket
 * barrier values live and print undone names exactly like the local card
 * (capped 3 + 等N隻). Returns null when the generic copy applies (no link,
 * bad roster, missing/expired session) — and "all-done" silences the send
 * entirely, same as local. The worker only READS sessions (never writes or
 * deletes them); an expired read is just a generic card.
 *
 * Bucket by name, never "latest present": rollover resets delete cycle
 * keys memory-only (never pushed), so right after a Monday reset the newest
 * present bucket is LAST week's (all done) while the client correctly shows
 * everything undone. Read the current Taipei week key — the same
 * getTaipeiWeekKey the client stamps — so the mirror matches isTaskDone
 * exactly and absent keys read as undone, like local (seen 2026-09-21:
 * linked subs silenced all Monday until the first play landed).
 * LIKE overmatches on exotic cids (`_` is a wildcard) — the regexes
 * below re-filter precisely, so overmatches die in code, not in cards.
 */
/**
 * Name every link session's card in ONE Turso call.
 *
 * The old path ran `resolveNamedCard` per subscriber, so a lane of N linked subs
 * cost N extra subrequests on top of N pushes: 500 subs was 1 + 500 + 500 + 1 =
 * ~1002 against the paid plan's 1000 ceiling, which is what threw "Too many
 * subrequests" at 2026-12-03 11:00. sqld's /v2/pipeline accepts many statements
 * in one request, so all the lookups now cost a single subrequest whatever the
 * lane size. Returns `sessionId -> card`; a session with no usable read is
 * absent and the caller falls back to the generic body.
 */
async function resolveNamedCards(
  env: Env,
  sessionIds: string[],
  rosters: Map<string, RosterEntry[] | null>,
  now: number,
): Promise<Map<string, { kind: "named" | "generic" | "silenced"; body?: string; chars?: string }>> {
  const out = new Map<string, { kind: "named" | "generic" | "silenced"; body?: string; chars?: string }>();
  const unique = [...new Set(sessionIds)];
  if (!unique.length) return out;
  const stmts: { sql: string; args: unknown[] }[] = [];
  for (const sid of unique) {
    stmts.push({ sql: "SELECT updated_at FROM sessions WHERE id = ? AND expires_at > ?", args: [sid, now] });
    stmts.push({
      sql: "SELECT key, value FROM kv WHERE session_id = ? AND (key LIKE 'v:%:barrier@%' OR key LIKE 'hide:%:barrier' OR key LIKE 'char:%:name')",
      args: [sid],
    });
  }
  let results: TursoResult[];
  try {
    results = await tursoPipeline(env, stmts);
  } catch {
    return out;
  }
  for (const [i, sid] of unique.entries()) {
    const roster = rosters.get(sid) ?? null;
    if (!roster) continue;
    const probe = results[i * 2];
    const kvs = results[i * 2 + 1];
    if (!probe?.rows.length || !kvs) continue;
    const byBucket = new Map<string, Map<string, unknown>>();
    const hidden = new Set<string>();
    const namesByCid = new Map<string, string>();
    for (const r of kvs.rows) {
      const k = textOf(r[0]);
      let m = /^v:([^:]+):barrier@(\d{4}-W\d{4})$/.exec(k);
      if (m) {
        let b = byBucket.get(m[2]);
        if (!b) byBucket.set(m[2], (b = new Map()));
        b.set(m[1], decTagged(textOf(r[1])));
        continue;
      }
      m = /^hide:([^:]+):barrier$/.exec(k);
      if (m) {
        if (decTagged(textOf(r[1])) === true) hidden.add(m[1]);
        continue;
      }
      m = /^char:([^:]+):name$/.exec(k);
      if (m) {
        const n = decTagged(textOf(r[1]));
        if (typeof n === "string" && n) namesByCid.set(m[1], n);
      }
    }
    // Order: roster snapshot first, then session-only cids lexical (a char
    // created after subscribing still gets named once the boot refresh
    // picks the snapshot up).
    const sessionCids = new Set<string>();
    for (const b of byBucket.values()) for (const cid of b.keys()) sessionCids.add(cid);
    for (const cid of namesByCid.keys()) sessionCids.add(cid);
    const rosterCids = new Set(roster.map((e) => e.cid));
    const ordered = [...roster.map((e) => e.cid), ...[...sessionCids].filter((c) => !rosterCids.has(c)).sort()];
    const bucket = getTaipeiWeekKey(new Date(now));
    const haveHistory = byBucket.size > 0;
    const vals = byBucket.get(bucket) || new Map<string, unknown>();
    const undone: string[] = [];
    const names: string[] = [];
    for (const cid of ordered) {
      if (hidden.has(cid)) continue;
      if (barrierDone(vals.get(cid))) continue;
      const name = namesByCid.get(cid) ?? roster.find((e) => e.cid === cid)?.name ?? "";
      if (!name) continue;
      undone.push(cid);
      names.push(name);
    }
    if (!undone.length) {
      out.set(sid, haveHistory ? { kind: "silenced" } : { kind: "generic" });
      continue;
    }
    out.set(sid, { kind: "named", ...nameBody(undone, names) });
  }
  return out;
}

/** Local-identical name body: capped 3 + 等N隻. */
function nameBody(undone: string[], names: string[]): { body: string; chars: string } {
  const shown = names.slice(0, 3).join("、");
  const more = names.length > 3 ? ` 等 ${names.length} 隻` : "";
  return { body: `${shown}${more}`, chars: undone.join(",") };
}

/**
 * Hourly barrier fanout. Staleness guard first (D4): the useful window ends
 * at :02:30 Taipei — a delayed tick degrades to a clean miss, never a
 * misleading card. Then one batched read, concurrent sends, and a single
 * write batch (dead-endpoint prune on 404/410 + last_sent_at stamps).
 *
 * Card copy: linked subs get undone names (D1a — same cap/format as the
 * local card, with undone cids riding top-level chars so the tap selects
 * exactly); unlinked subs get the generic start-time body (D1 — the server
 * knows no done-state); all-done linked subs get silence. Tap deep-links
 * task-only for generic cards; the page resolves the first undone
 * character, like a char-less local card.
 */
// Sends per invocation, sized to the FREE plan's 50-subrequests-per-invocation
// limit (Workers docs: 50 free, 10,000 paid; this account is free). A page of 40
// measures 44 HTTP subrequests (Turso + push) plus at most 3 KV operations.
//
// Paging needs ticks, and the per-minute cron is the only thing that can supply
// them: the card is useful only before the cutoff, so the window is :00:00 to
// `EVENT_SEC_PAST_HOUR - CATCHUP_MIN_SEC`. At the confirmed :03:00 start that is
// THREE usable ticks (:00, :01, :02 — a tick at :03:00 is already at the cutoff
// and any delay past it turns the run into a clean miss), i.e.
// BARRIER_FANOUT_BATCH * BARRIER_TICKS_PER_WINDOW = 120 subscribers. The gate
// pins that a lane past 120 leaves its tail unsent, so the ceiling is never
// mistaken for unlimited.
//
// The 2026-12-03 11:00 failure was the old code sending all 56 at once (~61
// subrequests, over the free 50) and throwing before it could report, so nobody
// got a card at 11:00. 2026-12-03 20:00 threw again for the same reason.
const BARRIER_FANOUT_BATCH = 40;

/**
 * Usable per-minute ticks: each tick at :00, :01, … until the run would hit the
 * cutoff `EVENT_SEC_PAST_HOUR - CATCHUP_MIN_SEC`. Derived, never hardcoded, so
 * changing the event time (the 2026-12-03 :03:00 confirmation) updates capacity.
 */
export const BARRIER_TICKS_PER_WINDOW =
  Math.floor((EVENT_SEC_PAST_HOUR - CATCHUP_MIN_SEC - 1) / 60) + 1;

export async function runBarrierFanout(env: Env): Promise<FanoutReport> {
  const now = Date.now();
  if (secIntoHour(now) > EVENT_SEC_PAST_HOUR - CATCHUP_MIN_SEC) {
    return { skipped: true, reason: "past-cutoff", subs: 0, capped: 0, sent: 0, pruned: 0, named: 0, generic: 0, silenced: 0 };
  }
  // Game down: the in-game event cannot happen, so a card would mislead.
  // Same half-open window list the purple lane stands down on (KV
  // `purple:schedule`, hardcoded fallback) — read here, never duplicated. The
  // suppressed hour is a clean miss; the next :00 tick after the window sends.
  const sched = await readSchedule(env);
  if (isInMaintenance(now, sched.windows)) {
    return { skipped: true, reason: "maintenance", subs: 0, capped: 0, sent: 0, pruned: 0, named: 0, generic: 0, silenced: 0 };
  }
  // Paging across ticks, slot-scoped: one page per invocation keeps every run
  // under the 50-subrequest free-plan limit, and the cursor carries the rest
  // through the per-minute cron inside the same window. The cursor is the last
  // endpoint the previous page listed, not an offset: this page prunes dead
  // rows, and an offset would then point past the rows that shifted down.
  // 2026-12-03 21:00 did exactly that and skipped 12 of 43 live subscribers.
  // A cursor from a previous hour is ignored so nobody is skipped.
  const slot = eventHourOf(now);
  const cursor = await readBarrierCursor(env);
  const after = cursor && cursor.slot === slot && !cursor.done ? cursor.after : null;
  if (cursor && cursor.slot === slot && cursor.done) {
    return { skipped: true, reason: "fired-already", subs: 0, capped: 0, sent: 0, pruned: 0, named: 0, generic: 0, silenced: 0 };
  }
  const jwtCache = new Map<string, string>();
  const totals = { sent: 0, pruned: 0, named: 0, generic: 0, silenced: 0, subs: 0 };
  const [listed] = await tursoPipeline(env, [
    {
      sql: "SELECT endpoint, p256dh, auth, link_session, roster_json FROM push_subscriptions WHERE lane = ? AND endpoint > ? ORDER BY endpoint LIMIT ?",
      args: ["hourly", after ?? "", BARRIER_FANOUT_BATCH],
    },
  ]);
  const subs = listed.rows
    .map((r) => ({
      endpoint: textOf(r[0]),
      p256dh: textOf(r[1]),
      auth: textOf(r[2]),
      linkSession: r[3]?.type === "text" ? String(r[3].value) : null,
      roster: parseRoster(r[4]?.type === "text" ? String(r[4].value) : null),
    }))
    .filter((s) => s.endpoint.startsWith("https://") && s.p256dh && s.auth);
  totals.subs = subs.length;
  if (!subs.length && after === null) {
    return { skipped: true, reason: "no-subs", subs: 0, capped: 0, sent: 0, pruned: 0, named: 0, generic: 0, silenced: 0 };
  }
  // Generic copy for unlinked subs (D1): the server knows no done-state, so
  // the body names nothing. `JJ！` = 結界 initials, in-group shorthand —
  // and deliberately no clock time (the old MM:SS "02:30" read as 2:30 AM,
  // seen 2026-09-17).
  const genericBody = `JJ！`;
  // One batched lookup for the whole page, not one per subscriber: the per-sub
  // query was the other half of the 2026-12-03 subrequest blow-up.
  const linked = subs.filter((s) => s.linkSession && s.roster);
  const rosters = new Map(linked.map((s) => [s.linkSession as string, s.roster]));
  const cards = await resolveNamedCards(
    env, linked.map((s) => s.linkSession as string), rosters, now);
  const statuses = await mapLimit(subs, 20, async (sub) => {
    const card = (sub.linkSession ? cards.get(sub.linkSession) : null) ?? { kind: "generic" as const };
    if (card.kind === "silenced") {
      totals.silenced++;
      return { endpoint: sub.endpoint, status: 0 };
    }
    if (card.kind === "named") totals.named++;
    else totals.generic++;
    // Undecodable key: no send can ever succeed, so mark it undeliverable
    // (-2) rather than letting it fail here every hour for the lane's life.
    if (subscriptionKeysUnusable(sub.p256dh, sub.auth)) {
      return { endpoint: sub.endpoint, status: -2 };
    }
    // Deep-link fields ride TOP-LEVEL per the SW contract (sw-push.js:
    // "the push payload is { title, body, tag, url?, task?, chars?, slot? }")
    // — nested under `data` they never reach notification.data and every tap
    // focuses without flashing (seen 2026-09-17 on all server cards). `slot`
    // is the event hour (the same value the local fire stamps) so sw-push.js
    // can replace a same-slot card without re-alerting.
    const payload = {
      title: BARRIER_TITLE,
      body: card.kind === "named" && card.body ? card.body : genericBody,
      tag: HOURLY_TAG,
      url: "/",
      task: "barrier",
      slot,
      ...(card.kind === "named" && card.chars ? { chars: card.chars } : {}),
    };
    try {
      const r = await sendPush(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        env,
        jwtCache,
      );
      return { endpoint: sub.endpoint, status: r.status };
    } catch {
      return { endpoint: sub.endpoint, status: -1 };
    }
  });
  // Any 2xx counts as delivered: services answer 200/201/202, and a successful
  // send must advance `sent`, the stall guard and last_sent_at. The purple lane
  // was fixed in 2026-09-30 (bb1e4f1); the hourly lane kept the 201-only count
  // until 2026-12-03.
  //
  // The 201-only count was NOT the cause of the Apple rows sitting un-stamped
  // for six weeks. That was a wrong guess, disproved by the 22:00 run: the
  // worker live at the time still used `status === 201`, and all 15 Apple rows
  // stamped. The real cause is recorded in docs/operations.md §2a; do not
  // "fix" a future stale-stamp mystery by blaming this line.
  const sent = statuses.filter((s) => s.status >= 200 && s.status < 300).map((s) => s.endpoint);
  const dead = statuses
    .filter((s) => s.status === 404 || s.status === 410)
    .map((s) => s.endpoint);
  // -2 is undeliverable key material: never attempted, can never succeed, so
  // it is pruned with the dead endpoints instead of failing every hour. A
  // `silenced` row is status 0 and is deliberately NOT here: it was skipped
  // because the subscriber is caught up, and pruning that would be data loss.
  const unusable = statuses.filter((s) => s.status === -2).map((s) => s.endpoint);
  // A page that attempted nothing (every row silenced) must advance; before
  // this, such a page held the cursor to the cutoff.
  const attempted = statuses.filter((s) => s.status !== 0 && s.status !== -2).length;
  const stalled = attempted > 0 && sent.length === 0 && dead.length === 0;
  logStatuses("barrier", statuses);
  // Lane-scoped (shared helper below): a dead hourly endpoint must not
  // delete the purple row on the same endpoint, nor stamp its timestamp.
  await writeSendBatch(env, sent, [...dead, ...unusable], now, "hourly");
  totals.sent += sent.length;
  totals.pruned += dead.length + unusable.length;
  const lastListed = listed.rows.length
    ? textOf(listed.rows[listed.rows.length - 1][0])
    : after;
  const nextAfter = stalled ? after : lastListed;
  const done = !stalled && listed.rows.length < BARRIER_FANOUT_BATCH;
  await writeBarrierCursor(env, slot, nextAfter, done);
  // Housekeeping runs AFTER the cursor is durable, so a prune that fails or
  // times out can never re-send this page. Only on a finished hour: pruning
  // mid-window would shift the keyset out from under the next page.
  if (done) totals.pruned += await pruneStaleSubscriptions(env, "hourly", now);
  const cappedCount = done ? 0 : await laneSizeAfter(env, nextAfter);
  return {
    skipped: false,
    reason: done ? "fanned-out" : "paged",
    subs: totals.subs,
    capped: cappedCount,
    sent: totals.sent,
    pruned: totals.pruned,
    named: totals.named,
    generic: totals.generic,
    silenced: totals.silenced,
  };
}

/**
 * One per-minute tick. Both lanes share the invocation's 50-subrequest budget
 * (free plan), so at most one of them pages: a full barrier page (44 HTTP
 * subrequests) plus a purple page (30 sends) would throw and lose both. The
 * barrier has only three usable ticks before its cutoff, while the purple lane
 * has a 15-minute lead, so a barrier page owns the tick and purple resumes on
 * the next one — its cursor is untouched, so nobody is skipped, only delayed.
 *
 * Errors are returned rather than thrown so one lane's failure cannot stop the
 * other, and the caller logs them.
 */
export async function runMinuteTick(
  env: Env,
): Promise<{ barrier: FanoutReport | null; purple: PurpleFanoutReport | null; errors: string[] }> {
  const errors: string[] = [];
  let barrier: FanoutReport | null = null;
  try {
    barrier = await runBarrierFanout(env);
  } catch (e) {
    errors.push(`barrier: ${String(e)}`);
  }
  if (barrier && !barrier.skipped) return { barrier, purple: null, errors };
  let purple: PurpleFanoutReport | null = null;
  try {
    purple = await runPurpleFanout(env);
  } catch (e) {
    errors.push(`purple: ${String(e)}`);
  }
  return { barrier, purple, errors };
}

/**
 * A subscription whose key material cannot produce a P-256 point or a 16-byte
 * auth secret can never deliver, no matter how often it is retried. Checked
 * before sending so the fanout can prune it instead of re-attempting it every
 * hour forever (the 2026-12-03 gate found such a row retrying indefinitely).
 */
function subscriptionKeysUnusable(p256dh: string, auth: string): boolean {
  try {
    if (b64urlToBytes(p256dh).length !== 65) return true;
    return b64urlToBytes(auth).length !== 16;
  } catch {
    return true;
  }
}

/**
 * Temporary diagnostic (2026-12-03): the hourly lane discarded response status
 * numbers, so nobody could tell a dead Apple endpoint from a 200 that the old
 * 201-only count hid. One log line per fanout names each status and the count,
 * so a real send is evidence instead of a guess. Remove once the 12 stale
 * Apple rows are explained (see docs/operations.md § Stale subscriptions).
 */
function logStatuses(lane: string, statuses: { endpoint: string; status: number }[]): void {
  if (!statuses.length) return;
  const by = new Map<number, number>();
  for (const s of statuses) by.set(s.status, (by.get(s.status) ?? 0) + 1);
  const summary = [...by.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}x${v}`).join(" ");
  const odd = statuses.filter((s) => !(s.status >= 200 && s.status < 300) && s.status !== 404 && s.status !== 410);
  console.log(
    `push status ${lane}: ${summary}` +
      (odd.length ? ` | not-delivered: ${odd.slice(0, 8).map((s) => `${s.status}@${s.endpoint.slice(-10)}`).join(",")}` : ""),
  );
}

/**
 * Prune subscribers that can no longer act on a card — the "moved on" case,
 * not the "dead endpoint" case (404/410 handles that).
 *
 * Why age alone is unsafe: a subscriber who completed every character is
 * SILENCED, so we never send and `last_sent_at` freezes. Pruning on age would
 * delete a healthy, caught-up user. `link_session` separates the two:
 *
 *   - linked row: the session's `updated_at` is the liveness signal, because a
 *     game-state change rewrites the week bucket that `barrier` lives in. A
 *     session untouched for PUSH_STALE_MS is a user who stopped playing (or at
 *     least stopped syncing), so the card can never be acted on.
 *   - unlinked row: no game state exists to read, so the only signal is ours —
 *     the last time we actually delivered, falling back to `created_at` for a
 *     subscription that never received one.
 *
 * Silenced AND recently active (a linked row whose session is current) is kept:
 * that subscriber is caught up, not gone. Measured 2026-12-03: this keeps 25
 * rows on sessions active in the last 30 days while pruning 5; a plain
 * `last_sent_at` cutoff would have taken 8, including two users who opened the
 * app that same day.
 */
const PUSH_STALE_MS = 30 * 24 * 60 * 60 * 1000;

export async function pruneStaleSubscriptions(env: Env, lane: "hourly" | "purple", now: number): Promise<number> {
  const cutoff = now - PUSH_STALE_MS;
  try {
    // One round trip: DELETE and report the deleted endpoints in the same
    // pipeline step so the count is exact rather than a second query racing it.
    const [deleted] = await tursoPipeline(env, [
      {
        sql: `DELETE FROM push_subscriptions
              WHERE lane = ? AND COALESCE(last_sent_at, created_at) < ?
                AND (
                  link_session IS NULL
                  OR NOT EXISTS (
                    SELECT 1 FROM sessions s
                    WHERE s.id = push_subscriptions.link_session AND s.updated_at >= ?
                  )
                )
              RETURNING endpoint`,
        args: [lane, cutoff, cutoff],
      },
    ]);
    return deleted?.rows?.length ?? 0;
  } catch (e) {
    // Never let housekeeping break a fanout: an unpruned row costs one page
    // slot, while a throw here would lose the whole hour's cards.
    console.log(`prune stale ${lane} failed: ${String(e)}`);
    return 0;
  }
}

/** The hourly lane's page cursor; slot-scoped so each hour starts fresh. */
type BarrierCursor = { slot: number; after: string | null; done: boolean };
const BARRIER_CURSOR_KEY = "hourly:cursor";

async function readBarrierCursor(env: Env): Promise<BarrierCursor | null> {
  try {
    const raw = (await env.PURPLE.get(BARRIER_CURSOR_KEY, "json")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const d = raw as Record<string, unknown>;
    if (typeof d.slot !== "number" || !Number.isFinite(d.slot)) return null;
    return {
      slot: d.slot,
      after: typeof d.after === "string" ? d.after : null,
      done: d.done === true,
    };
  } catch {
    return null;
  }
}

async function writeBarrierCursor(env: Env, slot: number, after: string | null, done: boolean): Promise<void> {
  try {
    await env.PURPLE.put(BARRIER_CURSOR_KEY, JSON.stringify({ slot, after, done }));
  } catch (e) {
    // A lost cursor re-sends this page on the next tick; the card tag is the
    // same per slot, so a repeat replaces rather than re-alerts.
    console.log(`barrier cursor write failed: ${String(e)}`);
  }
}

/** How many hourly rows sit after this page's last endpoint, for the report. */
async function laneSizeAfter(env: Env, after: string | null): Promise<number> {
  try {
    const [counted] = await tursoPipeline(env, [
      {
        sql: "SELECT COUNT(*) FROM push_subscriptions WHERE lane = ? AND endpoint > ?",
        args: ["hourly", after ?? ""],
      },
    ]);
    const raw = counted?.rows?.[0]?.[0];
    const n = raw && raw.type === "integer" ? Number(raw.value) : NaN;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

// ---- Purple schedule feed (phase 2B) ----
//
// KV `purple:schedule` is the published doc
// {anchorMs, nextMs, windows: [{startMs, endMs}], updatedAt, updatedBy} — the
// anchor is the record (last recorded spawn), nextMs an optional forward
// correction (2026-10-14: corrections never move the record; see purpleHole),
// written by the dashboard (day one) or /admin (graduation), seeded once by
// hand. The client prefers it over its hardcoded timetable; an empty KV, a
// corrupt doc, or a KV failure all degrade to the hardcoded values with
// confidence "hardcoded" and updatedAt null — "unknown", never "no
// maintenance". parseScheduleDoc is the shared strict gate (one fat-fingered
// entry rejects the whole doc).

export type ScheduleResponse = {
  anchorMs: number;
  /** Recorded spawn before the anchor; null = derive from the anchor. */
  prevMs: number | null;
  /** Explicit next-spawn correction; null = derived from the anchor lattice. */
  nextMs: number | null;
  windows: MaintenanceWindow[];
  updatedAt: number | null;
  updatedBy: string | null;
  auto: boolean;
  confidence: "verified" | "hardcoded";
  sources: string[];
};

async function readSchedule(env: Env): Promise<ScheduleResponse> {
  try {
    const doc = parseScheduleDoc(await env.PURPLE.get("purple:schedule", "json"));
    if (doc) {
      return {
        anchorMs: doc.anchorMs,
        prevMs: doc.prevMs,
        nextMs: doc.nextMs,
        windows: doc.windows,
        updatedAt: doc.updatedAt,
        updatedBy: doc.updatedBy,
        auto: doc.auto,
        confidence: "verified",
        sources: ["kv:purple:schedule"],
      };
    }
  } catch (e) {
    console.log(`purple-schedule kv read failed: ${String(e)}`);
  }
  return {
    anchorMs: PURPLE_ANCHOR_MS,
    prevMs: null,
    nextMs: null,
    windows: MAINTENANCE_WINDOWS,
    updatedAt: null,
    updatedBy: null,
    auto: true,
    confidence: "hardcoded",
    sources: ["code"],
  };
}

const SCHEDULE_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=60",
};

// ---- Purple record log (KV `purple:history`, 2026-10-21) ----
const HISTORY_KEY = "purple:history";
const HISTORY_MAX_ENTRIES = 500;

/** null = the stored value is not a log (or the read failed): unknown, never "no records". */
async function readHistory(env: Env): Promise<PurpleHistoryEntry[] | null> {
  try {
    const entries = parseHistoryDoc(await env.PURPLE.get(HISTORY_KEY, "json"));
    if (entries) return entries;
    console.log("purple history: stored value is not {entries[]}");
  } catch (e) {
    console.log(`purple history read failed: ${String(e)}`);
  }
  return null;
}

async function appendHistoryBestEffort(env: Env, entries: PurpleHistoryEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const known = await readHistory(env);
  if (known === null) return;
  try {
    await env.PURPLE.put(
      HISTORY_KEY,
      JSON.stringify({ entries: [...known, ...entries].slice(-HISTORY_MAX_ENTRIES) })
    );
  } catch (e) {
    console.log(`purple history write failed: ${String(e)}`);
  }
}

// ---- Purple watcher (2x/day Bahamut poll → candidates, never truth) ----
//
// The official board is JS-rendered, but the Bahamut search endpoint serves
// the 8 maintenance posts pre-filtered and time-sorted to a bare GET — full
// first-post bodies inline, fixed-format 維護時間 lines a regex extracts
// (proven 2026-09-18: 8 mentions → 7 unique windows, 0.39ms parse, 25x
// inside the 10ms cron CPU budget). Public fan forum, facts only.
//
// Gotcha (proven same day): reposts are snapshots — 9/16 announced
// 06:00–08:30 but actually ended 09:00, and the repost still reads 08:30.
// So candidates are SCHEDULED windows (earliest-possible); the human
// confirmer checks the newest replies for 延長 bumps before promoting.
// CF-egress access (Bahamut blocking Cloudflare IPs) is the one unverified
// bit — first deploy proves it via the log lines below; on failure the
// watcher degrades to local script + dashboard paste, feed contract
// unchanged.

const BAHAMUT_SEARCH_URL =
  "https://forum.gamer.com.tw/search.php?bsn=32564&q=" +
  encodeURIComponent("維護公告") +
  "&field=title&firstFloorOnly=1&advancedSearch=1&subbsn=5&sortType=mtime";
const WATCH_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// One window per 維護時間 mention (120-char window past the mention —
// precise, no cross-post bleed): `2026年9月16日(三) 上午6時 ～ 上午8時30分`.
// ampm prefixes are optional on either half (missing inherits the other,
// both missing means 上午); end <= start rolls to the next day.
const MAINT_RE =
  /(\d{4})年(\d{1,2})月(\d{1,2})日[^上中下\d]{0,20}(上午|下午|中午)?(\d{1,2})時(?:(\d{1,2})分)?\s*[～~\-–—至]\s*(上午|下午|中午)?(\d{1,2})時(?:(\d{1,2})分)?/;

function maintHour(ampm: string | undefined, inherit: string | undefined, h: number): number {
  const ap = ampm ?? inherit ?? "上午";
  if (ap === "下午") return h < 12 ? h + 12 : h;
  if (ap === "上午") return h === 12 ? 0 : h;
  return 12; // 中午
}

export function parseMaintWindows(html: string): MaintenanceWindow[] {
  const out: MaintenanceWindow[] = [];
  for (let i = html.indexOf("維護時間"); i !== -1; i = html.indexOf("維護時間", i + 4)) {
    const m = MAINT_RE.exec(html.slice(i, i + 120));
    if (!m) continue;
    const [, Y, Mo, D, ap1, h1, mi1, ap2, h2, mi2] = m;
    const y = +Y;
    const mo = +Mo;
    const d = +D;
    const start = Date.UTC(y, mo - 1, d, maintHour(ap1, ap2, +h1) - 8, +(mi1 ?? 0));
    let end = Date.UTC(y, mo - 1, d, maintHour(ap2, ap1, +h2) - 8, +(mi2 ?? 0));
    if (end <= start) end += 24 * 3600 * 1000; // overnight tail
    if (start < end) out.push({ startMs: start, endMs: end });
  }
  const seen = new Set<string>();
  return out.filter((w) => {
    const k = `${w.startMs}-${w.endMs}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---- mmd-tw public schedule (v1) ----
//
// `GET https://mmd-tw.com/api/v1/abyss/schedule` is a documented, versioned
// public endpoint (CORS `*`, `no-store`, no API key, no query parameters). It is
// the first source that publishes a spawn BEFORE it happens with a per-entry
// `isPrediction`: `false` means their probe confirmed it, `true` is their
// 36h15m extrapolation. That matters because a maintenance window re-phases the
// cycle, so the lattice alone cannot be trusted across one.
//
// What it may write: an exact future `opensAt` becomes the forward ray
// (`nextMs`), never the record — the record is a past spawn, so a future one
// would render a 已過 row for something that has not happened. A confirmed
// window that has already opened becomes the record with the old one as
// `prevMs`. Predictions are only used as the next value when no confirmed
// window is ahead.
//
// Strict on every field: the endpoint is versioned and gates its own schema, so
// anything unexpected means "do not publish" rather than "guess".

const MMD_SCHEDULE_URL = "https://mmd-tw.com/api/v1/abyss/schedule";
const MMD_UA = "mabiroutine-worker/0.1 (personal, low-volume)";
const MMD_MIN_GAP_MS = 30_000;
const MMD_STALE_MS = 6 * 3600_000;
const PURPLE_WINDOW_MS = 9e5;
const PURPLE_PERIOD_MS = 2175 * 60_000;
// A correction is a fact with a shelf life. If the source stops confirming, the
// stored `nextMs` would otherwise be stepped by 36h15m forever from a spawn that
// may no longer describe the cycle — after a maintenance re-phase it is simply
// wrong. Past this age the worker drops the correction and the app falls back to
// the record lattice, which is what it would have shown without a source.
const MMD_CORRECTION_TTL_MS = PURPLE_PERIOD_MS + 4 * 3600_000;

type MmdWindow = { opens: number; closes: number; confirmed: boolean };
type MmdSchedule = { status: string; readAt: number; windows: MmdWindow[]; confirmed: MmdWindow[] };

export function parseMmdSchedule(raw: unknown, now: number): MmdSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const doc = raw as Record<string, unknown>;
  if (doc.schemaVersion !== 1) return null;
  const status = typeof doc.status === "string" ? doc.status : "";
  if (!["open", "waiting", "maintenance", "unconfigured"].includes(status)) return null;
  const readAt = Date.parse(String(doc.dataReadAt ?? ""));
  if (!Number.isFinite(readAt) || now - readAt > MMD_STALE_MS) return null;
  if (!Array.isArray(doc.upcoming)) return null;
  const windows: MmdWindow[] = [];
  for (const entry of doc.upcoming) {
    if (!entry || typeof entry !== "object") return null;
    const e = entry as Record<string, unknown>;
    const opens = Date.parse(String(e.opensAt ?? ""));
    const closes = Date.parse(String(e.closesAt ?? ""));
    if (!Number.isFinite(opens) || !Number.isFinite(closes)) return null;
    if (closes - opens !== PURPLE_WINDOW_MS) return null;
    if (typeof e.isPrediction !== "boolean") return null;
    windows.push({ opens, closes, confirmed: e.isPrediction === false });
  }
  windows.sort((a, b) => a.opens - b.opens);
  return { status, readAt, windows, confirmed: windows.filter((w) => w.confirmed) };
}

const MMD_KEY = "purple:mmd";

type MmdState = {
  fetchedAt: number;
  sourceUpdatedAt: number;
  /** When the source last confirmed the correction the feed currently carries. */
  confirmedAt?: number;
};

async function readMmdState(env: Env): Promise<MmdState | null> {
  try {
    const v = (await env.PURPLE.get(MMD_KEY, "json")) as unknown;
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    if (typeof o.fetchedAt !== "number" || typeof o.sourceUpdatedAt !== "number") return null;
    return {
      fetchedAt: o.fetchedAt,
      sourceUpdatedAt: o.sourceUpdatedAt,
      confirmedAt: typeof o.confirmedAt === "number" ? o.confirmedAt : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * Drop a forward correction the source has stopped confirming.
 *
 * The app steps a non-null `nextMs` by 36h15m forever and never consults the
 * record while it is set, so a correction that stops being refreshed keeps
 * predicting from a day that maintenance may have re-phased. Clearing it hands
 * the app back to the record lattice. Returns whether it cleared anything.
 */
export async function expireMmdCorrection(
  env: Env,
  feed: { anchorMs: number; prevMs: number | null; nextMs: number | null; windows: MaintenanceWindow[]; updatedAt: number | null; updatedBy: string | null; auto: boolean; confidence: "verified" | "hardcoded" },
  now: number
): Promise<boolean> {
  if (feed.nextMs === null || !feed.auto) return false;
  const state = await readMmdState(env);
  // A correction this worker did not write (a hand publish) is not ours to age.
  if (!state || state.confirmedAt === undefined) return false;
  if (now - state.confirmedAt <= MMD_CORRECTION_TTL_MS) return false;
  const doc = parseScheduleDoc({
    anchorMs: feed.anchorMs,
    prevMs: feed.prevMs,
    nextMs: null,
    windows: feed.windows,
    updatedAt: now,
    updatedBy: "mmd-expired",
    auto: true,
  });
  if (!doc) return false;
  await env.PURPLE.put("purple:schedule", JSON.stringify(doc));
  await appendHistoryBestEffort(env, scheduleHistoryEntries(feed, doc));
  return true;
}

/**
 * The feed change this payload implies, or null when nothing should move.
 * Pure so the gate can pin it without KV or the network.
 */
export function planFromMmd(
  schedule: MmdSchedule,
  feed: { anchorMs: number; prevMs: number | null; nextMs: number | null },
  now: number,
  confirmedNext: number | null = null
): { anchorMs: number; prevMs: number | null; nextMs: number | null } | null {
  if (schedule.status !== "open" && schedule.status !== "waiting") return null;
  if (schedule.windows.length === 0) return null;
  if (!(feed.anchorMs > 0)) return null;

  const started = schedule.confirmed
    .filter((w) => w.opens <= now)
    .sort((a, b) => a.opens - b.opens)
    .pop();
  // A confirmed next the worker published can fall out of mmd's `upcoming`
  // list between polls: the 2026-12-04 02:44 window was confirmed at 02:30 and
  // gone by 03:00 (mmd lists only the open and future windows). Promote it to
  // the record when its confirmation clock names it. A passed *prediction* is
  // not evidence and is never recorded.
  const passedOwn =
    feed.nextMs !== null && feed.nextMs <= now && feed.nextMs > feed.anchorMs &&
    confirmedNext === feed.nextMs
      ? feed.nextMs
      : null;
  const recordOpens = [started?.opens ?? null, passedOwn]
    .filter((v): v is number => v !== null && v > feed.anchorMs)
    .reduce<number | null>((best, v) => (best === null || v > best ? v : best), null);
  const after = recordOpens ?? feed.anchorMs;

  const ahead = schedule.windows.filter((w) => w.opens > after);
  const exact = ahead.find((w) => w.confirmed) ?? ahead[0];
  const nextMs = exact ? exact.opens : null;

  if (recordOpens === null && nextMs === feed.nextMs) return null;
  if (recordOpens !== null && recordOpens === feed.anchorMs && nextMs === feed.nextMs) return null;
  return {
    anchorMs: recordOpens ?? feed.anchorMs,
    prevMs: recordOpens === null ? feed.prevMs : feed.anchorMs,
    nextMs,
  };
}

export async function runMmdSync(env: Env): Promise<{ written: boolean; reason: string }> {
  const now = Date.now();
  try {
    return await syncMmd(env, now);
  } finally {
    const feed = await readSchedule(env);
    if (await expireMmdCorrection(env, feed, Date.now())) {
      console.log("mmd correction expired; the record lattice is in charge again");
    }
  }
}

async function syncMmd(env: Env, now: number): Promise<{ written: boolean; reason: string }> {
  const state = await readMmdState(env);
  if (state && now - state.fetchedAt < MMD_MIN_GAP_MS) {
    return { written: false, reason: "polled less than 30 s ago" };
  }
  const res = await fetch(MMD_SCHEDULE_URL, {
    headers: { "User-Agent": MMD_UA, "Cache-Control": "no-store" },
  });
  if (!res.ok) throw new Error(`mmd ${res.status}`);
  const raw = (await res.json()) as unknown;
  const schedule = parseMmdSchedule(raw, now);
  if (!schedule) {
    await env.PURPLE.put(MMD_KEY, JSON.stringify({ fetchedAt: now, bad: true }));
    return { written: false, reason: "payload did not match the v1 contract" };
  }
  const sourceUpdatedAt = Date.parse(String((raw as Record<string, unknown>).sourceUpdatedAt ?? ""));
  const previous = await readMmdState(env);
  const stampState = (confirmedAt: number | undefined) =>
    env.PURPLE.put(MMD_KEY, JSON.stringify({
      fetchedAt: now,
      sourceUpdatedAt: Number.isFinite(sourceUpdatedAt) ? sourceUpdatedAt : now,
      confirmedAt,
      status: schedule.status,
      readAt: schedule.readAt,
      upcoming: schedule.windows,
    }));
  await stampState(previous?.confirmedAt);

  const current = await readSchedule(env);
  if (!current.auto) return { written: false, reason: "the doc is locked (auto=false)" };
  const change = planFromMmd(schedule, current, now, previous?.confirmedAt ?? null);
  if (!change) {
    // Nothing to write, but the source still confirms the correction the feed
    // carries, so its clock restarts and it does not expire behind our back.
    if (current.nextMs !== null) await stampState(current.nextMs);
    return { written: false, reason: "nothing newer than the feed" };
  }

  const doc = parseScheduleDoc({
    anchorMs: change.anchorMs,
    prevMs: change.prevMs,
    nextMs: change.nextMs,
    windows: current.windows,
    updatedAt: now,
    updatedBy: "mmd",
    auto: true,
  });
  if (!doc) return { written: false, reason: "the planned doc failed the publish gate" };
  await env.PURPLE.put("purple:schedule", JSON.stringify(doc));
  await appendHistoryBestEffort(env, scheduleHistoryEntries(current, doc));
  // Only a confirmed window is a fact worth dating; a prediction may move.
  const confirmedNext = change.nextMs !== null &&
    schedule.confirmed.some((w) => w.opens === change.nextMs);
  await stampState(confirmedNext ? change.nextMs : previous?.confirmedAt);
  return { written: true, reason: "published" };
}

export async function runPurpleWatch(env: Env): Promise<{ windows: number; applied: boolean }> {
  const res = await fetch(BAHAMUT_SEARCH_URL, { headers: { "User-Agent": WATCH_UA } });
  if (!res.ok) throw new Error(`bahamut ${res.status}`);
  const windows = parseMaintWindows(await res.text());
  const now = Date.now();
  await env.PURPLE.put(
    "purple:candidates",
    JSON.stringify({ windows, observedAt: now, sources: [BAHAMUT_SEARCH_URL] })
  );
  // Auto-apply with per-window overrides (decided 2026-09-18): unlocked docs
  // take the resolved windows — candidates base, overrides on top. Empty
  // candidates never wipe verified (parse failure degrades to last good);
  // a locked doc is left alone until resumed.
  let applied = false;
  if (windows.length > 0) {
    const current = await readSchedule(env);
    if (current.auto) {
      const resolved = await resolveAndStore(env, current.anchorMs, current.nextMs, current.prevMs, windows, now, "watcher");
      applied = resolved;
    }
  }
  return { windows: windows.length, applied };
}

// ---- Per-window overrides (admin surgery on auto output) ----
//
// KV `purple:overrides`: {overrides: [{startMs, endMs}], tombstones:
// [{startMs, endMs}], updatedAt, updatedBy}. An override sharing a
// candidate's startMs REPLACES it (extensions keep the announced start, so
// the correction tracks re-parses); overrides matching nothing are
// additions; a tombstone sharing a startMs suppresses both. Tombstones
// carry the suppressed window's end so they expire like anything else.

export type PurpleOverrides = {
  overrides: MaintenanceWindow[];
  tombstones: MaintenanceWindow[];
  updatedAt: number | null;
  updatedBy: string | null;
};

const EMPTY_OVERRIDES: PurpleOverrides = {
  overrides: [],
  tombstones: [],
  updatedAt: null,
  updatedBy: null,
};

async function readOverrides(env: Env): Promise<PurpleOverrides> {
  try {
    const raw = (await env.PURPLE.get("purple:overrides", "json")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY_OVERRIDES;
    const d = raw as Record<string, unknown>;
    const overrides = validWindowsList(d.overrides ?? []);
    const tombstones = validWindowsList(d.tombstones ?? []);
    // Corrupt lists read as empty (never half-apply); a corrupt envelope
    // reads as absent. Either way the candidates flow through unresolved.
    if (!overrides || !tombstones) return EMPTY_OVERRIDES;
    return {
      overrides,
      tombstones,
      updatedAt: typeof d.updatedAt === "number" && Number.isFinite(d.updatedAt) ? d.updatedAt : null,
      updatedBy: typeof d.updatedBy === "string" ? d.updatedBy.slice(0, 32) : null,
    };
  } catch {
    return EMPTY_OVERRIDES;
  }
}

async function storeOverrides(
  env: Env,
  overrides: MaintenanceWindow[],
  tombstones: MaintenanceWindow[],
  updatedBy: string
): Promise<void> {
  await env.PURPLE.put(
    "purple:overrides",
    JSON.stringify({ overrides, tombstones, updatedAt: Date.now(), updatedBy })
  );
}

/**
 * Resolve candidates against override records, then normalize. Exported
 * for probes (the re-parse tracking and tombstone precedence are the
 * load-bearing semantics here).
 */
export function resolveWindows(
  candidates: MaintenanceWindow[],
  overrides: MaintenanceWindow[],
  tombstones: MaintenanceWindow[]
): MaintenanceWindow[] {
  const tombed = new Set(tombstones.map((t) => t.startMs));
  const overByStart = new Map(overrides.map((o) => [o.startMs, o]));
  const out: MaintenanceWindow[] = [];
  const seen = new Set<number>();
  const take = (w: MaintenanceWindow) => {
    if (seen.has(w.startMs)) return;
    seen.add(w.startMs);
    out.push({ startMs: w.startMs, endMs: w.endMs });
  };
  for (const c of candidates) {
    if (tombed.has(c.startMs)) continue;
    take(overByStart.get(c.startMs) ?? c);
  }
  for (const o of overrides) take(o); // additions (matched ones are seen)
  return normalizeWindows(out);
}

/**
 * Override-record hygiene: drop records entirely in the past (endMs < now)
 * that no current candidate references — the correction already served.
 * Records still observed stay (the candidate still needs correcting);
 * future records stay. Tombstones expire by the suppressed window's end.
 *
 * Deliberately NOT pruned: spent CANDIDATE windows. They are the watcher's
 * history and no longer shape anything — windows are suppression-only since
 * the pause model was dropped (2026-10-07), so pruning one cannot move a
 * prediction. Kept for the admin view.
 */
export function pruneOverrideRecords(
  ov: PurpleOverrides,
  candidates: MaintenanceWindow[],
  now: number
): PurpleOverrides {
  const observed = new Set(candidates.map((c) => c.startMs));
  const live = (w: MaintenanceWindow) => w.endMs >= now || observed.has(w.startMs);
  return { ...ov, overrides: ov.overrides.filter(live), tombstones: ov.tombstones.filter(live) };
}

function overridesEqual(a: PurpleOverrides, b: PurpleOverrides): boolean {
  return (
    JSON.stringify(a.overrides) === JSON.stringify(b.overrides) &&
    JSON.stringify(a.tombstones) === JSON.stringify(b.tombstones)
  );
}

/**
 * One resolve round: read records, prune the dead ones (persisted back when
 * changed), resolve against candidates, write verified. Shared by the
 * watcher, the overrides save, and resume-auto — one code path, three
 * triggers. Returns whether verified was written.
 */
async function resolveAndStore(
  env: Env,
  anchorMs: number,
  nextMs: number | null,
  prevMs: number | null,
  candidates: MaintenanceWindow[],
  now: number,
  by: string
): Promise<boolean> {
  const raw = await readOverrides(env);
  const ov = pruneOverrideRecords(raw, candidates, now);
  if (!overridesEqual(raw, ov)) {
    await storeOverrides(env, ov.overrides, ov.tombstones, ov.updatedBy ?? by);
  }
  const doc = parseScheduleDoc({
    anchorMs,
    prevMs,
    nextMs,
    windows: resolveWindows(candidates, ov.overrides, ov.tombstones),
    updatedAt: now,
    updatedBy: by,
    auto: true,
  });
  if (!doc) return false;
  await env.PURPLE.put("purple:schedule", JSON.stringify(doc));
  return true;
}

// ---- /admin (graduation editor over the same KV docs) ----
//
// One screen, three blocks: current verified values, watcher candidates,
// and a promote button. Auth: ADMIN_SECRET bearer per API call (kept in
// sessionStorage, re-entered once per session); comparison via
// timingSafeEqual with a length check first (the mismatch throws, and a
// throw-vs-false oracle leaks the length). No rate limiting (single form,
// nuisance-grade asset); rotation is a secret put + re-login, no code.
// The worker never auto-publishes truth: candidates stay candidates until
// a promote/publish stamps updatedBy "admin".

function adminAuthed(req: Request, env: Env): boolean {
  const secret = env.ADMIN_SECRET;
  if (!secret) return false;
  const h = req.headers.get("Authorization");
  if (!h || !h.startsWith("Bearer ")) return false;
  const got = h.slice("Bearer ".length);
  if (got.length !== secret.length) return false;
  try {
    const te = new TextEncoder();
    return crypto.subtle.timingSafeEqual(te.encode(got), te.encode(secret)) as unknown as boolean;
  } catch {
    return false;
  }
}

async function readCandidates(env: Env): Promise<{
  windows: MaintenanceWindow[];
  observedAt: number | null;
  sources: string[];
} | null> {
  try {
    const raw = (await env.PURPLE.get("purple:candidates", "json")) as {
      windows?: unknown;
      observedAt?: unknown;
      sources?: unknown;
    } | null;
    if (!raw || !Array.isArray(raw.windows)) return null;
    const windows = raw.windows.filter(
      (w): w is MaintenanceWindow =>
        !!w &&
        typeof w === "object" &&
        typeof (w as { startMs?: unknown }).startMs === "number" &&
        typeof (w as { endMs?: unknown }).endMs === "number" &&
        Number.isFinite((w as { startMs: number }).startMs) &&
        Number.isFinite((w as { endMs: number }).endMs) &&
        (w as { startMs: number }).startMs < (w as { endMs: number }).endMs
    );
    return {
      windows,
      observedAt: typeof raw.observedAt === "number" ? raw.observedAt : null,
      sources: Array.isArray(raw.sources)
        ? raw.sources.filter((s): s is string => typeof s === "string").slice(0, 8)
        : [],
    };
  } catch {
    return null;
  }
}

// Inputs are native datetime-local only (zero dependencies). Values are
// TAIPEI wall time (the maintainer reads announcements in Taipei) — parsed
// back through the same UTC+8 shift as taipeiWall, never the browser zone.
// Styling is hand CSS in a shadcn-like register (zinc palette, cards, ring
// focus, dark-mode aware): a React/shadcn build can't run inside a
// worker-served page without a static-asset pipeline, which is
// disproportionate for one maintainer form.
const ADMIN_HTML = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>紫洞排程管理</title>
<style>
:root{--bg:#fafafa;--card:#fff;--border:#e4e4e7;--text:#18181b;--muted:#71717a;--primary:#18181b;--primary-fg:#fafafa;--danger:#dc2626;--ok:#15803d;--radius:.5rem;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#09090b;--card:#18181b;--border:#27272a;--text:#fafafa;--muted:#a1a1aa;--primary:#fafafa;--primary-fg:#18181b;--danger:#f87171;--ok:#4ade80;color-scheme:dark}}
*{box-sizing:border-box}body{font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);margin:0;padding:1.5rem 1rem 4rem}
.wrap{max-width:36rem;margin:0 auto}h1{font-size:1.25rem;margin:0 0 .25rem}.sub{color:var(--muted);font-size:.85rem;margin:0 0 1.25rem}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:1rem 1.1rem;margin-bottom:1rem;box-shadow:0 1px 2px rgb(0 0 0/.04)}
.card h2{font-size:.95rem;margin:0 0 .75rem}label.lbl{display:block;font-size:.8rem;color:var(--muted);margin:.5rem 0 .25rem}
input[type=datetime-local],input[type=password]{width:100%;font-size:1rem;padding:.5rem .6rem;border:1px solid var(--border);border-radius:var(--radius);background:var(--card);color:var(--text)}
input:focus{outline:2px solid var(--primary);outline-offset:1px}
button{font-size:.9rem;font-weight:500;padding:.55rem 1rem;border-radius:var(--radius);border:1px solid var(--border);background:var(--card);color:var(--text);cursor:pointer}
button:hover{border-color:var(--muted)}button.primary{background:var(--primary);color:var(--primary-fg);border-color:var(--primary)}
button.danger{background:var(--danger);color:#fff;border-color:var(--danger)}
button:disabled{opacity:.5;cursor:default}.btnrow{display:flex;gap:.5rem;margin-top:.9rem;flex-wrap:wrap}
button.mini{padding:.35rem .65rem;font-size:.8rem}
.win{border:1px solid var(--border);border-radius:var(--radius);padding:.7rem;margin-bottom:.6rem}
.win .grid{display:grid;grid-template-columns:1fr 1fr auto;gap:.5rem;align-items:end}
@media (max-width:26rem){.win .grid{grid-template-columns:1fr}.win .del{justify-self:end}}
.preview{font-size:.8rem;color:var(--muted);margin-top:.4rem}.preview b{color:var(--text);font-weight:600}
.cand{border:1px solid var(--border);border-left:3px solid #8b5cf6;border-radius:var(--radius);padding:.6rem .8rem;margin-bottom:.5rem}
.cand .range{font-weight:600}.cand .meta,.foot{font-size:.8rem;color:var(--muted);margin-top:.35rem}
ol.steps{margin:.2rem 0 .6rem;padding-left:1.3rem}ol.steps li{font-size:.88rem;margin-bottom:.45rem}
#msg{border-radius:var(--radius);padding:.7rem .9rem;font-size:.9rem;min-height:2.6rem;background:var(--bg);border:1px solid var(--border)}
#msg.ok{border-color:var(--ok);color:var(--ok)}#msg.err{border-color:var(--danger);color:var(--danger)}
.empty{color:var(--muted);font-size:.9rem}
details{margin-top:.8rem}summary{cursor:pointer;font-size:.85rem;color:var(--muted)}
</style>
</head><body><div class="wrap">
<h1>紫洞排程管理</h1>
<p class="sub">時間一律是台北牆鐘。發佈即全站生效，請先對過公告。</p>
<section class="card"><h2>使用說明（第一次請讀完）</h2>
<ol class="steps">
<li><b>對答案</b>：「監看候選」是機器人從巴哈公告抓的。逐條對到巴哈搜尋頁（日期、上午下午、分鐘都要對），並看該篇最新留言有沒有「延長」——有就以留言的時間為準。</li>
<li><b>修答案</b>：候選有錯 → 按那條的「修正」改對，或按「忽略」丟掉它；公告上有但候選沒有 → 在「手動覆寫」按「＋ 覆寫」自己加一條。改完按「儲存覆寫」。</li>
<li><b>發佈</b>：候選全部正確 → 按「採用候選」。自己動手改過 → 按「發佈」（發佈後自動更新會鎖定，監看只寫候選不再覆蓋；想恢復按「恢復自動更新」）。</li>
</ol>
<p class="foot">不確定的時候不要按發佈——維持現狀比發佈錯誤好，玩家看到錯的時間會白跑一趟。</p></section>
<div id="login" class="card"><h2>登入</h2><label class="lbl" for="secret">ADMIN_SECRET（只留在此分頁）</label><input id="secret" type="password" autocomplete="off"><div class="btnrow"><button id="loginBtn" class="primary">登入</button></div></div>
<div id="ed" hidden>
<section class="card"><h2>監看候選</h2>
<p class="foot">機器人每 12 小時抓一次巴哈「維護公告」搜尋結果。只採用跟官方公告一字不差的；例行維修通常是週三早上 6 點開始——長得不像的先不要採用，來問。</p>
<div id="cands"><p class="empty">載入中…</p></div>
<div class="btnrow"><button id="promo">採用候選 → 發佈</button></div>
</section>
<section class="card"><h2>手動覆寫</h2>
<p class="foot">覆寫以開始時間對上候選（只改結束時間也行）；對不上的成為新增；忽略的候選不再出現，結束時間只決定何時自動清理。儲存後即時生效（未鎖定時）。覆寫只影響你改的那一條，其他照常自動更新。</p>
<div id="ovr"></div>
<div class="btnrow"><button id="addOvr">＋ 覆寫</button></div>
<h2 style="margin-top:1rem">忽略</h2><div id="tmb"></div>
<div class="btnrow"><button id="saveOvr" class="primary">儲存覆寫</button></div>
</section>
<section class="card"><h2>已發佈（唯讀預覽）</h2>
<p class="foot">這就是玩家現在看到的時刻表。錨點＝上次親眼看到紫洞出沒的時間（時間由錨點推算，跨接縫的「前一筆」可另外補上）；「下次」是手動覆寫，只換算下一次與其後，不動錨點；維護窗＝遊戲維修的時段（只影響要不要發通知，不用來算時間）。日常修正請用上面的候選和覆寫——這裡很少需要動。</p>
<div id="autoLine" class="preview"></div>
<div id="pubView"></div>
<details><summary>手動修改全部（很少用到）</summary>
<p class="foot">這裡的發佈會一次換掉全部已發佈內容，並且鎖定自動更新（之後監看只寫候選）。確定整份都要自己寫才用；改一兩條請用手動覆寫。</p>
<label class="lbl" for="anchor">錨點（觀測到的出沒時刻）</label><input id="anchor" type="datetime-local" step="1"><div id="anchorPrev" class="preview"></div>
<label class="lbl" for="next">下次出沒（留空＝照錨點推算）</label><input id="next" type="datetime-local" step="1"><div id="nextPrev" class="preview"></div>
<label class="lbl" for="prior">前一筆出沒（留空＝照錨點回推）</label><input id="prior" type="datetime-local" step="1"><div id="priorPrev" class="preview"></div>
<label class="lbl"><input id="discard" type="checkbox"> 放棄已過且確認沒發生的覆寫（略過保護）</label>
<div id="wins"></div>
<div class="btnrow"><button id="addWin">＋ 維護窗</button><button id="pub" class="primary">發佈</button></div>
<div class="btnrow"><button id="resumeAuto" hidden>恢復自動更新</button></div>
</details></section>
<section class="card"><h2>狀態</h2><div id="msg">尚未載入。</div>
<div class="btnrow"><button id="logout">登出</button></div>
</section>
</div>
<script>
const $=id=>document.getElementById(id);
function say(t,cls){const m=$("msg");m.textContent=t;m.className=cls||"";}
const auth=()=>({Authorization:"Bearer "+(sessionStorage.getItem("ADMIN")||"")});
// Second-precision on purpose (2026-10-14): the schedule's record and
// correction carry seconds, and a minute-truncated round trip would move the
// record and trip the supersede guard on an untouched republish.
function msToInput(ms){const p=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(ms));const g=t=>(p.find(x=>x.type===t)||{}).value||"";return g("year")+"-"+g("month")+"-"+g("day")+"T"+g("hour")+":"+g("minute")+":"+g("second");}
function inputToMs(s){const m=/^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2}))?$/.exec(s||"");if(!m)return NaN;return Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]-8,+m[5],+(m[6]||0));}
function fmtSec(ms){return fmt(ms)+":"+String(new Date(ms+8*3600e3).getUTCSeconds()).padStart(2,"0");}
function fmt(ms){return new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(new Date(ms));}
function prevText(s,e){if(!Number.isFinite(s))return "錨點未填。";return "台北 "+fmt(s)+(e===undefined?"":(Number.isFinite(e)?" ～ "+fmt(e):" ～ （結束未填）"));}
function paintPreview(row){const s=inputToMs(row.querySelector(".ws").value),e=inputToMs(row.querySelector(".we").value);row.querySelector(".preview").innerHTML="台北 <b>"+(Number.isFinite(s)?fmt(s):"？")+"</b> ～ <b>"+(Number.isFinite(e)?fmt(e):"？")+"</b>";}
function winRow(s,e){const d=document.createElement("div");d.className="win";const g=document.createElement("div");g.className="grid";g.innerHTML='<div><label class="lbl">開始</label><input type="datetime-local" class="ws"></div><div><label class="lbl">結束</label><input type="datetime-local" class="we"></div><div><button class="del">刪</button></div>';const pv=document.createElement("div");pv.className="preview";d.appendChild(g);d.appendChild(pv);if(s)g.querySelector(".ws").value=msToInput(s);if(e)g.querySelector(".we").value=msToInput(e);const paint=()=>{const a=inputToMs(g.querySelector(".ws").value),b=inputToMs(g.querySelector(".we").value);pv.innerHTML="台北 <b>"+(Number.isFinite(a)?fmt(a):"？")+"</b> ～ <b>"+(Number.isFinite(b)?fmt(b):"？")+"</b>";};g.querySelector(".ws").oninput=paint;g.querySelector(".we").oninput=paint;g.querySelector(".del").onclick=()=>d.remove();paint();return d;}
function paintAnchor(){const a=inputToMs($("anchor").value);$("anchorPrev").textContent=Number.isFinite(a)?"台北 "+fmtSec(a):"錨點未填。";}
function paintNext(){const n=inputToMs($("next").value);$("nextPrev").textContent=Number.isFinite(n)?"台北 "+fmtSec(n):"未設定（照錨點推算）";}
function paintPrev(){const p=inputToMs($("prior").value);$("priorPrev").textContent=Number.isFinite(p)?"台北 "+fmtSec(p):"未設定（照錨點回推）";}
async function load(){const r=await fetch("/admin/api/state",{headers:auth()});if(r.status===401){say("登入失效，請重新登入。","err");return;}const st=await r.json();$("anchor").value=msToInput(st.verified.anchorMs);paintAnchor();$("next").value=st.verified.nextMs?msToInput(st.verified.nextMs):"";paintNext();$("prior").value=st.verified.prevMs?msToInput(st.verified.prevMs):"";paintPrev();$("discard").checked=false;$("wins").innerHTML="";for(const w of st.verified.windows)$("wins").appendChild(winRow(w.startMs,w.endMs));say("已發佈：更新於 "+(st.verified.updatedAt?fmt(st.verified.updatedAt):"（未曾）")+"（"+(st.verified.confidence||"verified")+"）","ok");const pv=$("pubView");pv.innerHTML="";const pa=document.createElement("div");pa.className="preview";pa.innerHTML="錨點 <b>"+fmtSec(st.verified.anchorMs)+"</b>";pv.appendChild(pa);if(st.verified.prevMs){const pp=document.createElement("div");pp.className="preview";pp.innerHTML="前一筆 <b>"+fmtSec(st.verified.prevMs)+"</b>";pv.appendChild(pp);}if(st.verified.nextMs){const pn=document.createElement("div");pn.className="preview";pn.innerHTML="下次 <b>"+fmtSec(st.verified.nextMs)+"</b>（覆寫）";pv.appendChild(pn);}for(const w of st.verified.windows){const pr=document.createElement("div");pr.className="preview";pr.innerHTML="維護 <b>"+fmt(w.startMs)+"</b> ～ <b>"+fmt(w.endMs)+"</b>";pv.appendChild(pr);}if(!st.verified.windows.length){const pr=document.createElement("div");pr.className="preview";pr.textContent="無維護窗。";pv.appendChild(pr);}const locked=st.verified.auto===false;$("autoLine").textContent=locked?"手動鎖定中：監看只寫候選，不覆蓋已發佈。":"自動更新中：監看有新結果會直接採用。";$("resumeAuto").hidden=!locked;const ov=st.overrides||{overrides:[],tombstones:[]};$("ovr").innerHTML="";for(const w of (ov.overrides||[]))$("ovr").appendChild(winRow(w.startMs,w.endMs));$("tmb").innerHTML="";for(const w of (ov.tombstones||[]))$("tmb").appendChild(winRow(w.startMs,w.endMs));const c=$("cands");c.innerHTML="";if(!st.candidates||!st.candidates.windows.length){c.innerHTML='<p class="empty">無候選。</p>';return;}const h=document.createElement("p");h.className="foot";h.textContent=st.candidates.windows.length+" 個候選（觀測於 "+(st.candidates.observedAt?fmt(st.candidates.observedAt):"？")+"）——採用前請逐條對過公告：";c.appendChild(h);for(const w of st.candidates.windows){const d=document.createElement("div");d.className="cand";const t=document.createElement("div");t.className="range";t.textContent=fmt(w.startMs)+" ～ "+fmt(w.endMs);d.appendChild(t);const acts=document.createElement("div");acts.className="btnrow";const fix=document.createElement("button");fix.className="mini";fix.textContent="修正";fix.onclick=()=>{const r=winRow(w.startMs,w.endMs);$("ovr").appendChild(r);r.scrollIntoView({block:"nearest"});};const ign=document.createElement("button");ign.className="mini";ign.textContent="忽略";ign.onclick=()=>{$("tmb").appendChild(winRow(w.startMs,w.endMs));};acts.appendChild(fix);acts.appendChild(ign);d.appendChild(acts);c.appendChild(d);}}
$("anchor").oninput=paintAnchor;
$("next").oninput=paintNext;
$("prior").oninput=paintPrev;
$("loginBtn").onclick=async()=>{const s=$("secret").value;if(!s){say("請輸入密碼。","err");return;}const r=await fetch("/admin/api/verify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({secret:s})});if(!r.ok){say("密碼錯誤。","err");return;}sessionStorage.setItem("ADMIN",s);$("login").style.display="none";$("ed").hidden=false;$("secret").value="";say("登入成功，載入中…","");await load();};
if(sessionStorage.getItem("ADMIN")){$("login").style.display="none";$("ed").hidden=false;load();}
$("addWin").onclick=()=>$("wins").appendChild(winRow());
$("addOvr").onclick=()=>{const r=winRow();$("ovr").appendChild(r);r.scrollIntoView({block:"nearest"});};
function collectRows(id){const ws=[];for(const r of document.querySelectorAll("#"+id+" .win")){const s=inputToMs(r.querySelector(".ws").value),e=inputToMs(r.querySelector(".we").value);if(!Number.isFinite(s)||!Number.isFinite(e)||!(s<e))return null;ws.push({startMs:s,endMs:e});}return ws;}
$("saveOvr").onclick=async()=>{const o=collectRows("ovr"),t=collectRows("tmb");if(!o||!t){say("覆寫或忽略有未填完整（需開始＜結束）。","err");return;}const r=await fetch("/admin/api/overrides",{method:"POST",headers:{...auth(),"Content-Type":"application/json"},body:JSON.stringify({overrides:o,tombstones:t})});say(r.ok?"已儲存覆寫。":"儲存失敗 "+r.status+"："+await r.text(),r.ok?"ok":"err");if(r.ok)await load();};
$("logout").onclick=()=>{sessionStorage.removeItem("ADMIN");location.reload();};
let armTimer=0;function disarmPub(){const b=$("pub");b.textContent="發佈";b.classList.remove("danger");if(armTimer){clearTimeout(armTimer);armTimer=0;}}
$("pub").onclick=async()=>{const b=$("pub");if(!armTimer){b.textContent="確認發佈？";b.classList.add("danger");say("再按一次才會真的發佈（全站立即生效）。","");armTimer=setTimeout(disarmPub,5000);return;}disarmPub();const a=inputToMs($("anchor").value);if(!Number.isFinite(a)){say("錨點未填。","err");return;}const nRaw=$("next").value,n=nRaw?inputToMs(nRaw):null;if(nRaw&&!Number.isFinite(n)){say("下次出沒未填完整。","err");return;}const pRaw=$("prior").value,p=pRaw?inputToMs(pRaw):null;if(pRaw&&!Number.isFinite(p)){say("前一筆出沒未填完整。","err");return;}const ws=[];for(const r of document.querySelectorAll("#wins .win")){const s=inputToMs(r.querySelector(".ws").value),e=inputToMs(r.querySelector(".we").value);if(!Number.isFinite(s)||!Number.isFinite(e)||!(s<e)){say("有維護窗未填完整（需開始＜結束）。","err");return;}ws.push({startMs:s,endMs:e});}b.disabled=true;const r=await fetch("/admin/api/publish",{method:"POST",headers:{...auth(),"Content-Type":"application/json"},body:JSON.stringify({anchorMs:a,prevMs:p,nextMs:n,discardPassed:$("discard").checked,windows:ws})});b.disabled=false;say(r.ok?"已發佈。":"發佈失敗 "+r.status+"："+await r.text(),r.ok?"ok":"err");if(r.ok)await load();};
$("promo").onclick=async()=>{const r=await fetch("/admin/api/promote",{method:"POST",headers:auth()});const t=await r.text();let j=null;try{j=JSON.parse(t);}catch(e){}say(r.ok?(j&&j.promoted?"已採用 "+j.promoted+" 個候選並發佈。":(j&&j.message?j.message:t)):"採用失敗 "+r.status+"："+t,r.ok?"ok":"err");if(r.ok)await load();};
$("resumeAuto").onclick=async()=>{const r=await fetch("/admin/api/auto",{method:"POST",headers:{...auth(),"Content-Type":"application/json"},body:JSON.stringify({auto:true})});say(r.ok?"已恢復自動更新。":"恢復失敗 "+r.status+"："+await r.text(),r.ok?"ok":"err");if(r.ok)await load();};
</script></div></body></html>`;

const ADMIN_NOINDEX = { "Cache-Control": "no-store" };

// ---- Purple server fanout (1-min tick, unfiltered lane) ----
//
// Decided: the purple bell subscribes a server lane like hourly
// (`lane = "purple"` rows); cards name zones, never people, so no D1a
// linkage — every sub gets the same card (D1-style, opt-in experimental).
// Cutoff: skip past spawns only (the hole persists, so no startle boundary
// like the barrier's :02 guard). Lead: the flat 1-min tick fires inside
// (now, now+15min], paging the lane so one invocation stays inside the plan's
// subrequest budget (the free plan caps at 50; one fetch per sub overflowed at
// 58 subs on 2026-09-30, and with the guard stamped only after a completed
// send the throwing invocation re-sent the first ~48 subs every minute). The
// `purple:fanout` cursor is the fire-once guard: it records the spawn and the
// next page offset, advancing one page per tick until done. Tap deep-links
// task-only (page resolves like a char-less local card); visibility split
// needs no new code (shared hidden-skip page-side, tag-agnostic suppress
// SW-side).

export type PurpleFanoutReport = {
  skipped: boolean;
  reason: string;
  spawn: number | null;
  subs: number;
  sent: number;
  pruned: number;
};

const PURPLE_TITLE = "深淵的黑色坑洞即將出現";

async function writeSendBatch(
  env: Env,
  sent: string[],
  dead: string[],
  now: number,
  lane: "hourly" | "purple"
): Promise<void> {
  const batch: { sql: string; args: unknown[] }[] = [];
  for (const e of dead) {
    batch.push({ sql: "DELETE FROM push_subscriptions WHERE endpoint = ? AND lane = ?", args: [e, lane] });
  }
  if (sent.length) {
    const ph = sent.map(() => "?").join(",");
    batch.push({
      sql: `UPDATE push_subscriptions SET last_sent_at = ? WHERE lane = ? AND endpoint IN (${ph})`,
      args: [now, lane, ...sent],
    });
  }
  if (batch.length) await tursoPipeline(env, batch);
}

/**
 * Paged-send cursor (see the block comment above). One record covers one
 * spawn: `after` is the last endpoint already listed, `done` latches when the
 * lane is exhausted. A new spawn overwrites it, so it needs no expiry.
 */
type PurpleFanoutState = { spawnMs: number; after: string | null; done: boolean };
const PURPLE_FANOUT_KEY = "purple:fanout";
/**
 * Sends per tick: 30 sends + ~5 KV/Turso subrequests stays under the free
 * plan's 50. One tick per minute and a 15-min lead fit ~15 pages, so a lane
 * past ~450 subs cannot finish inside one lead window; its tail is left for the
 * next spawn (the cursor resets when the spawn changes).
 */
const PURPLE_FANOUT_BATCH = 30;

async function readPurpleFanoutState(env: Env): Promise<PurpleFanoutState | null> {
  try {
    const raw = (await env.PURPLE.get(PURPLE_FANOUT_KEY, "json")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const d = raw as Record<string, unknown>;
    if (typeof d.spawnMs !== "number" || !Number.isFinite(d.spawnMs)) return null;
    return {
      spawnMs: d.spawnMs,
      after: typeof d.after === "string" ? d.after : null,
      done: d.done === true,
    };
  } catch {
    // unreadable cursor reads as a fresh run; the next write overwrites it.
    return null;
  }
}

export async function runPurpleFanout(env: Env): Promise<PurpleFanoutReport> {
  const now = Date.now();
  const sched = await readSchedule(env);
  // Game down: no cards while the spawn cannot happen. The cursor is untouched
  // (same as no-spawn), so ticks after the window resume where they left off.
  if (isInMaintenance(now, sched.windows)) {
    return { skipped: true, reason: "maintenance", spawn: null, subs: 0, sent: 0, pruned: 0 };
  }
  const spawn = nextOccurrence(now, sched.anchorMs, sched.nextMs);
  // Defensive-only: nextOccurrence is strictly-after by construction, so
  // spawn is always future here — the branch exists so a future refactor of
  // the index math can never turn into a late card.
  if (spawn <= now) {
    return { skipped: true, reason: "past-spawn", spawn, subs: 0, sent: 0, pruned: 0 };
  }
  if (spawn - now > PURPLE_LEAD_MS) {
    return { skipped: true, reason: "no-spawn", spawn, subs: 0, sent: 0, pruned: 0 };
  }
  let state = await readPurpleFanoutState(env);
  if (!state || state.spawnMs !== spawn) state = { spawnMs: spawn, after: null, done: false };
  if (state.done) {
    return { skipped: true, reason: "fired-already", spawn, subs: 0, sent: 0, pruned: 0 };
  }
  // One page per tick, keyset on the endpoint: writeSendBatch prunes dead rows
  // from this page, and an OFFSET would then skip the rows that shifted down.
  const [page] = await tursoPipeline(env, [
    {
      sql: "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE lane = ? AND endpoint > ? ORDER BY endpoint LIMIT ?",
      args: ["purple", state.after ?? "", PURPLE_FANOUT_BATCH],
    },
  ]);
  const pageLen = page.rows.length;
  if (pageLen === 0) {
    await env.PURPLE.put(
      PURPLE_FANOUT_KEY,
      JSON.stringify({ spawnMs: spawn, after: state.after, done: true })
    );
    return { skipped: true, reason: state.after ? "fired-already" : "no-subs", spawn, subs: 0, sent: 0, pruned: 0 };
  }
  const subs = page.rows
    .map((r) => ({ endpoint: textOf(r[0]), p256dh: textOf(r[1]), auth: textOf(r[2]) }))
    .filter((s) => s.endpoint.startsWith("https://") && s.p256dh && s.auth);

  const mins = Math.max(1, Math.round((spawn - now) / 60000));
  const body = `女神庭園、冰霜峽谷、雲海曠野、山米爾平原各生成一個，預計 ${mins} 分鐘後出現。`;
  const jwtCache = new Map<string, string>();
  const statuses = await mapLimit(subs, 20, async (sub) => {
    const payload = { title: PURPLE_TITLE, body, tag: PURPLE_TAG, url: "/", task: "purple-hole" };
    try {
      const r = await sendPush(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        env,
        jwtCache
      );
      return { endpoint: sub.endpoint, status: r.status };
    } catch {
      return { endpoint: sub.endpoint, status: -1 };
    }
  });
  // Any 2xx counts as delivered (services answer 200/201/202). Counting only
  // 201 marked every send failed and, under the old single-page guard, kept
  // re-firing the whole lane.
  const sent = statuses.filter((s) => s.status >= 200 && s.status < 300).map((s) => s.endpoint);
  const dead = statuses.filter((s) => s.status === 404 || s.status === 410).map((s) => s.endpoint);
  logStatuses("purple", statuses);

  // Every attempted send failed transiently (a push-service blip, or sendPush
  // throwing for all of them): hold the cursor so the next tick retries this
  // page instead of silently skipping it for the whole spawn. Bounded by the
  // lead window (<=15 ticks) and nothing was delivered, so a retry cannot
  // duplicate a card. A page with nothing sendable (every row filtered out) is
  // NOT stalled — it must advance, or the lane would stall behind it forever.
  const stalled = subs.length > 0 && sent.length === 0 && dead.length === 0;
  let stalePruned = 0;
  if (!stalled) {
    // Advance before the bookkeeping write: this page is delivered, so a Turso
    // hiccup must not resend it. A throw earlier (the Turso read above) leaves
    // the cursor put, so the page retries on the next tick.
    const done = pageLen < PURPLE_FANOUT_BATCH;
    await env.PURPLE.put(
      PURPLE_FANOUT_KEY,
      JSON.stringify({ spawnMs: spawn, after: textOf(page.rows[pageLen - 1][0]), done })
    );
    try {
      await writeSendBatch(env, sent, dead, now, "purple");
    } catch (e) {
      // last_sent_at / dead-row pruning is best-effort; the cursor already moved.
      console.log(`purple fanout bookkeeping failed: ${String(e)}`);
    }
    if (done) {
      await env.PURPLE.put("purple:last-fire", JSON.stringify({ spawnMs: spawn }));
      // Housekeeping only on a finished lane, and only after the cursor is
      // durable. Purple rows are never session-linked, so this is purely the
      // "last time we delivered, else created" rule.
      stalePruned = await pruneStaleSubscriptions(env, "purple", now);
    }
  }
  return {
    skipped: false,
    reason: stalled ? "retry-pending" : "fanned-out",
    spawn,
    subs: subs.length,
    sent: sent.length,
    pruned: dead.length + stalePruned,
  };
}

// ---- POST /hooks/vercel → Discord -----------------------------------------
//
// Wired 2026-10-12, after the usage-drain incident that nothing told anyone
// about: Vercel's own notifications are email/web/push (and Slack), but Vercel
// will POST any of its events to a URL you own. Two dashboard webhooks feed
// this route, EACH WITH ITS OWN SECRET, both signed with `x-vercel-signature`
// (SHA1 HMAC of the raw body):
//   - account webhook, Settings → Webhooks: deployment.succeeded/error/…
//     (VERCEL_ACCOUNT_WEBHOOK_SECRET)
//   - alert webhook, Settings → Alerts → Add Webhook: alerts.triggered
//     (VERCEL_ALERTS_WEBHOOK_SECRET; team-level, UI-only, no CLI in 59.x)
// The route verifies the signature against whichever secret is configured,
// formats one short message, reposts it to DISCORD_WEBHOOK_URL. A Discord
// failure answers 502 on purpose — Vercel retries a non-2xx delivery, so a blip
// costs a retry instead of the event.
//
// The formatting and the digest compare are exported for `pnpm test:worker`,
// which imports this file's bundle and exercises both (a wrong or tampered
// signature must be rejected; a formatter must never print `undefined`).

const VERCEL_MAX_BODY = 64 * 1024; // real payloads are ~1-2 KB

/** SHA1 HMAC hex of the raw body: the value Vercel puts in x-vercel-signature. */
export async function vercelSignatureHex(secret: string, body: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"]
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  let out = "";
  for (const b of mac) out += b.toString(16).padStart(2, "0");
  return out;
}

/**
 * Length-checked XOR compare. Deliberately local rather than
 * `crypto.subtle.timingSafeEqual`: node's WebCrypto lacks that Cloudflare
 * extension, so a local one keeps the compare testable in the bundle gate.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
}

const DEPLOY_EMOJI: Record<string, string> = {
  created: "🛠️",
  succeeded: "✅",
  ready: "✅",
  promoted: "🚀",
  rollback: "⏪",
  error: "🔴",
  canceled: "⚪",
};

const SEVERITY_EMOJI: Record<string, string> = {
  low: "🔔",
  medium: "⚠️",
  high: "🔴",
  critical: "🚨",
};

/**
 * One Discord message for a Vercel event, or null when the type has no
 * formatter (unknown events are skipped, not guessed at). Every field is
 * optional: a partial payload degrades to a shorter line, never to the
 * string "undefined".
 */
export function formatVercelEvent(type: string, rawPayload: unknown): string | null {
  const p = obj(rawPayload);
  if (type.startsWith("deployment.")) {
    const state = type.slice("deployment.".length);
    const d = obj(p.deployment);
    const meta = obj(d.meta);
    const project = str(d.name) || str(p.project) || str(p.projectSlug) || "mabiroutine";
    const target = str(p.target);
    const sha = str(meta.githubCommitSha).slice(0, 7);
    const message = str(meta.githubCommitMessage).split("\n")[0].slice(0, 120);
    const inspector = str(obj(p.links).deployment);
    const lines = [`${DEPLOY_EMOJI[state] ?? "ℹ️"} **${project}** deploy ${state}${target ? ` (${target})` : ""}`];
    const detail = [sha && `\`${sha}\``, message && `"${message}"`].filter(Boolean).join(" ");
    if (detail) lines.push(detail);
    if (inspector) lines.push(inspector);
    return lines.join("\n");
  }
  if (type === "alerts.triggered") {
    const severity = str(p.severity) || str(p.level) || "unknown";
    const project = str(p.projectSlug) || "mabiroutine";
    const first = (Array.isArray(p.alerts) ? p.alerts.map(obj) : [])[0] ?? {};
    const title = str(first.title) || str(first.metric) || "alert";
    const lines = [`${SEVERITY_EMOJI[severity] ?? "🔔"} **${project}** ${title} (${severity})`];
    const unit = str(first.unit);
    const count = num(first.count);
    const average = num(first.average);
    const zscore = num(first.zscore);
    const stats = [
      count !== null && `${count.toLocaleString("en-US")}${unit ? ` ${unit}` : ""}`,
      average !== null && `avg ${Math.round(average).toLocaleString("en-US")}`,
      zscore !== null && `z ${zscore.toFixed(1)}`,
    ].filter(Boolean).join(" · ");
    if (stats) lines.push(stats);
    const link = str(obj(p.links).observability);
    if (link) lines.push(link);
    return lines.join("\n");
  }
  return null;
}

async function handleVercelHook(req: Request, env: Env): Promise<Response> {
  // Two dashboard webhooks feed this route and each has its own secret (the
  // account webhook and the team alert webhook), so accept either; at least one
  // must be set, otherwise the route refuses to guess (503).
  const secrets = [env.VERCEL_ACCOUNT_WEBHOOK_SECRET, env.VERCEL_ALERTS_WEBHOOK_SECRET].filter(
    (s): s is string => typeof s === "string" && s.length > 0
  );
  const discord = env.DISCORD_WEBHOOK_URL;
  if (!secrets.length || !discord) {
    return Response.json({ error: "vercel hook not configured" }, { status: 503 });
  }
  // Reject a declared oversize before buffering: the route is public, and this
  // is the only check that runs before the body is read.
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > VERCEL_MAX_BODY) {
    return Response.json({ error: "body too large" }, { status: 413 });
  }
  const raw = new Uint8Array(await req.arrayBuffer());
  if (raw.length === 0 || raw.length > VERCEL_MAX_BODY) {
    return Response.json({ error: "bad body size" }, { status: raw.length === 0 ? 400 : 413 });
  }
  const got = req.headers.get("x-vercel-signature");
  let signed = false;
  if (got) {
    for (const secret of secrets) {
      if (constantTimeEqual(got, await vercelSignatureHex(secret, raw))) {
        signed = true;
        break;
      }
    }
  }
  if (!signed) {
    console.log("vercel hook: bad signature");
    return Response.json({ error: "bad signature" }, { status: 401 });
  }
  let event: unknown = null;
  try {
    event = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    // fell through to the 400 below.
  }
  const type = str(obj(event).type);
  if (!type) return Response.json({ error: "missing event type" }, { status: 400 });
  const content = formatVercelEvent(type, obj(event).payload);
  if (!content) {
    console.log(`vercel hook ${type}: no formatter, skipped`);
    return Response.json({ ok: true, skipped: type });
  }
  const status = await postDiscord(discord, content);
  if (status < 200 || status >= 300) {
    console.log(`vercel hook ${type}: discord ${status}`);
    return Response.json({ error: "discord delivery failed", status }, { status: 502 });
  }
  console.log(`vercel hook ${type}: delivered`);
  return Response.json({ ok: true, delivered: type });
}

// Discord rejects a message over 2000 characters with a 400, and a mail's
// links can be long enough to get there; clip rather than lose the alert.
const DISCORD_CONTENT_MAX = 1900;

/** One Discord message, mentions disabled: subjects and commit messages are
 * user content, so neither path can ping a role by accident. Returns the HTTP
 * status, or 0 when the request itself failed; callers treat both as failure,
 * and the email path must not throw (a throw bounces the mail). */
async function postDiscord(url: string, content: string): Promise<number> {
  const clipped = content.length > DISCORD_CONTENT_MAX ? `${content.slice(0, DISCORD_CONTENT_MAX - 1)}…` : content;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: clipped, allowed_mentions: { parse: [] } }),
    });
    return res.status;
  } catch (e) {
    console.log(`discord fetch failed: ${String(e)}`);
    return 0;
  }
}

// ---- inbound email → Discord (Cloudflare Email Routing) --------------------
//
// The plan-independent half of the notifications story (§11). Vercel's own
// webhooks are Pro-only, but Vercel also emails its account address
// (deployment failures, usage warnings), and a Gmail filter can forward that
// subset to an address this Worker owns. Any Cloudflare zone with Email
// Routing already live works: one routing rule (a dedicated address → this
// Worker) puts those mails in the same Discord channel with no mailbox in the
// path and no Vercel feature involved.
//
// No MIME library: the subject comes from the headers (encoded-words decoded
// below), and the actionable part of an alert mail is its links, extracted
// from the raw body. Set EMAIL_FORWARD_TO to also keep a mailbox copy; that
// address must be a verified Email Routing destination.

const EMAIL_MAX_LINKS = 5;
const EMAIL_SUBJECT_MAX = 200;

type InboundEmail = {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream;
  readonly canBeForwarded: boolean;
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
};

/** RFC 2047 encoded-words (B and Q), enough to keep a non-ASCII subject readable. */
export function decodeHeaderWords(value: string): string {
  // RFC 2047: whitespace between adjacent encoded words is not part of the
  // text, so a subject split across two of them must join without the gap.
  const joined = value.replace(/\?=\s+=\?/g, "?==?");
  return joined.replace(/=\?[^?]+\?[BbQq]\?[^?]*\?=/g, (whole) => {
    const m = whole.match(/^=\?([^?]+)\?([BbQq])\?(.*)\?=$/);
    if (!m) return whole;
    const text = m[3] ?? "";
    try {
      let bytes: number[];
      if ((m[2] ?? "").toUpperCase() === "B") {
        const bin = atob(text);
        bytes = Array.from(bin, (c) => c.charCodeAt(0));
      } else {
        bytes = [];
        for (let i = 0; i < text.length; i++) {
          const c = text.charAt(i);
          if (c === "_") bytes.push(32);
          else if (c === "=" && i + 2 < text.length) {
            bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
            i += 2;
          } else bytes.push(c.charCodeAt(0));
        }
      }
      return new TextDecoder().decode(new Uint8Array(bytes));
    } catch {
      return whole;
    }
  });
}

/** Links worth showing: Vercel's own first (that is where the action is), then
 * whatever else the mail carries. Tracking parameters are left alone. */
export function extractLinks(raw: string): string[] {
  const found = raw.replace(/&amp;/g, "&").match(/https?:\/\/[^\s"'<>()[\]]+/g) ?? [];
  const clean = [...new Set(found.map((u) => u.replace(/[.,;:)]+$/, "")))];
  const preferred = clean.filter((u) => /^https?:\/\/([a-z0-9-]+\.)*vercel\.com\//i.test(u));
  return (preferred.length ? preferred : clean).slice(0, EMAIL_MAX_LINKS);
}

export function formatEmail(subject: string, from: string, links: string[]): string {
  const lines = [
    `📧 **${subject.slice(0, EMAIL_SUBJECT_MAX) || "(no subject)"}**`,
    `from ${from || "unknown sender"}`,
  ];
  if (links.length) lines.push(links.join("\n"));
  return lines.join("\n");
}

async function handleInboundEmail(message: InboundEmail, env: Env): Promise<void> {
  const raw = await new Response(message.raw).text();
  const subject = decodeHeaderWords(message.headers.get("subject") ?? "");
  const links = extractLinks(raw);
  // Copy first: the mailbox copy is the one that survives whatever we do with
  // the message afterwards.
  if (env.EMAIL_FORWARD_TO && message.canBeForwarded) {
    try {
      await message.forward(env.EMAIL_FORWARD_TO);
    } catch (e) {
      // An unverified or removed destination throws here; the alert below is
      // the whole point of the route, so it must not go down with the copy.
      console.log(`email "${subject}" from ${message.from}: forward failed (${String(e)})`);
    }
  }
  if (!env.DISCORD_WEBHOOK_URL) {
    console.log(`email "${subject}" from ${message.from}: no DISCORD_WEBHOOK_URL, dropped`);
    return;
  }
  const status = await postDiscord(env.DISCORD_WEBHOOK_URL, formatEmail(subject, message.from, links));
  // No setReject on a Discord failure: the sender keeps its own copy (Gmail
  // forwards a copy, it does not move the mail), and a bounce would only train
  // Gmail to treat the forward as broken.
  console.log(`email "${subject}" from ${message.from} → discord ${status}`);
}

// ---- Link distribution (private R2) ----
//
// The packs and the seed carry decoded tables, so they stay off the public repo
// and off public release assets. The link is the gate: no token, because anyone
// holding the exe could read one. The manifest is Ed25519-signed offline and the
// client pins the public key, so a compromised bucket cannot become code
// execution. The worker only moves bytes; it never signs.
const LINK_MANIFEST = "manifest.json";
const LINK_PACK = /^\/link\/packs\/([0-9a-f]{64}\.zip)$/;
const LINK_SEED = /^\/link\/seed\/([0-9a-f]{64}\.zip)$/;
// A channel alias for the latest seed, so the URL a tester keeps never changes:
// `/link/beta.zip` and `/link/stable.zip` are replaced in the bucket on publish.
const LINK_TAG = /^\/link\/([a-z][a-z0-9-]{0,31})\.zip$/;

const TELEMETRY_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};
const TELEMETRY_MAX_BYTES = 4096;
const TELEMETRY_EVENTS = new Set(["session", "overlay_summary", "heartbeat", "overlay_diag"]);
// `overlay_diag`: why Link's bag card does or does not work, as codes and
// counts. The order here is the column order in the dataset, so only append.
const DIAG_BLOBS = ["id", "overlay", "ocr", "route", "err", "rej", "win", "bag", "engine"] as const;
const DIAG_DOUBLES = ["panels", "cards", "pwErr", "restarts", "exit", "game", "admin", "bags"] as const;
const DIAG_KEYS = new Set<string>([...DIAG_BLOBS, ...DIAG_DOUBLES]);
const DIAG_CODE = /^[A-Za-z0-9._:-]{0,32}$/;
const TELEMETRY_KEYS = new Set([
  "app",
  "v",
  "ev",
  "mode",
  "linkOn",
  "linkConn",
  "sync",
  "pwa",
  "chars",
  "theme",
  "os",
  "cap",
  "rev",
  "ocrHit",
  "iconHit",
  "unknown",
  "mystery",
  "fsSkip",
  "capErr",
]);

function recordTelemetryPoint(env: Env, point: AnalyticsEnginePoint): void {
  try {
    env.TELEMETRY?.writeDataPoint(point);
  } catch {
    // Telemetry is best-effort and must never fail a worker route.
  }
}

function recordLinkHit(env: Env, url: URL, req?: Request): void {
  const rev = (url.searchParams.get("rev") ?? "").slice(0, 24);
  const country = (req?.headers.get("cf-ipcountry") ?? "").slice(0, 8);
  recordTelemetryPoint(env, {
    blobs: ["link_dl", url.pathname.slice(0, 64), rev, country],
    doubles: [1],
    indexes: ["link_dl"],
  });
}

async function handleTelemetry(req: Request, env: Env): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: TELEMETRY_CORS_HEADERS });
  }
  const cl = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(cl) && cl > TELEMETRY_MAX_BYTES) {
    return new Response("payload too large\n", { status: 413, headers: TELEMETRY_CORS_HEADERS });
  }
  let buf: ArrayBuffer;
  try {
    buf = await req.arrayBuffer();
  } catch {
    return new Response("bad body\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  if (buf.byteLength === 0) {
    return new Response("empty body\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  if (buf.byteLength > TELEMETRY_MAX_BYTES) {
    return new Response("payload too large\n", { status: 413, headers: TELEMETRY_CORS_HEADERS });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return new Response("invalid json\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return new Response("invalid payload\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  const data = raw as Record<string, unknown>;
  for (const [key, val] of Object.entries(data)) {
    const diag = DIAG_KEYS.has(key) && data.ev === "overlay_diag";
    if (!diag && !TELEMETRY_KEYS.has(key)) {
      return new Response("unexpected key\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
    }
    // A code has no spaces, slashes or CJK, so a path or an item name cannot pass.
    if (diag && typeof val === "string" && !DIAG_CODE.test(val)) {
      return new Response("not a code\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
    }
    if (typeof val === "string") {
      if (val.length > 32) {
        return new Response("string too long\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
      }
    } else if (typeof val === "number") {
      if (!Number.isFinite(val) || val < 0) {
        return new Response("invalid number\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
      }
    } else if (typeof val !== "boolean") {
      return new Response("invalid value\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
    }
  }
  if (data.app !== "web" && data.app !== "link") {
    return new Response("invalid app\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  if (typeof data.v !== "string" || data.v.length === 0) {
    return new Response("invalid version\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  if (typeof data.ev !== "string" || !TELEMETRY_EVENTS.has(data.ev)) {
    return new Response("invalid event\n", { status: 400, headers: TELEMETRY_CORS_HEADERS });
  }
  const n = (v: unknown): number => (typeof v === "number" ? v : v === true ? 1 : 0);
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  const isDiag = data.ev === "overlay_diag";
  recordTelemetryPoint(env, {
    blobs: [
      data.app,
      data.ev,
      data.v,
      s(data.mode) || s(data.os),
      s(data.cap) || s(data.theme),
      s(data.rev),
      ...(isDiag ? DIAG_BLOBS.map((key) => s(data[key])) : []),
    ],
    doubles: [
      1,
      n(data.ocrHit),
      n(data.iconHit),
      n(data.unknown),
      n(data.mystery),
      n(data.fsSkip),
      n(data.capErr),
      n(data.chars),
      n(data.linkOn),
      n(data.linkConn),
      n(data.sync),
      n(data.pwa),
      ...(isDiag ? DIAG_DOUBLES.map((key) => n(data[key])) : []),
    ],
    indexes: [`${data.app}:${data.ev}`],
  });
  return new Response(null, { status: 204, headers: TELEMETRY_CORS_HEADERS });
}

async function handleLink(env: Env, url: URL, head = false, req?: Request): Promise<Response> {
  if (!env.LINK) {
    return new Response("link bucket is not bound\n", { status: 503 });
  }
  try {
    if (url.pathname === "/link/manifest.json") {
      const object = head ? await env.LINK.head(LINK_MANIFEST) : await env.LINK.get(LINK_MANIFEST);
      if (!object) return new Response("not found\n", { status: 404 });
      recordLinkHit(env, url, req);
      return new Response(head ? null : (object as R2ObjectBody).body, {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          // A revision must be seen on the next check, never a minute later.
          "Cache-Control": "no-store",
          ETag: object.httpEtag,
        },
      });
    }
    const pack = LINK_PACK.exec(url.pathname);
    const seed = LINK_SEED.exec(url.pathname);
    const tag = LINK_TAG.exec(url.pathname);
    if (!pack && !seed && !tag) return new Response("not found\n", { status: 404 });
    const key = pack ? `packs/${pack[1]}`
      : seed ? `seed/${seed[1]}`
      : `seed/${tag![1]}.zip`;
    const object = head ? await env.LINK.head(key) : await env.LINK.get(key);
    if (!object) return new Response("not found\n", { status: 404 });
    recordLinkHit(env, url, req);
    return new Response(head ? null : (object as R2ObjectBody).body, {
      headers: {
        "Content-Type": "application/zip",
        // Content-addressed bytes never change. A tag is a moving alias, so it
        // must be revalidated: a tester who keeps the URL gets the new seed.
        "Cache-Control": tag
          ? "no-cache"
          : "public, max-age=31536000, immutable",
        ETag: object.httpEtag,
        "Content-Length": String(object.size),
        // Set at upload: the path is a channel alias, so the name a tester
        // keeps has to come from the object, not from the URL.
        ...(object.httpMetadata?.contentDisposition
          ? { "Content-Disposition": object.httpMetadata.contentDisposition }
          : {}),
      },
    });
  } catch (e) {
    console.log(`link read failed: ${String(e)}`);
    return new Response("link read failed\n", { status: 502 });
  }
}

export default {
  async email(message: InboundEmail, env: Env): Promise<void> {
    await handleInboundEmail(message, env);
  },

  async fetch(req: Request, _env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") {
      return Response.json({ ok: true, worker: "mabiroutine-worker" });
    }
    if (req.method === "GET" && url.pathname === "/purple-schedule") {
      return Response.json(await readSchedule(_env), { headers: SCHEDULE_HEADERS });
    }
    if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/link/")) {
      return handleLink(_env, url, req.method === "HEAD", req);
    }
    if ((req.method === "POST" || req.method === "OPTIONS") && url.pathname === "/telemetry") {
      return handleTelemetry(req, _env);
    }
    // Belt-and-braces with the page's noindex meta: this robots.txt only
    // governs the worker host itself (the app serves its own), and the
    // bearer secret remains the real gate either way.
    if (req.method === "GET" && url.pathname === "/robots.txt") {
      return new Response(
        "User-agent: *\nDisallow: /admin\nDisallow: /admin/api/\nDisallow: /link\nDisallow: /telemetry\n",
        {
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
        }
      );
    }
    if (req.method === "POST" && url.pathname === "/hooks/vercel") {
      return handleVercelHook(req, _env);
    }
    if (req.method === "GET" && url.pathname === "/admin") {
      return new Response(ADMIN_HTML, {
        headers: { "Content-Type": "text/html; charset=utf-8", ...ADMIN_NOINDEX },
      });
    }
    if (req.method === "POST" && url.pathname === "/admin/api/verify") {
      if (!_env.ADMIN_SECRET) {
        return Response.json({ error: "admin not configured" }, { status: 500 });
      }
      let secret: unknown = null;
      try {
        secret = ((await req.json()) as { secret?: unknown } | null)?.secret ?? null;
      } catch {
        // bad json reads as a failed login, not a 500.
      }
      // Length-check first: timingSafeEqual throws on mismatch, and a
      // throw-vs-false oracle leaks the length.
      if (typeof secret !== "string" || secret.length !== _env.ADMIN_SECRET.length) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      try {
        const te = new TextEncoder();
        const ok = crypto.subtle.timingSafeEqual(
          te.encode(secret),
          te.encode(_env.ADMIN_SECRET)
        ) as unknown as boolean;
        if (!ok) return Response.json({ error: "unauthorized" }, { status: 401 });
      } catch {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      return Response.json({ ok: true });
    }
    if (req.method === "GET" && url.pathname === "/admin/api/state") {
      if (!adminAuthed(req, _env)) return Response.json({ error: "unauthorized" }, { status: 401 });
      const [verified, candidates, overrides, history] = await Promise.all([
        readSchedule(_env),
        readCandidates(_env),
        readOverrides(_env),
        readHistory(_env),
      ]);
      return Response.json({ verified, candidates, overrides, history }, { headers: ADMIN_NOINDEX });
    }
    if (req.method === "POST" && url.pathname === "/admin/api/publish") {
      if (!adminAuthed(req, _env)) return Response.json({ error: "unauthorized" }, { status: 401 });
      let body: unknown = null;
      try {
        body = await req.json();
      } catch {
        // bad json falls through to the 400 below.
      }
      const bodyObj = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      const doc = parseScheduleDoc({
        ...bodyObj,
        updatedAt: Date.now(),
        updatedBy: "admin",
        // A hand edit locks auto-apply: the published values persist until
        // resumed, so the next watcher run can't regress an extension fix.
        auto: false,
      });
      if (!doc) {
        return Response.json(
          {
            error:
              "anchorMs must be a finite number; prevMs absent/null or a finite time before anchorMs; nextMs absent/null or a finite time after anchorMs; every window needs finite startMs < endMs",
          },
          { status: 400 }
        );
      }
      // A correction that already passed and is not yet in the record is never
      // superseded silently: its spawns would vanish from the past. The one
      // bypass is the explicit discard for a correction that never happened.
      const discardPassed = bodyObj.discardPassed === true;
      const before = await readSchedule(_env);
      const supersede = correctionSupersedeError(before, doc, Date.now(), discardPassed);
      if (supersede) return Response.json({ error: supersede }, { status: 409 });
      await _env.PURPLE.put("purple:schedule", JSON.stringify(doc));
      const knownBefore = before.confidence === "verified" ? before : null;
      if (knownBefore) {
        await appendHistoryBestEffort(_env, scheduleHistoryEntries(knownBefore, doc));
      }
      return Response.json({ ok: true, updatedAt: doc.updatedAt });
    }
    if (req.method === "POST" && url.pathname === "/admin/api/promote") {
      if (!adminAuthed(req, _env)) return Response.json({ error: "unauthorized" }, { status: 401 });
      const cand = await readCandidates(_env);
      if (!cand || !cand.windows.length) {
        return Response.json({ ok: true, promoted: 0, message: "no candidates — verified untouched" });
      }
      // Promote is an explicit publish, so it applies even on a locked doc —
      // but through the same resolve as everything else, or a curated
      // override/tombstone would silently drop out of verified and flip-flop
      // back on the next watcher run. Keeps auto-apply on: the adopted values
      // equal the resolved candidates, so future runs just keep them current.
      const current = await readSchedule(_env);
      await resolveAndStore(_env, current.anchorMs, current.nextMs, current.prevMs, cand.windows, Date.now(), "admin");
      const after = await readSchedule(_env);
      return Response.json({ ok: true, promoted: after.windows.length, updatedAt: after.updatedAt });
    }
    if (req.method === "POST" && url.pathname === "/admin/api/auto") {
      if (!adminAuthed(req, _env)) return Response.json({ error: "unauthorized" }, { status: 401 });
      let body: unknown = null;
      try {
        body = await req.json();
      } catch {
        // bad json falls through to the 400 below.
      }
      const auto = (body as { auto?: unknown } | null)?.auto;
      if (typeof auto !== "boolean") {
        return Response.json({ error: "auto must be a boolean" }, { status: 400 });
      }
      // Lock keeps the published values untouched. Resume re-resolves
      // immediately (candidates when non-empty, else the current windows so
      // an empty parse never wipes) instead of waiting for the next cron.
      const current = await readSchedule(_env);
      if (!auto) {
        const doc = parseScheduleDoc({
          anchorMs: current.anchorMs,
          prevMs: current.prevMs,
          nextMs: current.nextMs,
          windows: current.windows,
          updatedAt: Date.now(),
          updatedBy: "admin",
          auto,
        });
        if (!doc) {
          return Response.json({ error: "current values fail validation — untouched" }, { status: 400 });
        }
        await _env.PURPLE.put("purple:schedule", JSON.stringify(doc));
        return Response.json({ ok: true, auto, applied: false, updatedAt: doc.updatedAt });
      }
      const cand = await readCandidates(_env);
      const base = cand && cand.windows.length > 0 ? cand.windows : current.windows;
      const applied = await resolveAndStore(_env, current.anchorMs, current.nextMs, current.prevMs, base, Date.now(), "admin");
      return Response.json({ ok: true, auto, applied });
    }
    if (req.method === "POST" && url.pathname === "/admin/api/overrides") {
      if (!adminAuthed(req, _env)) return Response.json({ error: "unauthorized" }, { status: 401 });
      let body: unknown = null;
      try {
        body = await req.json();
      } catch {
        // bad json falls through to the 400 below.
      }
      // Missing lists default to [] (clear-all is explicit); garbage in
      // either list rejects the whole save — records never half-apply.
      const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
      const overrides = validWindowsList(b.overrides ?? []);
      const tombstones = validWindowsList(b.tombstones ?? []);
      if (!overrides || !tombstones) {
        return Response.json(
          { error: "overrides/tombstones must be lists of finite startMs < endMs (<=64 each)" },
          { status: 400 }
        );
      }
      await storeOverrides(_env, overrides, tombstones, "admin");
      // Immediate effect when unlocked (same resolve as the watcher,same
      // empty-candidates fallback to the current windows); locked docs stay
      // frozen until resumed.
      const current = await readSchedule(_env);
      let applied = false;
      if (current.auto) {
        const cand = await readCandidates(_env);
        const base = cand && cand.windows.length > 0 ? cand.windows : current.windows;
        applied = await resolveAndStore(_env, current.anchorMs, current.nextMs, current.prevMs, base, Date.now(), "admin");
      }
      return Response.json({ ok: true, applied });
    }
    return Response.json({ error: "not found" }, { status: 404 });
  },

  async scheduled(event: ScheduledEvent, env: Env, _ctx: ExecutionContext): Promise<void> {
    const at = new Date(event.scheduledTime).toISOString();
    if (event.cron === "* * * * *") {
      // Both lanes share this tick and its subrequest budget; runMinuteTick
      // gives the tick to the barrier when it has a page to send.
      const { barrier, purple, errors } = await runMinuteTick(env);
      if (barrier && !barrier.skipped) {
        console.log(`barrier fanout ${at}: ${JSON.stringify(barrier)}`);
      }
      if (purple) {
        console.log(`purple fanout ${at}: ${JSON.stringify(purple)}`);
      }
      for (const e of errors) console.log(`minute tick ${at} error: ${e}`);
      return;
    }
    if (event.cron === "17 3,15 * * *") {
      try {
        console.log(`purple watch ${at}: ${JSON.stringify(await runPurpleWatch(env))}`);
      } catch (e) {
        console.log(`purple watch ${at} error: ${String(e)}`);
      }
      return;
    }
    if (event.cron === "*/30 * * * *") {
      try {
        console.log(`mmd sync ${at}: ${JSON.stringify(await runMmdSync(env))}`);
      } catch (e) {
        console.log(`mmd sync ${at} error: ${String(e)}`);
      }
      return;
    }
    console.log(`tick: ${event.cron} (stub) at ${at}`);
  },
} satisfies ExportedHandler<Env>;
