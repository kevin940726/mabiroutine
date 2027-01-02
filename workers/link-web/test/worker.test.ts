import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../worker/index.ts";

const SITE = "https://link.test";
const ORIGIN = SITE;
const MAX_BYTES = 150 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{12}$/;

type StoredShare = {
  bytes: Uint8Array;
  uploaded: Date;
  customMetadata?: Record<string, string>;
};

class FakeR2 {
  store = new Map<string, StoredShare>();
  calls: string[] = [];
  failPut = false;
  failGet = false;
  failHead = false;
  failDelete = false;

  async put(
    key: string,
    value: Uint8Array,
    options?: { customMetadata?: Record<string, string> },
  ) {
    this.calls.push("put:" + key);
    if (this.failPut) throw new Error("r2 put failed");
    const bytes =
      value instanceof Uint8Array
        ? value.slice()
        : new Uint8Array(value as unknown as ArrayBuffer);
    const customMetadata = options?.customMetadata
      ? { ...options.customMetadata }
      : undefined;
    this.store.set(key, { bytes, uploaded: new Date(), customMetadata });
    return { key };
  }

  async get(key: string) {
    this.calls.push("get:" + key);
    if (this.failGet) throw new Error("r2 get failed");
    const entry = this.store.get(key);
    if (!entry) return null;
    return {
      uploaded: entry.uploaded,
      customMetadata: entry.customMetadata,
      body: byteStream(entry.bytes),
    };
  }

  async head(key: string) {
    this.calls.push("head:" + key);
    if (this.failHead) throw new Error("r2 head failed");
    const entry = this.store.get(key);
    if (!entry) return null;
    return {
      uploaded: entry.uploaded,
      customMetadata: entry.customMetadata,
    };
  }

  async delete(key: string) {
    this.calls.push("delete:" + key);
    if (this.failDelete) throw new Error("r2 delete failed");
    this.store.delete(key);
  }
}

class FakeLimiter {
  max: number;
  calls: string[] = [];
  counts = new Map<string, number>();
  mode: "normal" | "deny" | "throw" = "normal";

  constructor(max: number) {
    this.max = max;
  }

  async limit({ key }: { key: string }) {
    this.calls.push(key);
    if (this.mode === "throw") throw new Error("limiter unavailable");
    if (this.mode === "deny") return { success: false };
    const count = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, count);
    return { success: count <= this.max };
  }
}

function makeEnv(opts?: { sharing?: string }) {
  const r2 = new FakeR2();
  const uploads = new FakeLimiter(5);
  const deletes = new FakeLimiter(20);
  const env = {
    SHARING: opts?.sharing ?? "on",
    SHARES: r2,
    UPLOADS: uploads,
    DELETES: deletes,
  };
  return { env, r2, uploads, deletes };
}

function byteStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice());
      controller.close();
    },
  });
}

function trackedStream(chunks: Uint8Array[]) {
  let index = 0;
  let pulls = 0;
  let canceled = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        pulls += 1;
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        controller.enqueue(chunks[index]);
        index += 1;
      },
      cancel() {
        canceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return {
    stream,
    get pulls() {
      return pulls;
    },
    get canceled() {
      return canceled;
    },
  };
}

function makeRequest(
  path: string,
  method = "GET",
  headers: Record<string, string | null> = {},
  body?: Uint8Array | ReadableStream<Uint8Array> | null,
): Request {
  const h = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    if (v !== null) h.set(k, v);
  }
  const init: Record<string, unknown> = { method, headers: h };
  if (body !== undefined && body !== null) {
    init.body = body;
    if (body instanceof ReadableStream) init.duplex = "half";
  }
  return new Request(SITE + path, init as RequestInit);
}

