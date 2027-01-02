// mabiroutine-link-web: the upload worker for shared fights.
// Stores one gzip file per share (opaque bytes) in R2 and serves it back.

interface R2ObjectLike {
  uploaded?: Date | string | number | null;
  customMetadata?: Record<string, string>;
  body?: ReadableStream<Uint8Array> | null;
}

interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array,
    options?: { customMetadata?: Record<string, string> },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  delete(key: string): Promise<unknown>;
}

interface RateLimiterLike {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
  SHARING?: string;
  SHARES: R2BucketLike;
  UPLOADS: RateLimiterLike;
  DELETES: RateLimiterLike;
}

const MAX_BYTES = 150 * 1024;
const MIN_BYTES = 20;
const SHARE_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{12}$/;

function securityHeaders(): Headers {
  const headers = new Headers();
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "default-src 'none'");
  return headers;
}

function errorResponse(
  status: number,
  word: string,
  options?: { cors?: boolean; allow?: string; head?: boolean },
): Response {
  const headers = securityHeaders();
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  if (options?.cors) headers.set("Access-Control-Allow-Origin", "*");
  if (options?.allow) headers.set("Allow", options.allow);
  const body = options?.head ? null : JSON.stringify({ error: word });
  return new Response(body, { status, headers });
}

function isExpired(uploaded: unknown, now: number): boolean {
  let ms: number;
  if (uploaded instanceof Date) {
    ms = uploaded.getTime();
  } else if (typeof uploaded === "number" || typeof uploaded === "string") {
    ms = new Date(uploaded).getTime();
  } else {
    return true;
  }
  if (!Number.isFinite(ms)) return true;
  return now - ms >= SHARE_AGE_MS;
}

/** Who is counted. One household or phone has a whole IPv6 /64, so that is one visitor. */
function rateLimitKey(address: string | null): string {
  const raw = address?.trim();
  if (!raw) return "unknown";
  if (!raw.includes(":")) return raw;
  let host: string;
  try {
    host = new URL(`http://[${raw}]`).hostname.slice(1, -1); // one spelling for each address
  } catch {
    return raw;
  }
  const [left, right] = host.split("::").map((side) => (side ? side.split(":") : []));
  const zeros = right ? Array<string>(8 - left.length - right.length).fill("0") : [];
  return [...left, ...zeros, ...(right ?? [])].slice(0, 4).join(":");
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) return;
  try {
    await body.cancel();
  } catch {
    // best effort only
  }
}

async function readLimited(
  body: ReadableStream<Uint8Array> | null,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const result = await reader.read();
    if (result.done) break;
    const chunk = result.value;
    total += chunk.byteLength;
    if (total > MAX_BYTES) {
      try {
        await reader.cancel();
      } catch {
        // best effort only
      }
      return null;
    }
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function handleUpload(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (env.SHARING !== "on") return errorResponse(503, "off");

  if (request.headers.get("Origin") !== url.origin) {
    return errorResponse(403, "origin");
  }

  const key = rateLimitKey(request.headers.get("CF-Connecting-IP"));
  let allowed: boolean;
  try {
    const result = await env.UPLOADS.limit({ key });
    allowed = result !== null && result !== undefined && result.success === true;
  } catch {
    return errorResponse(503, "busy");
  }
  if (!allowed) return errorResponse(429, "rate");

  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    const trimmed = declared.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > MAX_BYTES) {
      await cancelBody(request.body);
      return errorResponse(413, "size");
    }
  }

  let bytes: Uint8Array | null;
  try {
    bytes = await readLimited(request.body);
  } catch {
    return errorResponse(415, "type");
  }
  if (bytes === null) return errorResponse(413, "size");

  if (
    bytes.byteLength < MIN_BYTES ||
    bytes[0] !== 0x1f ||
    bytes[1] !== 0x8b ||
    bytes[2] !== 0x08
  ) {
    return errorResponse(415, "type");
  }

  const id = base64url(crypto.getRandomValues(new Uint8Array(9)));
  const secret = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const keyHash = await sha256Hex(secret);

  try {
    await env.SHARES.put("f/" + id, bytes, {
      customMetadata: { key: keyHash },
    });
  } catch {
    return errorResponse(503, "storage");
  }

  const headers = securityHeaders();
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify({ id, key: secret }), {
    status: 201,
    headers,
  });
}

async function handleRead(
  env: Env,
  id: string,
  head: boolean,
): Promise<Response> {
  try {
    const object = head
      ? await env.SHARES.head("f/" + id)
      : await env.SHARES.get("f/" + id);
    if (!object || isExpired(object.uploaded, Date.now())) {
      return errorResponse(404, "missing", { cors: true, head });
    }

    const headers = securityHeaders();
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Disposition", "attachment");
    headers.set("Cache-Control", "public, max-age=300");
    if (head) return new Response(null, { status: 200, headers });
    return new Response(object.body ?? null, { status: 200, headers });
  } catch {
    return errorResponse(503, "storage", { cors: true, head });
  }
}

async function handleDelete(
  request: Request,
  env: Env,
  url: URL,
  id: string,
): Promise<Response> {
  if (request.headers.get("Origin") !== url.origin) {
    return errorResponse(403, "origin");
  }

  const key = rateLimitKey(request.headers.get("CF-Connecting-IP"));
  let allowed: boolean;
  try {
    const result = await env.DELETES.limit({ key });
    allowed = result !== null && result !== undefined && result.success === true;
  } catch {
    return errorResponse(503, "busy");
  }
  if (!allowed) return errorResponse(429, "rate");

  if (!ID_RE.test(id)) return errorResponse(404, "missing");

  const presented = request.headers.get("X-Share-Key");
  if (presented === null || presented === "") {
    return errorResponse(403, "key");
  }

  const presentedHash = await sha256Hex(presented);

  let object: R2ObjectLike | null;
  try {
    object = await env.SHARES.head("f/" + id);
  } catch {
    return errorResponse(503, "storage");
  }
  if (!object) return errorResponse(404, "missing");

  const storedHash = object.customMetadata?.key ?? "";
  if (!constantTimeEqual(presentedHash, storedHash)) {
    return errorResponse(403, "key");
  }

  try {
    await env.SHARES.delete("f/" + id);
  } catch {
    return errorResponse(503, "storage");
  }

  const headers = securityHeaders();
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 204, headers });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  // Encoded paths never match a route.
  if (path.includes("%")) return errorResponse(404, "missing");

  if (path === "/api/f") {
    if (method === "POST") return handleUpload(request, env, url);
    return errorResponse(405, "method", { allow: "POST" });
  }

  if (path.startsWith("/api/f/")) {
    const rest = path.slice("/api/f/".length);
    // A trailing slash or an extra segment is another path.
    if (rest === "" || rest.includes("/")) {
      return errorResponse(404, "missing");
    }
    if (method === "GET" || method === "HEAD") {
      const head = method === "HEAD";
      if (!ID_RE.test(rest)) {
        return errorResponse(404, "missing", { cors: true, head });
      }
      return handleRead(env, rest, head);
    }
    if (method === "DELETE") return handleDelete(request, env, url, rest);
    return errorResponse(405, "method", { allow: "GET, HEAD, DELETE" });
  }

  return errorResponse(404, "missing");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await route(request, env);
    if (request.method === "HEAD") {
      return new Response(null, { status: response.status, headers: response.headers });
    }
    return response;
  },
};
