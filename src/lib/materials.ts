import { CURATED_ORDER } from "@/data/curatedOrder";
import recipesJson from "@/data/recipes.json";
import shopsJson from "@/data/shops.json";

export type RouteKind =
  | "make"
  | "shop"
  | "barter"
  | "gather"
  | "quest"
  | "drop"
  | "disassemble";

export type RecipeRoute = {
  kind: RouteKind;
  station?: string;
  level?: string;
  skill?: string;
  npc?: string;
  town?: string;
  limit?: string;
  outQty?: number;
  /** whole-deal exchange count from shops.json limit.times (barter/shop
   *  legs only) — the explorer scales the 共需 line by this. */
  times?: number;
  /** gold per single item (shop only) — checkout total = price × qty */
  price?: number;
  /** cap scope from shops.json (default character) — planning metadata only;
   *  the tracker authority stays the structured scope */
  scope?: Scope;
  components?: { name: string; qty: number }[];
};

export type RecipeEntry = {
  verified: "tw" | "tw-ingame" | "missing";
  note?: string;
  routes: RecipeRoute[];
};

/** Merged route table: recipes.json owns make/gather/quest/drop routes;
 *  shops.json (the shopping DB) owns every shop + barter leg, synthesized
 *  below into route shape. Single read path for the whole engine —
 *  recipes.json carries no shop/barter routes at all. Synthesized-only
 *  items (barter-only products like 未加工黃金原石） enter as verified tw.
 *  Within-kind leg order follows shops.json (town-grouped file order);
 *  selection is rank-driven so only tie display order can shift. */
type ShopOption = {
  name: string;
  kind?: string;
  cost: { amount: number | null; currency?: string };
  get?: { amount: number };
  limit?: { times?: number; period?: "daily" | "weekly" };
  scope?: Scope;
};

const RECIPES = ((): Record<string, RecipeEntry> => {
  const base = recipesJson as unknown as Record<string, RecipeEntry>;
  const merged: Record<string, RecipeEntry> = {};
  for (const [item, e] of Object.entries(base)) {
    merged[item] = {
      ...e,
      routes: (e.routes ?? []).filter((r) => r.kind !== "shop" && r.kind !== "barter"),
    };
  }
  // Town-grouped since the 2026-10-06 conversion: towns → npcs → items.
  // The reader before that walked Object.entries in the old npc-keyed shape
  // and silently synthesized ZERO legs after the conversion (an array's
  // `.items` is undefined), turning every shop-sourced material into 找不到資料
  // while the grid — which reads through shops.ts — looked fine. The tripwire
  // in test:shops (twin probes) exists so a shape drift fails loudly next time.
  const shops = shopsJson as unknown as {
    towns?: Array<{ name: string; npcs?: Array<{ name: string; items?: ShopOption[] }> }>;
  };
  for (const t of shops.towns ?? []) {
    if (typeof t?.name !== "string" || !Array.isArray(t.npcs)) continue;
    const town = t.name;
    for (const shop of t.npcs) {
      if (typeof shop?.name !== "string" || !Array.isArray(shop.items)) continue;
      const npc = shop.name;
      for (const it of shop.items ?? []) {
        const kind = it.kind ?? "shop";
        if (kind !== "shop" && kind !== "barter") continue;
        const scope = it.scope ?? "character";
        const route: RecipeRoute = { kind, npc, town, outQty: 1, scope };
        if (it.limit) {
          const rebuilt = stringifyLimit(it.limit, scope);
          if (rebuilt !== null) route.limit = rebuilt;
          if (Number.isInteger(it.limit.times) && (it.limit.times ?? 0) >= 1) {
            route.times = it.limit.times as number;
          }
        }
        if (it.get && Number.isInteger(it.get.amount) && it.get.amount >= 1) {
          route.outQty = it.get.amount;
        }
        const currency = it.cost.currency ?? "gold";
        if (currency === "gold") {
          if (it.cost.amount !== null && it.cost.amount !== undefined) route.price = it.cost.amount;
        } else if (it.cost.amount !== null && it.cost.amount !== undefined) {
          route.components = [{ name: currency, qty: it.cost.amount }];
        }
        const entry = merged[it.name] ?? { verified: "tw" as const, routes: [] };
        entry.routes.push(route);
        merged[it.name] = entry;
      }
    }
  }
  return merged;
})();