function gzipBody(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (length > 0) bytes[0] = 0x1f;
  if (length > 1) bytes[1] = 0x8b;
  if (length > 2) bytes[2] = 0x08;
  for (let i = 3; i < length; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function validId(n: number): string {
  return "ID" + String(n).padStart(10, "0");
}

function assertSecurityHeaders(res: Response) {
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'");
}

async function expectError(
  res: Response,
  status: number,
  word: string,
  opts?: { cors?: boolean; head?: boolean; allow?: string },
) {
  assert.equal(res.status, status);
  assertSecurityHeaders(res);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.equal(
    res.headers.get("access-control-allow-origin"),
    opts?.cors ? "*" : null,
  );
  if (opts?.allow !== undefined) {
    assert.equal(res.headers.get("allow"), opts.allow);
  }
  const text = await res.text();
  if (opts?.head) {
    assert.equal(text, "");
  } else {
    assert.equal(text, JSON.stringify({ error: word }));
    assert.deepEqual(JSON.parse(text), { error: word });
  }
}

async function uploadOk(
  env: ReturnType<typeof makeEnv>["env"],
  body: Uint8Array = gzipBody(32),
  headers: Record<string, string> = {},
  path = "/api/f",
) {
  const res = await worker.fetch(
    makeRequest(path, "POST", { Origin: ORIGIN, ...headers }, body),
    env,
  );
  assert.equal(res.status, 201);
  const data = await res.json();
  return { res, id: data.id as string, key: data.key as string };
}

test("wrangler.jsonc declares Worker, assets, R2, vars and rate limits", () => {
  const raw = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const cfg = JSON.parse(raw);
  assert.equal(cfg.name, "mabiroutine-link-web");
  assert.equal(cfg.main, "worker/index.ts");
  assert.equal(cfg.compatibility_date, "2026-09-01");
  assert.equal(cfg.observability.enabled, false);
  assert.equal(cfg.workers_dev, true);
  assert.equal(cfg.preview_urls, false);
  assert.deepEqual(cfg.assets, {
    directory: "./dist",
    html_handling: "drop-trailing-slash",
    not_found_handling: "none",
    run_worker_first: ["/api/*"],
  });
  assert.deepEqual(cfg.r2_buckets, [
    { binding: "SHARES", bucket_name: "mabiroutine-link-records" },
  ]);
  assert.equal(cfg.vars.SHARING, "on");
  assert.equal(Array.isArray(cfg.ratelimits), true);
  const byName = new Map<string, any>(
    cfg.ratelimits.map((r: any) => [r.name, r]),
  );
  assert.deepEqual(byName.get("UPLOADS")?.simple, { limit: 5, period: 60 });
  assert.deepEqual(byName.get("DELETES")?.simple, { limit: 20, period: 60 });
  assert.ok(byName.get("UPLOADS")?.namespace_id);
  assert.ok(byName.get("DELETES")?.namespace_id);
  assert.notEqual(
    byName.get("UPLOADS")?.namespace_id,
    byName.get("DELETES")?.namespace_id,
  );

  const source = readFileSync(new URL("../worker/index.ts", import.meta.url), "utf8");
  assert.equal(/\bconsole\s*\./.test(source), false);
});

test("POST uploads gzip bytes and returns id/key with no CORS", async () => {
  const { env, r2, uploads } = makeEnv();
  const body = gzipBody(64);
  const ip = "198.51.100.7";
  const res = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN, "CF-Connecting-IP": ip }, body),
    env,
  );
  assert.equal(res.status, 201);
  assertSecurityHeaders(res);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  assert.equal(res.headers.get("access-control-allow-methods"), null);
  const text = await res.text();
  const data = JSON.parse(text);
  assert.deepEqual(Object.keys(data).sort(), ["id", "key"]);
  assert.equal(text, JSON.stringify({ id: data.id, key: data.key }));
  assert.match(data.id, ID_RE);
  assert.equal(data.id.length, 12);
  assert.match(data.key, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(text.includes(ip), false);
  assert.equal(text.includes(ORIGIN), false);
  const headerText = Array.from(res.headers).flat().join(" ");
  assert.equal(headerText.includes(ip), false);

  assert.equal(r2.store.size, 1);
  assert.deepEqual(r2.calls, ["put:f/" + data.id]);
  const stored = r2.store.get("f/" + data.id);
  assert.ok(stored);
  assert.deepEqual(stored.bytes, body);
  assert.ok(stored.uploaded instanceof Date);
  assert.deepEqual(Object.keys(stored.customMetadata ?? {}), ["key"]);
  assert.match(stored.customMetadata!.key, /^[0-9a-f]{64}$/);
  assert.equal(stored.customMetadata!.key, sha256(data.key));
  assert.equal(stored.customMetadata!.key.includes(data.key), false);
  assert.equal(JSON.stringify(stored.customMetadata).includes(data.key), false);
  assert.equal(JSON.stringify(stored.customMetadata).includes(ip), false);
  assert.deepEqual(uploads.calls, [ip]);

  const second = await uploadOk(env, gzipBody(40));
  assert.notEqual(second.id, data.id);
  assert.notEqual(second.key, data.key);
  assert.equal(r2.store.size, 2);
  assert.equal(r2.store.get("f/" + second.id)?.customMetadata?.key, sha256(second.key));
});

