/* eslint-disable no-console */
// The item-icon path: exactly what `itemIconPath` emits for every name shape the
// data actually contains, plus the manifest coverage the app depends on. Pure
// string/data test (no DOM, no store), run in the pnpm check gate.
//
// Why this exists: the encoding is a correctness detail with a SILENT failure
// mode in TWO directions, so it must not be left to a comment.
//
//   - The `+`: the 14 `+`-named items must spell it `%2B` in the URL. Vercel
//     404s a literal `+`, while Vite's dev static layer does the reverse and
//     answers its SPA fallback with HTML at 200, so a wrong spelling renders the
//     placeholder with no error in either environment. `vite.config.ts` has a
//     dev-only middleware for this; the assertions below are what keep the
//     emitted spelling fixed.
//   - The parens: `encodeURIComponent` leaves `(` and `)` LITERAL (they are RFC
//     3986 sub-delims, like `+`, but unlike `+` they are not normalized away —
//     Vercel resolves `…設計圖(3級).webp` to the file, measured 2026-10-02). So
//     the eleven `(3級)` names must stay with literal parens: escaping them to
//     `%28`/`%29` is a DIFFERENT and unverified path against the real server, and
//     would be a fix for a bug that does not exist. Asserting the literal parens
//     is what stops someone "tidying" them into percent-escapes.
//
// The rule a failure here enforces: percent-encode the RAW data spelling
// (`stripQty` first, never a `displayName`-folded form — see docs/item-icons.md),
// and do not hand-rewrite the result. A name with no manifest entry returns null;
// the coverage rule below makes every current shops/recipes art name loud.
import { itemArtUrl, itemIconPath, stripQty } from "@/lib/itemIcon";
import art from "@/data/artManifest.generated.json";
import shopsJson from "@/data/shops.json";
import recipesJson from "@/data/recipes.json";
import { CURRENCY_ART } from "@/lib/currency";

const hashes = art.items as Record<string, string>;

let bad = 0;
const ok = (msg: string) => console.log(`ok: ${msg}`);
const fail = (msg: string) => {
  bad += 1;
  console.log(`FAIL: ${msg}`);
};
/** Assert the path for `name` is EXACTLY `expected` (not a substring match). */
const expectPath = (name: string, expected: string, msg: string) =>
  itemIconPath(name) === expected ? ok(msg) : fail(`${msg} — got ${JSON.stringify(itemIconPath(name))}, want ${JSON.stringify(expected)}`);
/** Assert `itemArtUrl` spells a name + synthetic hash exactly as expected. */
const expectUrl = (name: string, hash: string, expected: string, msg: string) =>
  itemArtUrl(name, hash) === expected ? ok(msg) : fail(`${msg} — got ${JSON.stringify(itemArtUrl(name, hash))}, want ${JSON.stringify(expected)}`);
const hashedShape = /^\/art\/items\/.+\.[a-f0-9]{12}\.webp$/;

// --- the `+` refinement suffix -------------------------------------------------
// The regression this gate is built around: the path must carry `%2B`, and the
// files keep a literal `+` on disk (only the URL is encoded). The manifest is the
// authority for which names have art; the six below are the long-standing fixtures.
for (const name of ["皮革+", "高級木材+", "布料+", "高級生皮+", "高級布料+", "裝飾製作零件+"]) {
  const hash = hashes[name];
  if (!hash) {
    fail(`${name} has no manifest entry`);
    continue;
  }
  const path = itemArtUrl(name, hash);
  expectPath(name, path, `${name} uses its hashed art URL`);
  if (!hashedShape.test(path)) fail(`${name} must match /art/items/<name>.<12 hex>.webp`);
}
// Pin the encoding directly, independent of the current hash.
expectUrl("皮革+", "0123456789ab", "/art/items/%E7%9A%AE%E9%9D%A9%2B.0123456789ab.webp", "a `+` name is `%2B` in the URL, not a literal `+`");
expectUrl("高級木材+", "0123456789ab", "/art/items/%E9%AB%98%E7%B4%9A%E6%9C%A8%E6%9D%90%2B.0123456789ab.webp", "高級木材+ keeps its `%2B`");
// Guard the exact mechanism, not just the output: a `.replace(/%2B/g, "+")` would
// satisfy a naive check on the disk spelling, so assert the emitted string has no
// bare plus left in it.
const plus = itemIconPath("皮革+");
if (plus !== null && plus.includes("+")) {
  fail(`a raw path may not contain a bare '+': ${JSON.stringify(plus)}`);
} else {
  ok("the emitted `+` name path has no bare plus (it is `%2B`)");
}