/** Who a cap binds. account covers the 伺服器-suffixed caps (today exactly
 *  the perChar=false rows) and any future per-account cap. */
export type Scope = "character" | "account";


/** Rebuilt display cap from a structured limit. Exported for the shops gate,
 *  which checks every leg's carried display string against its own mechanics
 *  (twin lookup first; this fallback for legs the twin matcher finds
 *  ambiguous by design). */
export function stringifyLimit(limit: { times?: number; period?: string }, scope?: Scope): string | null {
  // Omitted times = uncapped (a bare 1 must be written out).
  if (limit.times == null) return null;
  const period = limit.period ?? "daily";
  const day = period === "daily" ? "日" : period === "weekly" ? "週" : null;
  const times: number = limit.times;
  if (day === null || !Number.isInteger(times) || times < 1) {
    console.warn(`shops.json: invalid limit, leg left uncapped: ${JSON.stringify(limit)}`);
    return null;
  }
  return `每${day} ${times} 次${scope === "account" ? " (伺服器)" : ""}`;
}


/** must(必換) > extra(推薦) > once(一次性/首次必換) > situational(視需求/別換). */
const PRIORITY_RANK: Record<string, number> = {
  must: 3,
  extra: 2,
  once: 1,
  situational: 0,
};

/** Standing rows sourced from shop options + the curated order list (not the
 *  retired file): one entry per barter leg carrying an id. Rank from the
 *  option priority, order from the list position — the same values the rows
 *  carried, parity-gated in test:shops. */
type StandingRow = { npc: string; giveName: string; getName: string; rank: number; order: number; priority: string };
const STANDING: StandingRow[] = (() => {
  const order = new Map((CURATED_ORDER as string[]).map((id, i) => [id, i]));
  const rows: StandingRow[] = [];
  const shops = shopsJson as unknown as {
    towns?: Array<{ name: string; npcs?: Array<{ name: string; items?: Array<{ name: string; kind?: string; id?: string; priority?: string; cost?: { currency?: string } }> }> }>;
  };
  for (const t of shops.towns ?? []) {
    if (typeof t?.name !== "string" || !Array.isArray(t.npcs)) continue;
    for (const shop of t.npcs) {
      if (typeof shop?.name !== "string" || !Array.isArray(shop.items)) continue;
      for (const it of shop.items) {
        if (it.kind !== "barter" || typeof it.id !== "string" || typeof it.priority !== "string") continue;
        rows.push({
          npc: shop.name,
          giveName: it.cost?.currency ?? "",
          getName: it.name,
          rank: PRIORITY_RANK[it.priority] ?? 0,
          order: order.get(it.id) ?? Number.MAX_SAFE_INTEGER,
          priority: it.priority,
        });
      }
    }
  }
  return rows;
})();

/** Standing of a barter leg: best tracked priority + earliest curated row.
 *  Null when the exchange isn't a tracked barter row. Reads shop options
 *  (id + priority) and the curated order list — the retired barter.json rows
 *  carried the same values, parity-gated in test:shops. */
export function barterStanding(item: string, npc?: string): {
  rank: number; index: number; priority: string | null;
} | null {
  if (!npc) return null;
  let best: { rank: number; index: number; priority: string | null } | null = null;
  for (const r of STANDING) {
    if (r.npc !== npc) continue;
    if (r.giveName !== item && r.getName !== item) continue;
    if (!best || r.rank > best.rank || (r.rank === best.rank && r.order < best.index)) {
      best = { rank: r.rank, index: r.order, priority: r.priority };
    }
  }
  return best;
}