test("POST: SHARING off refuses first, before origin, limiter, size and body", async () => {
  const { env, r2, uploads } = makeEnv({ sharing: "off" });
  uploads.mode = "deny";
  const tracker = trackedStream([gzipBody(32)]);
  const wrongOriginReq = makeRequest(
    "/api/f",
    "POST",
    { Origin: "https://evil.test", "Content-Length": String(MAX_BYTES + 1) },
    tracker.stream,
  );
  const res = await worker.fetch(wrongOriginReq, env);
  await expectError(res, 503, "off");
  assert.equal(uploads.calls.length, 0);
  assert.equal(r2.calls.length, 0);
  assert.equal(tracker.pulls, 0);
  assert.equal(tracker.canceled, false);

  env.SHARING = "OFF";
  const res2 = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, gzipBody(32)),
    env,
  );
  await expectError(res2, 503, "off");
  assert.equal(uploads.calls.length, 0);

  env.SHARING = undefined as unknown as string;
  const res3 = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, gzipBody(32)),
    env,
  );
  await expectError(res3, 503, "off");
  assert.equal(uploads.calls.length, 0);
  assert.equal(r2.calls.length, 0);
});

test("POST: wrong or missing Origin is 403 and never asks the limiter", async () => {
  const { env, r2, uploads } = makeEnv();
  uploads.mode = "deny";
  const origins = [
    null,
    "null",
    "https://evil.test",
    "https://link.test.evil",
    "https://link.test/",
    "http://link.test",
  ];
  for (const origin of origins) {
    const res = await worker.fetch(
      makeRequest("/api/f", "POST", { Origin: origin }, gzipBody(32)),
      env,
    );
    await expectError(res, 403, "origin");
  }
  assert.equal(uploads.calls.length, 0);
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.size, 0);
});

test("POST: rate limiter allows 5, denies the 6th, and failures map to 429/503", async () => {
  const { env, r2, uploads } = makeEnv();
  const ip = "203.0.113.9";
  for (let i = 0; i < 5; i++) {
    const res = await worker.fetch(
      makeRequest("/api/f", "POST", { Origin: ORIGIN, "CF-Connecting-IP": ip }, gzipBody(32)),
      env,
    );
    assert.equal(res.status, 201);
  }
  const callsBefore = r2.calls.length;
  const sixth = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN, "CF-Connecting-IP": ip }, gzipBody(32)),
    env,
  );
  await expectError(sixth, 429, "rate");
  assert.equal(uploads.calls.length, 6);
  assert.deepEqual(uploads.calls, Array(6).fill(ip));
  assert.equal(r2.calls.length, callsBefore);
  assert.equal(r2.store.size, 5);

  const denied = makeEnv();
  denied.uploads.mode = "deny";
  const tracker = trackedStream([gzipBody(32)]);
  const rateRes = await worker.fetch(
    makeRequest(
      "/api/f",
      "POST",
      { Origin: ORIGIN, "Content-Length": String(MAX_BYTES + 1) },
      tracker.stream,
    ),
    denied.env,
  );
  await expectError(rateRes, 429, "rate");
  assert.equal(tracker.pulls, 0);
  assert.equal(denied.r2.calls.length, 0);
  assert.equal(denied.r2.store.size, 0);
  assert.equal(denied.uploads.calls.length, 1);

  denied.uploads.mode = "throw";
  const busyRes = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, gzipBody(32)),
    denied.env,
  );
  await expectError(busyRes, 503, "busy");
  assert.equal(denied.r2.calls.length, 0);
  assert.equal(denied.r2.store.size, 0);
});

test("POST: IPv6 limit keys collapse to the /64, also with ::", async () => {
  const { env, uploads } = makeEnv();
  uploads.max = 100;
  const addresses = [
    "2001:db8:1:2::1",
    "2001:0db8:0001:0002:0:0:0:1",
    "2001:DB8:1:2:ffff:ffff:ffff:ffff",
    "2001:db8:1:2::",
  ];
  for (const ip of addresses) {
    const res = await worker.fetch(
      makeRequest("/api/f", "POST", { Origin: ORIGIN, "CF-Connecting-IP": ip }, gzipBody(24)),
      env,
    );
    assert.equal(res.status, 201);
  }
  assert.deepEqual(uploads.calls, Array(4).fill("2001:db8:1:2"));

  await uploadOk(env, gzipBody(24), { "CF-Connecting-IP": "2001:db8:1:3::1" });
  assert.equal(uploads.calls[4], "2001:db8:1:3");

  for (const ip of ["::1", "0:0:0:0:0:0:0:1", "::2", "::ffff:192.0.2.1"]) {
    await uploadOk(env, gzipBody(24), { "CF-Connecting-IP": ip });
  }
  assert.deepEqual(uploads.calls.slice(5), Array(4).fill("0:0:0:0"));

  await uploadOk(env, gzipBody(24), { "CF-Connecting-IP": "203.0.113.5" });
  assert.equal(uploads.calls[9], "203.0.113.5");

  await uploadOk(env, gzipBody(24));
  await uploadOk(env, gzipBody(24), { "CF-Connecting-IP": "" });
  assert.deepEqual(uploads.calls.slice(10), ["unknown", "unknown"]);
});