// --- the other text the data carries: parens, spaces, slashes, non-ASCII ------
expectUrl(
  "武器製作台設計圖(3級)",
  "0123456789ab",
  "/art/items/%E6%AD%A6%E5%99%A8%E8%A3%BD%E4%BD%9C%E5%8F%B0%E8%A8%AD%E8%A8%88%E5%9C%96(3%E7%B4%9A).0123456789ab.webp",
  "half-width `(3級)` parens stay literal, not `%28`/`%29`",
);
const blueprint = "武器製作台設計圖(3級)";
if (hashes[blueprint]) expectPath(blueprint, itemArtUrl(blueprint, hashes[blueprint]), "a known `(3級)` name uses its hashed URL");
else fail(`${blueprint} has no manifest entry`);
expectUrl("鹽", "0123456789ab", "/art/items/%E9%B9%BD.0123456789ab.webp", "a pure-CJK name is percent-encoded");
expectUrl("a b", "0123456789ab", "/art/items/a%20b.0123456789ab.webp", "a space encodes to `%20`");
expectUrl("a/b", "0123456789ab", "/art/items/a%2Fb.0123456789ab.webp", "a slash encodes to `%2F`, never a raw separator");
expectUrl("a#b", "0123456789ab", "/art/items/a%23b.0123456789ab.webp", "a `#` encodes, so it cannot start a fragment");
expectUrl("a?b", "0123456789ab", "/art/items/a%3Fb.0123456789ab.webp", "a `?` encodes, so it cannot start a query");

// --- the shape rules around the encoding --------------------------------------
const holyWater = hashes["聖水"];
if (holyWater) expectPath("聖水 ×10", itemArtUrl("聖水", holyWater), "a trailing ` ×N` is stripped before the lookup");
else fail("聖水 has no manifest entry");
if (itemIconPath("") === null && itemIconPath("   ") === null && itemIconPath(undefined) === null && itemIconPath(null) === null) {
  ok("an empty, blank, undefined or null name yields null");
} else {
  fail("an empty, blank, undefined or null name must yield null");
}
if (itemIconPath("尚無圖示的項目") === null) {
  ok("a name with no manifest entry yields null (the CSS placeholder, no request)");
} else {
  fail("a name with no manifest entry must yield null");
}
// stripQty is exported for the callers; assert it too so the rule is stated once.
if (stripQty("聖水 ×10") === "聖水" && stripQty("聖水") === "聖水" && stripQty("聖水 ×100") === "聖水") {
  ok("stripQty removes only a trailing ` ×N`");
} else {
  fail("stripQty must remove only a trailing ` ×N`");
}

// --- coverage: every art name the current data can render ---------------------
// The same expression `ItemIcon` receives: `item.icon ?? item.name` for a shop row,
// `CURRENCY_ART[currency]` for a cost drawn as art, recipe keys/components for the
// material card. A future name without art fails here instead of rendering a silent
// placeholder; the count is reported so the docs can stay honest.
type ShopItem = { name?: string; icon?: string; cost?: { currency?: string } };
type ShopData = { towns?: { npcs?: { items?: ShopItem[] }[] }[] };
type RecipeRoute = { components?: { name?: string }[] };
type Recipe = { routes?: RecipeRoute[] };
const shops = shopsJson as unknown as ShopData;
const recipes = recipesJson as unknown as Record<string, Recipe>;
const names = new Set<string>();
const add = (name: unknown) => {
  if (typeof name !== "string") return;
  const trimmed = stripQty(name).trim();
  if (trimmed) names.add(trimmed);
};
for (const town of shops.towns ?? []) {
  for (const npc of town.npcs ?? []) {
    for (const item of npc.items ?? []) {
      add(item.icon ?? item.name);
      const currency = item.cost?.currency;
      if (currency && CURRENCY_ART[currency]) add(CURRENCY_ART[currency]);
    }
  }
}
for (const [name, entry] of Object.entries(recipes)) {
  add(name);
  for (const route of entry.routes ?? []) for (const component of route.components ?? []) add(component.name);
}
const missing = [...names].filter((name) => itemIconPath(name) === null).sort();
if (missing.length) {
  fail(`${missing.length} art name(s) have no manifest entry: ${missing.join(", ")}`);
} else {
  ok(`all ${names.size} art names resolve to a hashed URL`);
}

console.log(bad === 0 ? "item icon paths: all pass" : `item icon paths: ${bad} FAILED`);
process.exit(bad === 0 ? 0 : 1);
