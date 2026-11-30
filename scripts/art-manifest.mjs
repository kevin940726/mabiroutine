#!/usr/bin/env node
/**
 * Content-addressed art manifest.
 *
 * Hashes every top-level `items/*.webp` and `npc/*.webp` under `--source`, writes
 * `items|npc/<name>.<hash>.webp` copies under `<source>/art/`, and records the map
 * in `--manifest`. The app requests the `/art/` copies (immutable); the plain files
 * stay as the compat layer.
 *
 * Usage:
 *   node scripts/art-manifest.mjs --write
 *   node scripts/art-manifest.mjs --check
 *   node scripts/art-manifest.mjs --sabotage
 *
 * `--check` compares the canonical serialization, not just parsed values, so a
 * hand-reordered or reformatted manifest fails instead of being silently rewritten
 * by the next build. It normalizes CRLF because this repo checks out with
 * `core.autocrlf=true`; the generated file is pinned to LF by `.gitattributes`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HASH_LEN = 12;
const DEFAULT_SOURCE = "public";
const DEFAULT_MANIFEST = "src/data/artManifest.generated.json";

function argValue(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const source = argValue("--source", DEFAULT_SOURCE);
const manifestPath = argValue("--manifest", DEFAULT_MANIFEST);

function webpFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".webp"))
    .map((e) => e.name)
    .sort();
}

function hashFile(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, HASH_LEN);
}

function collect(sourceDir) {
  const items = {};
  const npcs = {};
  for (const name of webpFiles(path.join(sourceDir, "items"))) {
    const stem = name.slice(0, -".webp".length);
    items[stem] = hashFile(path.join(sourceDir, "items", name));
  }
  for (const name of webpFiles(path.join(sourceDir, "npc"))) {
    const stem = name.slice(0, -".webp".length);
    if (stem === "placeholder") continue;
    npcs[stem] = hashFile(path.join(sourceDir, "npc", name));
  }
  const sorted = (map) => Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]]));
  return { items: sorted(items), npcs: sorted(npcs) };
}

function canonical(sourceDir) {
  return collect(sourceDir);
}

function serialize(map) {
  return JSON.stringify({ items: map.items, npcs: map.npcs }, null, 2) + "\n";
}

function firstDiffLine(a, b) {
  const al = a.split("\n");
  const bl = b.split("\n");
  for (let i = 0; i < Math.max(al.length, bl.length); i += 1) {
    if (al[i] !== bl[i]) return { line: i + 1, got: al[i] ?? "<missing>", want: bl[i] ?? "<missing>" };
  }
  return null;
}

function compare(actual, expected) {
  const messages = [];
  for (const kind of ["items", "npcs"]) {
    const a = actual?.[kind] ?? {};
    const e = expected[kind];
    for (const key of Object.keys(e)) {
      if (!(key in a)) messages.push(`${kind}: missing ${key}`);
      else if (a[key] !== e[key]) messages.push(`${kind}: hash changed for ${key} (manifest ${a[key]}, source ${e[key]})`);
    }
    for (const key of Object.keys(a)) if (!(key in e)) messages.push(`${kind}: extra ${key}`);
  }
  if (actual?.items == null || actual?.npcs == null) messages.unshift("manifest must have items and npcs objects");
  return messages;
}

function check(sourceDir, file) {
  const expected = canonical(sourceDir);
  const wanted = serialize(expected);
  if (!fs.existsSync(file)) return { ok: false, messages: [`manifest missing: ${file}; run --write`] };
  const raw = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  if (raw === wanted) return { ok: true, messages: [], map: expected };
  let actual;
  try {
    actual = JSON.parse(raw);
  } catch (e) {
    return { ok: false, messages: [`manifest is not valid JSON: ${e.message}`] };
  }
  const diffs = compare(actual, expected);
  if (diffs.length) return { ok: false, messages: diffs };
  const d = firstDiffLine(raw, wanted);
  return {
    ok: false,
    messages: [
      `manifest is not canonical; run --write (first difference at line ${d?.line ?? "?"}: got ${JSON.stringify(d?.got)}, want ${JSON.stringify(d?.want)})`,
    ],
  };
}

function write(sourceDir, file) {
  const map = canonical(sourceDir);
  const art = path.join(sourceDir, "art");
  fs.rmSync(art, { recursive: true, force: true });
  for (const kind of ["items", "npc"]) {
    const bucket = kind === "npc" ? "npcs" : "items";
    const from = path.join(sourceDir, kind);
    const to = path.join(art, kind);
    fs.mkdirSync(to, { recursive: true });
    for (const name of webpFiles(from)) {
      const stem = name.slice(0, -".webp".length);
      if (kind === "npc" && stem === "placeholder") continue;
      const hash = map[bucket][stem];
      fs.copyFileSync(path.join(from, name), path.join(to, `${stem}.${hash}.webp`));
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, serialize(map));
  return map;
}

function sabotage() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "art-manifest-"));
  try {
    for (const kind of ["items", "npc"]) {
      const src = path.join(source, kind);
      if (fs.existsSync(src)) fs.cpSync(src, path.join(tmp, kind), { recursive: true });
    }
    const manifest = path.join(tmp, "artManifest.generated.json");
    fs.writeFileSync(manifest, serialize(collect(source)));
    const items = webpFiles(path.join(tmp, "items"));
    if (items.length === 0) {
      console.log("FAIL: no item art to sabotage");
      return 1;
    }
    const victim = items[0];
    const victimPath = path.join(tmp, "items", victim);
    const bytes = fs.readFileSync(victimPath);
    bytes[0] ^= 0xff;
    fs.writeFileSync(victimPath, bytes);
    const result = check(tmp, manifest);
    const stem = victim.slice(0, -".webp".length);
    const changed = result.messages.filter((m) => m.includes("hash changed"));
    if (result.ok || changed.length !== 1 || !changed[0].includes(stem)) {
      console.log(`FAIL: sabotage was not isolated to ${stem}: ${result.messages.join("; ")}`);
      return 1;
    }
    console.log(`ok: sabotage detected for ${stem}`);
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv.includes("--write")) {
  const map = write(source, manifestPath);
  console.log(`wrote ${manifestPath}: ${Object.keys(map.items).length} items, ${Object.keys(map.npcs).length} npcs`);
  console.log(`wrote ${path.join(source, "art")}/items and /npc`);
} else if (process.argv.includes("--sabotage")) {
  process.exit(sabotage());
} else {
  const result = check(source, manifestPath);
  if (result.ok) {
    console.log(`ok: art manifest matches ${source} (${Object.keys(result.map.items).length} items, ${Object.keys(result.map.npcs).length} npcs)`);
  } else {
    for (const message of result.messages) console.log(`FAIL: ${message}`);
    process.exit(1);
  }
}