test("POST: the /64 key shares one rate limit across spellings", async () => {
  const { env, uploads } = makeEnv();
  const spellings = [
    "2001:db8:9:8::1",
    "2001:0db8:0009:0008:0:0:0:2",
    "2001:db8:9:8:ffff:ffff:ffff:ffff",
    "2001:DB8:9:8::",
    "2001:db8:9:8::abcd",
    "2001:db8:9:8:1:2:3:4",
  ];
  const statuses: number[] = [];
  for (const ip of spellings) {
    const res = await worker.fetch(
      makeRequest("/api/f", "POST", { Origin: ORIGIN, "CF-Connecting-IP": ip }, gzipBody(24)),
      env,
    );
    statuses.push(res.status);
  }
  assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429]);
  assert.deepEqual(uploads.calls, Array(6).fill("2001:db8:9:8"));
});

test("POST: Content-Length above the limit is refused at once and body cancelled", async () => {
  const { env, r2, uploads } = makeEnv();
  const tracker = trackedStream([gzipBody(32)]);
  const req = makeRequest(
    "/api/f",
    "POST",
    { Origin: ORIGIN, "Content-Length": String(MAX_BYTES + 1) },
    tracker.stream,
  );
  assert.equal(req.headers.get("content-length"), String(MAX_BYTES + 1));
  const res = await worker.fetch(req, env);
  await expectError(res, 413, "size");
  assert.equal(tracker.pulls, 0);
  assert.equal(tracker.canceled, true);
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.size, 0);
  assert.equal(uploads.calls.length, 1);
});

test("POST: over-limit chunked body without Content-Length stops reading soon", async () => {
  const { env, r2 } = makeEnv();
  const chunkSize = 16 * 1024;
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < 200; i++) {
    const c = new Uint8Array(chunkSize);
    c.fill((i + 1) & 0xff);
    if (i === 0) {
      c[0] = 0x1f;
      c[1] = 0x8b;
      c[2] = 0x08;
    }
    chunks.push(c);
  }
  const tracker = trackedStream(chunks);
  const req = makeRequest("/api/f", "POST", { Origin: ORIGIN }, tracker.stream);
  assert.equal(req.headers.get("content-length"), null);
  const res = await worker.fetch(req, env);
  await expectError(res, 413, "size");
  assert.equal(tracker.canceled, true);
  assert.ok(tracker.pulls >= 10, `pulls=${tracker.pulls}`);
  assert.ok(tracker.pulls <= 11, `pulls=${tracker.pulls}`);
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.size, 0);
});

test("POST: exactly 150 KiB passes and one byte more fails", async () => {
  const { env, r2 } = makeEnv();
  const exact = gzipBody(MAX_BYTES);
  const tracker = trackedStream([exact.slice(0, 100000), exact.slice(100000)]);
  const res = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, tracker.stream),
    env,
  );
  assert.equal(res.status, 201);
  const data = await res.json();
  const stored = r2.store.get("f/" + data.id);
  assert.ok(stored);
  assert.equal(stored.bytes.byteLength, MAX_BYTES);
  assert.deepEqual(stored.bytes, exact);
  assert.equal(tracker.canceled, false);

  const withHeader = trackedStream([exact.slice(0, 100), exact.slice(100)]);
  const res2 = await worker.fetch(
    makeRequest(
      "/api/f",
      "POST",
      { Origin: ORIGIN, "Content-Length": String(MAX_BYTES) },
      withHeader.stream,
    ),
    env,
  );
  assert.equal(res2.status, 201);
  assert.equal(r2.store.size, 2);

  const overEnv = makeEnv();
  const oneMore = gzipBody(MAX_BYTES + 1);
  const overTracker = trackedStream([oneMore.slice(0, 100000), oneMore.slice(100000)]);
  const overRes = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, overTracker.stream),
    overEnv.env,
  );
  await expectError(overRes, 413, "size");
  assert.equal(overTracker.canceled, true);
  assert.equal(overEnv.r2.calls.length, 0);
  assert.equal(overEnv.r2.store.size, 0);
});