/** "蘋果汁 ×1" -> { name: "蘋果汁", qty: 1 }; a bare name is one unit. */
export function parseItemQty(s: string): { name: string; qty: number } {
  const m = s.match(/^(.*?)\s*[×x]\s*(\d+)\s*$/);
  return m ? { name: m[1].trim(), qty: Number(m[2]) } : { name: s.trim(), qty: 1 };
}

/** The inverse of parseItemQty: a bare name for one unit, ` ×N` above it. */
export function formatItemQty(name: string, qty: number): string {
  return qty > 1 ? `${name} ×${qty}` : name;
}

export type ScrollTarget = { prefix: string; target: string; kind: "item" | "area" };

/** Split a quest-scroll name into its type prefix and what the quest asks for.
 *  The four item scrolls name the item; 討伐 scrolls name an area. */
export function scrollTarget(name: string): ScrollTarget | null {
  const m = /^(料理卷軸|採集卷軸|採礦卷軸|製作卷軸|討伐卷軸)：(.*)$/.exec(name);
  if (!m || !m[2]) return null;
  return { prefix: `${m[1]}：`, target: m[2], kind: m[1] === "討伐卷軸" ? "area" : "item" };
}

/**
 * Parenthesis width and spacing for display: half-width `( )` with a thin space before an
 * opening paren, which is the form the data already carries, the form the icon files are
 * named in, and the NARROWER of the two.
 *
 * This used to fold the other way, to full-width `（ ）`, on the reasoning that full
 * width is the TW convention. It was reversed because the width is the thing that
 * costs a layout: measured in the app's own font, one paren pair is 8.7px wider at the
 * tile name's 13px and 10.7px at the cost line's 16px, so a 12-character blueprint name
 * gains 17px back — 15% of the box a two-column phone tile gives it. That is the
 * difference between one line and two on the longest names, and those wraps are what
 * make the mobile grid's tile heights vary.
 *
 * The THIN SPACE (`\u2009`, ~2.7px at 13px) is the second half of the same read: a CJK
 * name runs straight into its `(3級)` with nothing between the ideograph and the bracket,
 * so `皮革加工設備設計圖(3級)` reads as one stacked block. A regular space is the wrong
 * token — it is ~4.5px and it creates a wrap opportunity at a point that is not a word
 * boundary, which is how a name that fits today starts breaking tomorrow. The thin space
 * is display-only and is NOT part of the data or the icon file names; see the lookup
 * rule below.
 *
 * It also removes a disagreement instead of adding one: every source is half-width
 * (`shops.json` and all 12 `公共/items/*(3級).webp` files, audited), so
 * folding for display was the only thing producing the wide form.
 *
 * `limitText` in `shops.ts` still GENERATES full-width `（伺服器）`; this function is
 * what now narrows it, so limits read half-width too. Limits take NO thin space, because
 * their parens wrap a trailing clause rather than suffixing a name (`每日 1 次(伺服器)`),
 * and a space there would push the count off its own qualifier. The rule below is what
 * keeps the two apart: the space needs a non-space character on both sides.
 *
 * Apply this at the render expression, never to a string that is about to be looked
 * up: `MaterialBreakdown` and `giveHasBreakdown` resolve material names against the
 * route table by exact key, and the route table is unfolded. Transforming a name
 * before that lookup would silently break the breakdown. The shop search runs BOTH
 * sides through here and then strips the thin space before comparing, so a name pasted
 * straight from the game — which has no space in it — still matches what is displayed.
 */
