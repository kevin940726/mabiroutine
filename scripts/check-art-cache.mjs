#!/usr/bin/env node
/**
 * The art cache contract: `/art/` immutable, the two stale-hash rewrites, the
 * two Workbox routes before `/npc/`, and `CacheFirst` with `cacheableResponse`.
 *
 * A later edit that deletes the header or swaps the handler restores the daily
 * revalidation and the per-view NPC refetch silently; `test:budget` already owns
 * the request budget, so this check runs there and keeps the gate count at 19.
 * `--sabotage` mutates a temp root and requires every mutation to go red.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ART_HEADER = "public, max-age=31536000, immutable";
const PLAIN_HEADER = "public, max-age=86400, stale-while-revalidate=604800";

function check(root, quiet = false) {
  const fails = [];
  const ok = quiet ? () => {} : (msg) => console.log(`ok: ${msg}`);
  const fail = (msg) => fails.push(msg);
  const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

  let vercel;
  let vite;
  try {
    vercel = JSON.parse(read("vercel.json"));
  } catch (e) {
    return [`vercel.json: ${e.message}`];
  }
  try {
    vite = read("vite.config.ts");
  } catch (e) {
    return [`vite.config.ts: ${e.message}`];
  }

  const header = (source) => {
    const row = (vercel.headers ?? []).find((h) => h.source === source);
    return row?.headers?.find((h) => h.key === "Cache-Control")?.value ?? null;
  };
  const expectHeader = (source, value) => {
    const got = header(source);
    if (got === value) ok(`${source} -> ${value}`);
    else fail(`${source}: got ${JSON.stringify(got)}, want ${JSON.stringify(value)}`);
  };
  expectHeader("/art/(.*)", ART_HEADER);
  expectHeader("/items/(.*)", PLAIN_HEADER);
  expectHeader("/npc/(.*)", PLAIN_HEADER);

  const rewrites = vercel.rewrites ?? [];
  const itemRewrite = rewrites.find((r) => r.source === "/art/items/(.*)\\.([a-f0-9]{12})\\.webp");
  const npcRewrite = rewrites.find((r) => r.source === "/art/npc/(.*)\\.([a-f0-9]{12})\\.webp");
  if (itemRewrite?.destination === "/items/$1.webp") ok("item stale-hash rewrite -> /items/$1.webp");
  else fail(`item stale-hash rewrite: got ${JSON.stringify(itemRewrite)}, want source /art/items/(.*)\\.([a-f0-9]{12})\\.webp -> /items/$1.webp`);
  if (npcRewrite?.destination === "/npc/$1.webp") ok("npc stale-hash rewrite -> /npc/$1.webp");
  else fail(`npc stale-hash rewrite: got ${JSON.stringify(npcRewrite)}, want source /art/npc/(.*)\\.([a-f0-9]{12})\\.webp -> /npc/$1.webp`);

  const idx = (re) => {
    const m = vite.match(re);
    return m ? m.index : -1;
  };
  const placeholderIdx = idx(/url\.pathname === ['"]\/npc\/placeholder\.webp['"]/);
  const artIdx = idx(/url\.pathname\.startsWith\(['"]\/art\/['"]\)/);
  const npcIdx = idx(/url\.pathname\.startsWith\(['"]\/npc\/['"]\)/);
  if (placeholderIdx >= 0) ok("placeholder route present");
  else fail("placeholder route missing (url.pathname === /npc/placeholder.webp)");
  if (artIdx >= 0) ok("/art/ route present");
  else fail("/art/ route missing (url.pathname.startsWith('/art/'))");
  if (npcIdx >= 0) ok("/npc/ route present");
  else fail("/npc/ route missing");
  if (placeholderIdx >= 0 && npcIdx >= 0) {
    if (placeholderIdx < npcIdx) ok("placeholder route precedes /npc/");
    else fail("placeholder route must precede the /npc/ SWR route");
  }
  if (artIdx >= 0 && npcIdx >= 0) {
    if (artIdx < npcIdx) ok("/art/ route precedes /npc/");
    else fail("/art/ route must precede the /npc/ SWR route");
  }

  const block = (start, candidates) => {
    const end = candidates.filter((i) => i > start).sort((a, b) => a - b)[0] ?? vite.length;
    return vite.slice(start, end);
  };
  if (placeholderIdx >= 0) {
    const b = block(placeholderIdx, [artIdx, npcIdx]);
    if (b.includes("CacheFirst") && b.includes("art-placeholder") && b.includes("cacheableResponse")) {
      ok("placeholder route is CacheFirst with cacheableResponse");
    } else {
      fail("placeholder route must be CacheFirst with cacheName art-placeholder and cacheableResponse");
    }
  }
  if (artIdx >= 0) {
    const b = block(artIdx, [npcIdx]);
    const wanted = ["CacheFirst", "art-hashed", "maxEntries: 600", "cacheableResponse", "statuses: [0, 200]"];
    const missing = wanted.filter((s) => !b.includes(s));
    if (missing.length === 0) ok("/art/ route is CacheFirst (600 entries, cacheableResponse 0/200)");
    else fail(`/art/ route missing: ${missing.join(", ")}`);
  }

  return fails;
}

function sabotage() {
  const source = process.cwd();
  const cases = [
    ["art header removed", (v) => ({ ...v, headers: (v.headers ?? []).filter((h) => h.source !== "/art/(.*)") })],
    ["item rewrite removed", (v) => ({ ...v, rewrites: (v.rewrites ?? []).filter((r) => !String(r.source).startsWith("/art/items/")) })],
    [
      "rewrite source corrupted",
      (v) => ({
        ...v,
        rewrites: (v.rewrites ?? []).map((r) =>
          String(r.source).startsWith("/art/items/") ? { ...r, source: "/art/items/(.*)\\.webp" } : r
        ),
      }),
    ],
  ];
  const viteCases = [
    ["art handler swapped", (s) => s.replace(/(startsWith\('\/art\/'\),\s*handler: ')CacheFirst(')/, "$1NetworkFirst$2")],
    ["art cacheableResponse removed", (s) => s.replace(/\n\s*cacheableResponse: \{ statuses: \[0, 200\] \},/g, "")],
    ["placeholder route renamed", (s) => s.replace(/url\.pathname === '\/npc\/placeholder\.webp'/, "url.pathname === '/npc/placeholder2.webp'")],
  ];

  let bad = 0;
  for (const [name, mutate] of cases) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "art-cache-"));
    try {
      const vercel = JSON.parse(fs.readFileSync(path.join(source, "vercel.json"), "utf8"));
      fs.writeFileSync(path.join(tmp, "vercel.json"), JSON.stringify(mutate(vercel), null, 2) + "\n");
      fs.copyFileSync(path.join(source, "vite.config.ts"), path.join(tmp, "vite.config.ts"));
      const fails = check(tmp, true);
      if (fails.length === 0) {
        bad += 1;
        console.log(`FAIL: sabotage not detected: ${name}`);
      } else {
        console.log(`ok: sabotage detected: ${name}`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  for (const [name, mutate] of viteCases) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "art-cache-"));
    try {
      fs.copyFileSync(path.join(source, "vercel.json"), path.join(tmp, "vercel.json"));
      const before = fs.readFileSync(path.join(source, "vite.config.ts"), "utf8");
      const after = mutate(before);
      if (after === before) {
        bad += 1;
        console.log(`FAIL: sabotage mutation did nothing: ${name}`);
        continue;
      }
      fs.writeFileSync(path.join(tmp, "vite.config.ts"), after);
      const fails = check(tmp, true);
      if (fails.length === 0) {
        bad += 1;
        console.log(`FAIL: sabotage not detected: ${name}`);
      } else {
        console.log(`ok: sabotage detected: ${name}`);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return bad;
}

if (process.argv.includes("--sabotage")) {
  process.exit(sabotage() === 0 ? 0 : 1);
}
const fails = check(process.cwd());
for (const f of fails) console.log(`FAIL: ${f}`);
if (fails.length) process.exit(1);
if (!process.argv.includes("--check")) {
  const bad = sabotage();
  if (bad) process.exit(1);
}
console.log("art cache: all pass");