test("POST: Content-Length is only used to refuse early, never trusted", async () => {
  const { env, r2, uploads } = makeEnv();
  uploads.max = 100;
  const body = gzipBody(64);
  for (const cl of ["0", "10", "abc", "-1", "12.5"]) {
    const tracker = trackedStream([body]);
    const res = await worker.fetch(
      makeRequest(
        "/api/f",
        "POST",
        { Origin: ORIGIN, "Content-Length": cl },
        tracker.stream,
      ),
      env,
    );
    assert.equal(res.status, 201, `CL=${cl}`);
    const data = await res.json();
    assert.deepEqual(r2.store.get("f/" + data.id)?.bytes, body);
  }

  const big = gzipBody(2000);
  const tracker = trackedStream([big]);
  const res = await worker.fetch(
    makeRequest(
      "/api/f",
      "POST",
      { Origin: ORIGIN, "Content-Length": "100" },
      tracker.stream,
    ),
    env,
  );
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(r2.store.get("f/" + data.id)?.bytes.byteLength, 2000);
});

test("POST: too short or wrong magic is 415 type and stores nothing", async () => {
  const { env, r2, uploads } = makeEnv();
  uploads.max = 100;
  const send = async (body?: Uint8Array | null) => {
    const res = await worker.fetch(
      makeRequest("/api/f", "POST", { Origin: ORIGIN }, body),
      env,
    );
    return res;
  };

  await expectError(await send(), 415, "type");
  await expectError(await send(new Uint8Array(0)), 415, "type");
  await expectError(await send(gzipBody(19)), 415, "type");
  assert.equal(r2.store.size, 0);
  assert.equal(r2.calls.length, 0);

  const bad0 = gzipBody(32);
  bad0[0] = 0x1e;
  const bad1 = gzipBody(32);
  bad1[1] = 0x00;
  const bad2 = gzipBody(32);
  bad2[2] = 0x07;
  for (const bad of [bad0, bad1, bad2, new Uint8Array(32)]) {
    await expectError(await send(bad), 415, "type");
  }
  assert.equal(r2.store.size, 0);
  assert.equal(r2.calls.length, 0);

  const res = await send(gzipBody(20));
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(r2.store.size, 1);
  assert.equal(r2.store.get("f/" + data.id)?.bytes.byteLength, 20);
});

test("POST: storage failure is 503 storage and stores nothing", async () => {
  const { env, r2 } = makeEnv();
  r2.failPut = true;
  const res = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, gzipBody(32)),
    env,
  );
  await expectError(res, 503, "storage");
  assert.equal(r2.store.size, 0);
  assert.equal(r2.calls.length, 1);
  r2.failPut = false;
  const res2 = await worker.fetch(
    makeRequest("/api/f", "POST", { Origin: ORIGIN }, gzipBody(32)),
    env,
  );
  assert.equal(res2.status, 201);
  assert.equal(r2.store.size, 1);
});

test("GET returns the same bytes with download headers and CORS, even when SHARING is off", async () => {
  const { env, r2 } = makeEnv();
  const body = gzipBody(80);
  const up = await uploadOk(env, body);
  env.SHARING = "off";
  r2.calls.length = 0;
  const res = await worker.fetch(makeRequest(`/api/f/${up.id}?download=1`, "GET"), env);
  assert.equal(res.status, 200);
  assertSecurityHeaders(res);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.equal(res.headers.get("content-disposition"), "attachment");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(r2.calls, ["get:f/" + up.id]);
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.deepEqual(bytes, body);
});

test("HEAD returns headers with no body and uses SHARES.head, even when SHARING is off", async () => {
  const { env, r2 } = makeEnv();
  const body = gzipBody(48);
  const up = await uploadOk(env, body);
  env.SHARING = "off";
  r2.calls.length = 0;
  const res = await worker.fetch(makeRequest(`/api/f/${up.id}`, "HEAD"), env);
  assert.equal(res.status, 200);
  assertSecurityHeaders(res);
  assert.equal(res.headers.get("content-type"), "application/octet-stream");
  assert.equal(res.headers.get("content-disposition"), "attachment");
  assert.equal(res.headers.get("cache-control"), "public, max-age=300");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(await res.text(), "");
  assert.deepEqual(r2.calls, ["head:f/" + up.id]);
});