export function displayName(s: string): string {
  return s
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    // A thin space only where a name meets its own suffix: something non-space before,
    // something non-space after, and no existing spacing to double up. This deliberately
    // leaves `每日 1 次(伺服器)` alone, because the character before that `(` is a space.
    .replace(/(?<=\S)\((?=\S)/g, "\u2009(");
}

/** A limit string for display, with the account-scope tag removed.
 *
 *  `stringifyLimit` writes `每日 N 次 (伺服器)` for an account-scoped cap, but every
 *  surface that renders a limit ALSO renders the 伺服器 BADGE from the same flag
 *  (`serverShared`, wired to the same `perChar === false` / `scopeAccount` source), so
 *  the suffix is the same fact twice. The badge wins: it is a scannable mark at a fixed
 *  place on the title line, where the suffix is prose buried mid-string that vanishes
 *  the moment the limit line truncates. The shop tile already chose this way —
 *  `limitOf` strips `（伺服器）` and the tile prints the chip — so stripping here makes
 *  the tracker agree with it instead of inventing a second convention.
 *
 *  Parenthesised, both widths: `barterMeta.limit` is written half-width by
 *  `stringifyLimit`, while `shops.ts`'s `limitText` still generates the full-width
 *  `（伺服器）`, so both are matched. */
export function limitDisplay(s: string): string {
  return displayName(s).replace(/\s*[（(]伺服器[）)]/g, "");
}

/** Twin trade leg in the merged route table behind a barter-explorer row:
 *  the shops.json option for (npc, town, received item, outQty). Exact single
 *  match only — ambiguity returns null and the caller falls back to the
 *  carried display string. shops.json owns the mechanics, so a matched
 *  leg with no limit means uncapped (never "fall back"). Town is optional for
 *  older callers; without it two same-name NPCs' legs collide into null
 *  instead of matching the wrong town's leg. */
export function twinTradeLeg(npc: string, name: string, qty: number, town?: string): RecipeRoute | null {
  const entry = RECIPES[name];
  if (!entry) return null;
  const cands = (entry.routes ?? []).filter(
    (r) =>
      (r.kind === "barter" || r.kind === "shop") &&
      r.npc === npc &&
      (town === undefined || r.town === town) &&
      (r.outQty ?? 1) === qty
  );
  return cands.length === 1 ? cands[0] : null;
}

/** Whole-deal exchange count for a barter-explorer row: the shops.json twin
 *  leg's limit.times when an exact twin exists (a matched leg with no limit
 *  means uncapped — the row string is never consulted), else the row's own
 *  limit string ("每日 3 次" → 3, 一次性 → 1), else 1. */
export function dealTimes(npc: string, name: string, qty: number, rowLimit?: string, town?: string): number {
  const twin = twinTradeLeg(npc, name, qty, town);
  if (twin) return twin.times ?? 1;
  const m = rowLimit?.match(/(\d+)\s*次/);
  return m ? Number(m[1]) : 1;
}

const KIND_LABEL: Record<RouteKind, string> = {
  make: "製作",
  shop: "商店",
  barter: "以物易物",
  gather: "採集",
  quest: "任務獎勵",
  drop: "打怪掉落",
  disassemble: "分解裝備",
};

/** One-line acquisition descriptor for a chosen route. */
export function routeLabel(r: RecipeRoute): string {
  const bits: string[] = [];
  if (r.kind === "make") {
    if (r.station) bits.push(`${r.station}${r.level ? ` Lv.${r.level}` : ""}`);
    if (r.skill) bits.push(r.skill);
    if ((r.outQty ?? 1) > 1) bits.push(`1批出${r.outQty}`);
  } else {
    bits.push(KIND_LABEL[r.kind]);
    if (r.station) bits.push(r.station);
    if (r.npc) bits.push(`${r.npc}${r.town ? ` · ${r.town}` : ""}`);
    if (r.limit) bits.push(r.limit);
  }
  return bits.join(" · ");
}

// ---- Assumed paths (2026-09-12): starmoon-style 3-line plan ----------
// One assumed source per ingredient, no user planning: cheapest wins with a
// fixed kind rank; same-cost ties (shops, gather stations) show together.
// Rank: gather (all) > free-craft (make whose components all bottom out at
// gather) > barter must/extra/untracked (untracked counts as extra — only
// explicitly once/situational demote) > shop (all) > craft-fallback (make it
// yourself from bought mats beats one-shot sources: repeatable) >
// quest/drop/disassemble > barter once/situational. Barter ties: priority
// first, then earliest curated row.

export type AssumedLeaf =
  | { kind: "terminal"; routes: RecipeRoute[] }
  | { kind: "craft"; route: RecipeRoute };

function bestBarter(name: string, legs: RecipeRoute[]): RecipeRoute {
  const stood = legs.map((r) => {
    const s = barterStanding(name, r.npc);
    return { r, rank: s?.rank ?? PRIORITY_RANK.extra, index: s?.index ?? Number.MAX_SAFE_INTEGER };
  });
  stood.sort((a, b) => b.rank - a.rank || a.index - b.index);
  return stood[0].r;
}

/** True when the item can be reached through make chains from gather-only
 *  leaves — i.e. crafting it is free and uncapped (麵粉 ← 小麥 ← 收割). */
function bottomsAtGather(name: string, seen: Set<string>): boolean {
  if (seen.has(name)) return false;
  const entry = RECIPES[name];
  if (!entry || entry.verified === "missing" || entry.routes.length === 0) return false;
  if (entry.routes.some((r) => r.kind === "gather")) return true;
  const make = entry.routes.find((r) => r.kind === "make" && (r.components?.length ?? 0) > 0);
  if (!make) return false;
  const next = new Set(seen);
  next.add(name);
  return (make.components ?? []).every((c) => bottomsAtGather(c.name, next));
}

/** The make route the assumed path uses: the first that bottoms at gather
 *  (free craft), else the first make with components. Shared by the L1
 *  recipe and `assumeLeaf` so the rendered recipe and the assumed path can
 *  never pick different makes when an item has more than one. */
function assumedMake(name: string): RecipeRoute | undefined {
  const entry = RECIPES[name];
  if (!entry) return undefined;
  const makes = entry.routes.filter((r) => r.kind === "make" && (r.components?.length ?? 0) > 0);
  return (
    makes.find((m) => (m.components ?? []).every((c) => bottomsAtGather(c.name, new Set([name])))) ??
    makes[0]
  );
}

export function assumeLeaf(name: string, seen: Set<string> = new Set()): AssumedLeaf | null {
  const entry = RECIPES[name];
  if (!entry || entry.verified === "missing" || entry.routes.length === 0 || seen.has(name)) {
    return null;
  }
  const routes = entry.routes;
  const gather = routes.filter((r) => r.kind === "gather");
  if (gather.length > 0) return { kind: "terminal", routes: gather };
  const makes = routes.filter((r) => r.kind === "make" && (r.components?.length ?? 0) > 0);
  if (makes.some((m) => (m.components ?? []).every((c) => bottomsAtGather(c.name, new Set([name]))))) {
    return { kind: "craft", route: assumedMake(name)! };
  }
  const barters = routes.filter((r) => r.kind === "barter");
  const hi = barters.filter((r) => (barterStanding(name, r.npc)?.rank ?? PRIORITY_RANK.extra) >= PRIORITY_RANK.extra);
  if (hi.length > 0) return { kind: "terminal", routes: [bestBarter(name, hi)] };
  const shops = routes.filter((r) => r.kind === "shop");
  if (shops.length > 0) return { kind: "terminal", routes: shops };
  if (makes.length > 0) return { kind: "craft", route: assumedMake(name)! };
  const rest = routes.filter((r) => r.kind === "quest" || r.kind === "drop" || r.kind === "disassemble");
  if (rest.length > 0) return { kind: "terminal", routes: [rest[0]] };
  if (barters.length > 0) return { kind: "terminal", routes: [bestBarter(name, barters)] };
  return null;
}

export type PillFace = { npc: string; town?: string; limit?: string; price?: number };
export type PillSource = { faces: PillFace[]; skills: string[]; labels: string[] };

function emptyPill(): PillSource {
  return { faces: [], skills: [], labels: [] };
}

function dedupePill(p: PillSource): PillSource {
  return {
    faces: [...new Map(p.faces.map((f) => [`${f.npc}|${f.town ?? ""}|${f.limit ?? ""}|${f.price ?? ""}`, f])).values()],
    skills: [...new Set(p.skills)],
    labels: [...new Set(p.labels)],
  };
}

/** L2 pill: where this ingredient comes from, counts ignored. Craft chains
 *  resolve through to their terminal faces/skills (麵粉 → 收割）. */
export function pillFor(name: string, seen: Set<string> = new Set()): PillSource {
  if (seen.has(name)) return emptyPill();
  const leaf = assumeLeaf(name, seen);
  if (!leaf) return { ...emptyPill(), labels: ["找不到資料"] };
  if (leaf.kind === "craft") {
    const next = new Set(seen);
    next.add(name);
    const out = emptyPill();
    for (const c of leaf.route.components ?? []) {
      const p = pillFor(c.name, next);
      out.faces.push(...p.faces);
      out.skills.push(...p.skills);
      out.labels.push(...p.labels);
    }
    return dedupePill(out);
  }
  const [first] = leaf.routes;
  if (first.kind === "gather") {
    return { ...emptyPill(), skills: leaf.routes.map((r) => r.station ?? KIND_LABEL.gather) };
  }
  if (first.kind === "shop" || first.kind === "barter") {
    return {
      ...emptyPill(),
      faces: leaf.routes.filter((r) => r.npc).map((r) => ({ npc: r.npc!, town: r.town, limit: r.limit, price: r.price })),
    };
  }
  return { ...emptyPill(), labels: [routeLabel(first)] };
}

/** True when the assumed-path plan would render anything beyond echoing the
 *  give.
 *
 *  A make recipe counts (L1 + ingredient pills). A non-gather leaf counts when it
 *  has more than one assumed route (tie faces).
 *
 *  A barter leg counts only when the barter is the way in: if the item is also
 *  sold, rewarded, dropped or disassembled, the barter is one option among several
 *  and decomposing it would present a guess as the answer. Items reachable only by
 *  barter are the case worth showing, because the breakdown says what you hand
 *  over — real information, and the only thing to say about them. 18 of the 76
 *  barter give names were shut behind the lone-leg rule for this reason.
 *
 *  Reward and drop routes are what make this data-driven: 通關獎勵 is a `quest`
 *  route, 分解 is `disassemble`, and 打怪掉落 is `drop`, so an item the game hands
 *  out for clearing content is suppressed by the same test as a shop item. Where
 *  the data is missing that route, this cannot tell, which is why the reward-only
 *  items are curated in recipes.json rather than special-cased here.
 *
 *  Gather-only legs still stay shut: a lone 採集 pill is vacuous and says nothing
 *  the tile does not already. Mirrors assumedPlan's inputs. */
export function hasBreakdown(name: string): boolean {
  const entry = RECIPES[name];
  if (!entry || entry.verified === "missing" || entry.routes.length === 0) return false;
  if (entry.routes.some((r) => r.kind === "make" && (r.components?.length ?? 0) > 0)) return true;
  const leaf = assumeLeaf(name);
  if (!leaf) return false;
  if (leaf.kind === "craft") return true;
  if (leaf.routes.some((r) => r.kind === "gather")) return false;
  if (leaf.routes.some((r) => r.kind === "barter" && (r.components?.length ?? 0) > 0)) {
    return entry.routes.every((r) => r.kind === "barter");
  }
  return leaf.routes.length > 1;
}

/**
 * Narrower than hasBreakdown: barter is the ONLY way in, so the row's own tile is
 * the place the item is obtained.
 *
 * hasBreakdown is a union — a plain `make` recipe passes it on line 370, which is
 * most items — so it says "there is a breakdown worth showing", not "this item is
 * a barter". The distinction matters for anything that offers to *navigate* to the
 * item's shop row: on a craftable item that link points back at the tile you are
 * already on. Confirmed on 蘋果汁 (a `make` route, so no link) vs 凱琳特製全麥麵包
 * (synthesized from shops.json with barter-only legs, so the link is the way in).
 *
 * The test is hasBreakdown's own barter branch (line 376), lifted out so both read
 * the same rule. It stays a subset by construction: reaching it requires the
 * barter-with-components guard, so hasBarterOnlyRoute can never be true where
 * hasBreakdown is false.
 */
export function hasBarterOnlyRoute(name: string): boolean {
  const entry = RECIPES[name];
  if (!entry || entry.verified === "missing" || entry.routes.length === 0) return false;
  const leaf = assumeLeaf(name);
  if (!leaf) return false;
  // a make-roots item is a craft, never a barter-only one — the same guard
  // hasBreakdown applies before reading leaf.routes
  if (leaf.kind === "craft") return false;
  if (!leaf.routes.some((r) => r.kind === "barter" && (r.components?.length ?? 0) > 0)) return false;
  return entry.routes.every((r) => r.kind === "barter");
}

/**
 * The single barter leg that PRODUCES an item — "where can I get this".
 *
 * Distinct from hasBarterOnlyRoute, which only answers yes/no. A tile's trade line is
 * `give → get` on the reading row, so the item you want a shop link for is the GIVE,
 * and the leg that produces it belongs to a different merchant than the row you are
 * on.
 *
 * Returns at most one leg, and in the real data always exactly one: once
 * hasBarterOnlyRoute has filtered out anything with a gold route, no item has a
 * second producer (verified across the whole dataset with barterProducers over every
 * shops.json barter get-name — the multi-producer case does not occur). A list API
 * would be dead shape, so the caller reads [0] or gets nothing.
 *
 * Empty when the item is not barter-only, so the caller's "does this need a link"
 * question and its "where does it go" question are the same call.
 */
export function barterProducers(name: string): RecipeRoute[] {
  if (!hasBarterOnlyRoute(name)) return [];
  const leaf = assumeLeaf(name);
  if (!leaf || leaf.kind === "craft") return [];
  // bestBarter ranks by curated standing (must/extra before once/situational, then
  // authored order), so if the data ever grows a second leg the best still wins.
  const legs = leaf.routes.filter((r) => r.kind === "barter" && r.npc);
  return [...legs].sort((a, b) => {
    const sa = barterStanding(name, a.npc);
    const sb = barterStanding(name, b.npc);
    const ra = sa?.rank ?? PRIORITY_RANK.extra;
    const rb = sb?.rank ?? PRIORITY_RANK.extra;
    if (ra !== rb) return rb - ra;
    return (sa?.index ?? Number.MAX_SAFE_INTEGER) - (sb?.index ?? Number.MAX_SAFE_INTEGER);
  });
}

/** Every ingredient behind an item's make recipes, with the path that reaches it.
 *
 *  The shop search uses this to find a barter row by what its cost is made of,
 *  not only by the cost's own name. Only `make` components are followed: a
 *  `shop` or `barter` leg is an acquisition trade, not a recipe, and an item
 *  can have several (愛心幣 has three), so following one would be arbitrary and
 *  following all would be noise. The path is root-first and is how the result
 *  names the NEAREST match when a query hits more than one ingredient.
 *
 *  Memoized: the route table is module data and never changes.
 */
const craftTreeCache = new Map<string, Map<string, string[]>>();

export function craftTree(name: string): Map<string, string[]> {
  const hit = craftTreeCache.get(name);
  if (hit) return hit;
  const out = new Map<string, string[]>();
  const walk = (item: string, path: string[]) => {
    for (const route of RECIPES[item]?.routes ?? []) {
      if (route.kind !== "make") continue;
      for (const c of route.components ?? []) {
        if (path.includes(c.name)) continue;
        const next = [...path, c.name];
        const prev = out.get(c.name);
        if (!prev || next.length < prev.length) out.set(c.name, next);
        walk(c.name, next);
      }
    }
  };
  walk(name, [name]);
  craftTreeCache.set(name, out);
  return out;
}

export type AssumedPlan = {
  title: string;
  directs: { name: string; qty: number }[];
  showRecipe: boolean;
  /** L2: one pill per direct ingredient, counts ignored. */
  pills: { item: string; pill: PillSource }[];
  /** L3: deeply flattened whole-deal terminal totals (per-1 walk × the
   *  row's exchange limit; barter costs × ceil exchanges, no prorating —
   *  surplus stays silent; over-cap needs unflagged). */
  totals: { name: string; qty: number }[];
  /** L3 gold estimate: price × qty summed over terminal shop-gold legs. */
  gold: number;
  problems: { name: string; status: string }[];
};

/** Full 3-line plan for a give ("沙威瑪 ×1", whole deal × times). L1 stays
 *  the ×1 direct recipe; L2 pills assume one path per ingredient; L3 sums
 *  what the whole deal needs (e.g. 每日 3 次 → 3×). */
export function assumedPlan(give: string, times = 1): AssumedPlan {
  const { name, qty } = parseItemQty(give);
  const deal = Number.isInteger(times) && times > 1 ? times : 1;
  const entry = RECIPES[name];
  const problems: { name: string; status: string }[] = [];
  if (!entry || entry.verified === "missing" || entry.routes.length === 0) {
    return {
      title: "", directs: [], showRecipe: false,
      pills: [{ item: name, pill: { faces: [], skills: [], labels: ["找不到資料"] } }],
      totals: [{ name, qty: qty * deal }],
      gold: 0,
      problems: [{ name, status: !entry ? "unknown" : "missing" }],
    };
  }
  const make = assumedMake(name);
  const directs: { item: string; qty: number }[] = make
    ? (make.components ?? []).map((c) => ({
        item: c.name,
        qty: c.qty * Math.ceil(qty / (make.outQty ?? 1)),
      }))
    : [{ item: name, qty }];
  const totals = new Map<string, number>();
  const add = (n: string, q: number) => totals.set(n, (totals.get(n) ?? 0) + q);
  let gold = 0;
  const walk = (n: string, q: number, seen: Set<string>) => {
    if (seen.has(n)) {
      problems.push({ name: n, status: "cycle" });
      add(n, q);
      return;
    }
    const leaf = assumeLeaf(n, seen);
    if (!leaf) {
      problems.push({ name: n, status: "unknown" });
      add(n, q);
      return;
    }
    if (leaf.kind === "craft") {
      const batches = Math.ceil(q / (leaf.route.outQty ?? 1));
      const next = new Set(seen);
      next.add(n);
      for (const c of leaf.route.components ?? []) walk(c.name, c.qty * batches, next);
      return;
    }
    const [first] = leaf.routes;
    if ((first.kind === "barter" || first.kind === "shop") && (first.components?.length ?? 0) > 0) {
      const ex = Math.ceil(q / (first.outQty ?? 1));
      for (const c of first.components ?? []) add(c.name, c.qty * ex);
      return;
    }
    if (first.kind === "shop" && (first.price ?? 0) > 0) {
      gold += first.price! * q;
    }
    add(n, q);
  };
  const seen = new Set<string>();
  for (const d of directs) walk(d.item, d.qty * deal, seen);
  return {
    title: make ? `材料 · 以${name}一份計` : "",
    directs: directs.map((d) => ({ name: d.item, qty: d.qty })),
    showRecipe: !!make,
    pills: directs.map((d) => ({ item: d.item, pill: pillFor(d.item) })),
    totals: [...totals.entries()].map(([n, q]) => ({ name: n, qty: q })),
    gold,
    problems,
  };
}