test("GET and HEAD: invalid ids are 404 missing with CORS and never touch R2", async () => {
  const { env, r2, uploads, deletes } = makeEnv();
  const badIds = [
    "short",
    "elevenchars",
    "abcdefghijklm",
    "abcdefghij.l",
    "abcdefghi$kl",
    "abcdefghij+l",
    "abcdefghij=l",
    "abcdefghij~l",
  ];
  for (const id of badIds) {
    const getRes = await worker.fetch(makeRequest(`/api/f/${id}`, "GET"), env);
    await expectError(getRes, 404, "missing", { cors: true });
    const headRes = await worker.fetch(makeRequest(`/api/f/${id}`, "HEAD"), env);
    await expectError(headRes, 404, "missing", { cors: true, head: true });
  }
  assert.equal(r2.calls.length, 0);
  assert.equal(uploads.calls.length, 0);
  assert.equal(deletes.calls.length, 0);
});

test("GET and HEAD: missing share is 404 missing with CORS", async () => {
  const { env, r2 } = makeEnv();
  const id = validId(99);
  const getRes = await worker.fetch(makeRequest(`/api/f/${id}`, "GET"), env);
  await expectError(getRes, 404, "missing", { cors: true });
  const headRes = await worker.fetch(makeRequest(`/api/f/${id}`, "HEAD"), env);
  await expectError(headRes, 404, "missing", { cors: true, head: true });
  assert.deepEqual(r2.calls, ["get:f/" + id, "head:f/" + id]);
  assert.equal(r2.store.size, 0);
});

test("GET and HEAD: age limit is 90 days, fresh passes and boundary or older is 404", async () => {
  const { env, r2 } = makeEnv();
  const now = Date.now();
  const body = gzipBody(30);
  const freshId = validId(1);
  const boundaryId = validId(2);
  const oldId = validId(3);
  r2.store.set("f/" + freshId, {
    bytes: body.slice(),
    uploaded: new Date(now - (90 * DAY_MS - 60_000)),
    customMetadata: { key: sha256("fresh") },
  });
  r2.store.set("f/" + boundaryId, {
    bytes: body.slice(),
    uploaded: new Date(now - 90 * DAY_MS),
    customMetadata: { key: sha256("boundary") },
  });
  r2.store.set("f/" + oldId, {
    bytes: body.slice(),
    uploaded: new Date(now - (90 * DAY_MS + 60_000)),
    customMetadata: { key: sha256("old") },
  });

  const fresh = await worker.fetch(makeRequest(`/api/f/${freshId}`, "GET"), env);
  assert.equal(fresh.status, 200);
  assert.deepEqual(new Uint8Array(await fresh.arrayBuffer()), body);
  const freshHead = await worker.fetch(makeRequest(`/api/f/${freshId}`, "HEAD"), env);
  assert.equal(freshHead.status, 200);
  assert.equal(await freshHead.text(), "");

  const boundary = await worker.fetch(makeRequest(`/api/f/${boundaryId}`, "GET"), env);
  await expectError(boundary, 404, "missing", { cors: true });
  const boundaryHead = await worker.fetch(makeRequest(`/api/f/${boundaryId}`, "HEAD"), env);
  await expectError(boundaryHead, 404, "missing", { cors: true, head: true });

  const old = await worker.fetch(makeRequest(`/api/f/${oldId}`, "GET"), env);
  await expectError(old, 404, "missing", { cors: true });
  const oldHead = await worker.fetch(makeRequest(`/api/f/${oldId}`, "HEAD"), env);
  await expectError(oldHead, 404, "missing", { cors: true, head: true });
});

test("GET and HEAD: R2 errors are 503 storage with CORS", async () => {
  const { env, r2 } = makeEnv();
  const up = await uploadOk(env, gzipBody(32));
  r2.failGet = true;
  const getRes = await worker.fetch(makeRequest(`/api/f/${up.id}`, "GET"), env);
  await expectError(getRes, 503, "storage", { cors: true });
  r2.failGet = false;
  r2.failHead = true;
  const headRes = await worker.fetch(makeRequest(`/api/f/${up.id}`, "HEAD"), env);
  await expectError(headRes, 503, "storage", { cors: true, head: true });
});

test("DELETE: correct key returns 204 with no CORS, then share is gone, works when SHARING is off", async () => {
  const { env, r2, deletes } = makeEnv();
  const up = await uploadOk(env, gzipBody(64));
  env.SHARING = "off";
  r2.calls.length = 0;
  const res = await worker.fetch(
    makeRequest(
      `/api/f/${up.id}?x=1`,
      "DELETE",
      { Origin: ORIGIN, "X-Share-Key": up.key, "CF-Connecting-IP": "203.0.113.5" },
    ),
    env,
  );
  assert.equal(res.status, 204);
  assert.equal(await res.text(), "");
  assertSecurityHeaders(res);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(deletes.calls, ["203.0.113.5"]);
  assert.deepEqual(r2.calls, [`head:f/${up.id}`, `delete:f/${up.id}`]);
  assert.equal(r2.store.has("f/" + up.id), false);

  const getAfter = await worker.fetch(makeRequest(`/api/f/${up.id}`, "GET"), env);
  await expectError(getAfter, 404, "missing", { cors: true });

  const delAgain = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": up.key }),
    env,
  );
  await expectError(delAgain, 404, "missing");
  assert.equal(deletes.calls.length, 2);
});

test("DELETE: wrong key or missing key is 403 key and leaves the share intact", async () => {
  const { env, r2, deletes } = makeEnv();
  const up = await uploadOk(env, gzipBody(64));
  const stored = r2.store.get("f/" + up.id);
  assert.ok(stored);

  const flipped = up.key.slice(0, 31) + (up.key[31] === "A" ? "B" : "A");
  const wrongKeys = [flipped, "x", up.key + "x", stored.customMetadata!.key];
  for (const key of wrongKeys) {
    const res = await worker.fetch(
      makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": key }),
      env,
    );
    await expectError(res, 403, "key");
    assert.equal(r2.store.has("f/" + up.id), true);
  }
  assert.equal(deletes.calls.length, 4);

  r2.calls.length = 0;
  const missing = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN }),
    env,
  );
  await expectError(missing, 403, "key");
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.has("f/" + up.id), true);

  const empty = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": "" }),
    env,
  );
  await expectError(empty, 403, "key");
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.has("f/" + up.id), true);
  assert.equal(deletes.calls.length, 6);

  const ok = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": up.key }),
    env,
  );
  assert.equal(ok.status, 204);
  assert.equal(r2.store.has("f/" + up.id), false);
});

test("DELETE: origin, limiter and id checks happen in order before R2", async () => {
  const { env, r2, deletes } = makeEnv();
  const up = await uploadOk(env, gzipBody(32));
  r2.calls.length = 0;
  deletes.mode = "deny";

  for (const origin of [null, "null", "https://evil.test"]) {
    const res = await worker.fetch(
      makeRequest(`/api/f/${up.id}`, "DELETE", {
        Origin: origin,
        "X-Share-Key": up.key,
      }),
      env,
    );
    await expectError(res, 403, "origin");
  }
  assert.equal(deletes.calls.length, 0);
  assert.equal(r2.calls.length, 0);

  const denied = await worker.fetch(
    makeRequest(`/api/f/short`, "DELETE", {
      Origin: ORIGIN,
      "X-Share-Key": "whatever",
      "CF-Connecting-IP": "203.0.113.77",
    }),
    env,
  );
  assert.equal(denied.status, 429);
  await expectError(denied, 429, "rate");
  assert.deepEqual(deletes.calls, ["203.0.113.77"]);
  assert.equal(r2.calls.length, 0);

  deletes.mode = "throw";
  const busy = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": up.key }),
    env,
  );
  await expectError(busy, 503, "busy");
  assert.equal(r2.calls.length, 0);

  deletes.mode = "normal";
  const badId = await worker.fetch(
    makeRequest(`/api/f/short`, "DELETE", { Origin: ORIGIN, "X-Share-Key": "whatever" }),
    env,
  );
  await expectError(badId, 404, "missing");
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.has("f/" + up.id), true);
});

test("DELETE: missing-id lookup is 404 missing; R2 errors are 503 storage", async () => {
  const { env, r2 } = makeEnv();
  const missingId = validId(77);
  const missing = await worker.fetch(
    makeRequest(`/api/f/${missingId}`, "DELETE", {
      Origin: ORIGIN,
      "X-Share-Key": "anything",
    }),
    env,
  );
  await expectError(missing, 404, "missing");
  assert.deepEqual(r2.calls, ["head:f/" + missingId]);

  const up = await uploadOk(env, gzipBody(32));
  r2.failHead = true;
  const headErr = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": up.key }),
    env,
  );
  await expectError(headErr, 503, "storage");
  assert.equal(r2.store.has("f/" + up.id), true);
  r2.failHead = false;

  r2.failDelete = true;
  const delErr = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": up.key }),
    env,
  );
  await expectError(delErr, 503, "storage");
  assert.equal(r2.store.has("f/" + up.id), true);
  r2.failDelete = false;

  const ok = await worker.fetch(
    makeRequest(`/api/f/${up.id}`, "DELETE", { Origin: ORIGIN, "X-Share-Key": up.key }),
    env,
  );
  assert.equal(ok.status, 204);
  assert.equal(r2.store.has("f/" + up.id), false);
});

test("DELETE: limiter allows 20, the 21st is 429 rate before id handling", async () => {
  const { env, r2, deletes } = makeEnv();
  for (let i = 0; i < 20; i++) {
    const res = await worker.fetch(
      makeRequest(`/api/f/short`, "DELETE", { Origin: ORIGIN, "X-Share-Key": "k" }),
      env,
    );
    await expectError(res, 404, "missing");
  }
  const res = await worker.fetch(
    makeRequest(`/api/f/short`, "DELETE", { Origin: ORIGIN, "X-Share-Key": "k" }),
    env,
  );
  await expectError(res, 429, "rate");
  assert.equal(deletes.calls.length, 21);
  assert.equal(r2.calls.length, 0);
});

test("405 method with Allow on /api/f and /api/f/<id>; OPTIONS gets no preflight", async () => {
  const { env, r2, uploads, deletes } = makeEnv();
  for (const method of ["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    const body = method === "GET" || method === "HEAD" ? null : gzipBody(32);
    const res = await worker.fetch(makeRequest("/api/f", method, {}, body), env);
    await expectError(res, 405, "method", {
      allow: "POST",
      head: method === "HEAD",
    });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  }
  const id = validId(5);
  for (const method of ["POST", "PUT", "PATCH", "OPTIONS"]) {
    const res = await worker.fetch(
      makeRequest(`/api/f/${id}`, method, { Origin: ORIGIN, "X-Share-Key": "k" }, gzipBody(32)),
      env,
    );
    await expectError(res, 405, "method", { allow: "GET, HEAD, DELETE" });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
    assert.equal(res.headers.get("access-control-allow-methods"), null);
    assert.equal(res.headers.get("access-control-allow-headers"), null);
    assert.equal(res.headers.get("access-control-max-age"), null);
  }
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.size, 0);
  assert.equal(uploads.calls.length, 0);
  assert.equal(deletes.calls.length, 0);
});

test("any other path is 404 missing; trailing slash or encoded char is another path", async () => {
  const { env, r2, uploads, deletes } = makeEnv();
  const paths = [
    "/",
    "/link/battle",
    "/api",
    "/api/",
    "/api/f/",
    "/api/fx",
    `/api/f/${validId(1)}/`,
    `/api/f/${validId(1)}/extra`,
    "/api/f//",
    "/api/f/%49D0000000001",
    "/api/f/ID000000000%31",
    "/api/f%2F",
    `/api/f/${validId(1)}%20`,
    `/api/g/${validId(1)}`,
  ];
  for (const path of paths) {
    const res = await worker.fetch(makeRequest(path, "GET"), env);
    await expectError(res, 404, "missing");
    const postRes = await worker.fetch(
      makeRequest(path, "POST", { Origin: ORIGIN }, gzipBody(32)),
      env,
    );
    await expectError(postRes, 404, "missing");
  }
  assert.equal(r2.calls.length, 0);
  assert.equal(r2.store.size, 0);
  assert.equal(uploads.calls.length, 0);
  assert.equal(deletes.calls.length, 0);

  const optionsRes = await worker.fetch(makeRequest("/link/battle", "OPTIONS"), env);
  await expectError(optionsRes, 404, "missing");
});

test("query strings are ignored on upload, read and delete", async () => {
  const { env, r2 } = makeEnv();
  const body = gzipBody(40);
  const up = await uploadOk(env, body, {}, "/api/f?from=test");
  const getRes = await worker.fetch(makeRequest(`/api/f/${up.id}?v=2&x=1`, "GET"), env);
  assert.equal(getRes.status, 200);
  assert.deepEqual(new Uint8Array(await getRes.arrayBuffer()), body);
  const delRes = await worker.fetch(
    makeRequest(`/api/f/${up.id}?delete=yes`, "DELETE", {
      Origin: ORIGIN,
      "X-Share-Key": up.key,
    }),
    env,
  );
  assert.equal(delRes.status, 204);
  assert.equal(r2.store.size, 0);
});
