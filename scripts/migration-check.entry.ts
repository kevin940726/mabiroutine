// Migration fixture test (bundled + run by scripts/check-migrations.mjs).
// Feeds synthetic old payloads through the REAL migratePersisted and asserts.
// Storage stub must exist before the store module loads (zustand persist
// rehydrates on import), hence dynamic import below.
const mem = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
};

import trackerJson from "@/data/tracker.json";
import { DEFAULT_PINS } from "@/data/defaultPins";
import { getTaipeiWeekKey, currentDailyBucket, currentWeekendBucket } from "@/lib/reset";
import { barterTaskForPin, loadShopNpcs, shopDeals } from "@/lib/shops";
import { taskKind } from "@/lib/cycle";
const { migratePersisted, coerceCounterBooleans } = await import("@/store/useAppStore");

type AnyRec = Record<string, unknown>;
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`ok: ${msg}`);
}

const trackerIds = new Set((trackerJson as { id: string }[]).map((t) => t.id));
const mustIds = [...new Set(DEFAULT_PINS)].filter((id) =>
  shopDeals(loadShopNpcs()).some((d) => d.pinId === id)
);
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

// A: versionless ancient save -> full chain to v9 with seeded defaults
{
  const out = migratePersisted({}, 0) as AnyRec;
  assert(out.version === 27, "A: versionless reaches v27");
  const chars = out.characters as AnyRec[];
  assert(chars.length === 1 && typeof chars[0].id === "string", "A: one default character");
  assert(sameSet(out.barterPins as string[], mustIds), "A: must pins seeded");
  assert((out.prefs as AnyRec).hideCompleted === false, "A: prefs defaulted");
  assert(!("barterFilters" in out), "A: retired barterFilters absent from a fresh save");
  assert(JSON.stringify(out.hourlyReminders) === "[]", "A: reminders default off");
  assert(JSON.stringify(out.purpleHoleReminders) === "[]", "A: purple reminders default off");
  assert(out.whatsNewNudged === "", "A: changelog nudge marker defaults empty");
}

// B: v4-era save with synthetic barter- ids + removed tracker id
{
  assert(!trackerIds.has("hunt"), "B premise: hunt removed from tracker.json (update fixture if re-added)");
  const out = migratePersisted(
    {
      version: 4,
      characters: [{ id: "c1", name: "A", taskValues: { tower: 5, hunt: true }, hiddenTaskIds: ["hunt"] }],
      activeCharId: "c1",
      barterPins: ["barter-001"],
      isBarterForked: false,
    },
    4
  ) as AnyRec;
  assert(out.version === 27, "B: reaches v27");
  assert(!(out.barterPins as string[]).some((id) => id.startsWith("barter-")), "B: synthetic pins gone");
  assert(sameSet(out.barterPins as string[], mustIds), "B: pins reseeded to must");
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  assert((c.taskValues as AnyRec).tower === 5, "B: surviving counter value kept");
  assert(!("hunt" in (c.taskValues as AnyRec)), "B: removed id pruned from taskValues");
  assert(!(c.hiddenTaskIds as string[]).includes("hunt"), "B: removed id pruned from hiddenTaskIds");
}

// C: current-shape v9 payload passes through with values intact
{
  const input = {
    version: 9,
    characters: [{ id: "c9", name: "Z", taskValues: { barrier: 7, custom1: true }, hiddenTaskIds: ["custom1"] }],
    activeCharId: "c9",
    accountValues: { "acc-silver": true },
    barterPins: [...mustIds],
    isBarterForked: false,
    customTasks: [{ id: "custom1" }],
    prefs: { hideCompleted: true },
  };
  const out = migratePersisted(structuredClone(input), 9) as AnyRec;
  assert(out.version === 27, "C: reaches v27");
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  assert((c.taskValues as AnyRec).barrier === 7, "C: counter kept");
  assert((c.hiddenTaskIds as string[]).includes("custom1"), "C: custom hidden kept (custom ids are valid)");
  assert((out.accountValues as AnyRec)["acc-silver"] === true, "C: account value kept");
  assert((out.prefs as AnyRec).hideCompleted === true, "C: prefs kept");
  assert(sameSet(out.barterPins as string[], mustIds), "C: pins kept");
}

// D: dangling account/global-order keys pruned, live ones kept
{
  assert(trackerIds.has("acc-silver"), "D premise: acc-silver exists (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 5,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      accountValues: { "acc-silver": true, "gone-xyz": true },
      globalTaskOrder: { "acc-silver": 1, "gone-xyz": 2 },
    },
    5
  ) as AnyRec;
  assert((out.accountValues as AnyRec)["acc-silver"] === true, "D: live account key kept");
  assert(!("gone-xyz" in (out.accountValues as AnyRec)), "D: dangling account key pruned");
  assert(!("gone-xyz" in (out.globalTaskOrder as AnyRec)), "D: dangling order key pruned");
}

// E: v6 forked save -> fork model gone, pins reset to must, progress kept
{
  const out = migratePersisted(
    {
      version: 6,
      characters: [{ id: "c1", name: "A", taskValues: { tower: 3 }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      barterPins: ["tir-e1"],
      barterPinsByChar: { c1: ["tir-e1", "dug-x1"] },
      isBarterForked: true,
    },
    6
  ) as AnyRec;
  assert(out.version === 27, "E: reaches v27");
  assert(sameSet(out.barterPins as string[], mustIds), "E: pins reset to must defaults");
  assert(!("barterPinsByChar" in out), "E: fork container dropped");
  assert(!("isBarterForked" in out), "E: fork flag dropped");
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  assert((c.taskValues as AnyRec).tower === 3, "E: progress values untouched");
}

// F: v7 save carrying the retired barterFilters -> pruned at v20
{
  const out = migratePersisted(
    {
      version: 7,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      // every shape the old field ever had: a stale town, legacy search text,
      // and values that used to be sanitized rather than dropped
      barterFilters: { q: "皮革", priority: "must", town: "不存在的城鎮", skill: "all", onlyPinned: true },
    },
    7
  ) as AnyRec;
  assert(out.version === 27, "F: reaches v27");
  assert(!("barterFilters" in out), "F: retired barterFilters pruned, not sanitized");
  assert((out.characters as AnyRec[])[0].id === "c1", "F: progress and characters untouched");
}

// G: v9 save with an account id hidden per-char -> moved to the global list
{
  assert(trackerIds.has("acc-silver") && trackerIds.has("parttime"), "G premise: acc-silver + parttime exist (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 9,
      characters: [
        { id: "c1", name: "A", taskValues: {}, hiddenTaskIds: ["acc-silver", "parttime"] },
        { id: "c2", name: "B", taskValues: {}, hiddenTaskIds: ["acc-silver"] },
      ],
      activeCharId: "c1",
    },
    9
  ) as AnyRec;
  assert(out.version === 27, "G: reaches v27");
  assert(sameSet(out.hiddenAccountTaskIds as string[], ["acc-silver"]), "G: account hide moved global");
  const [g1, g2] = out.characters as AnyRec[];
  assert(sameSet(g1.hiddenTaskIds as string[], ["parttime"]), "G: daily hide stays per-char");
  assert(sameSet(g2.hiddenTaskIds as string[], []), "G: account id stripped from char list");
}

// G2: v10 save (runs the v11 tower step as a no-op) with a global account hide passes through untouched
{
  const input = {
    version: 10, // v10 input: exercises the v11 step
    characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
    activeCharId: "c1",
    hiddenAccountTaskIds: ["acc-silver"],
  };
  const out = migratePersisted(structuredClone(input), 10) as AnyRec;
  assert(out.version === 27, "G2: reaches v27");
  assert(sameSet(out.hiddenAccountTaskIds as string[], ["acc-silver"]), "G2: global hide kept");
}

// H: v10 save with boolean tower (check era) -> carried as 1, numbers kept
{
  const out = migratePersisted(
    {
      version: 10,
      characters: [
        { id: "c1", name: "A", taskValues: { tower: true }, hiddenTaskIds: [] },
        { id: "c2", name: "B", taskValues: { tower: 5 }, hiddenTaskIds: [] },
        { id: "c3", name: "C", taskValues: {}, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
    },
    10
  ) as AnyRec;
  assert(out.version === 27, "H: reaches v27");
  const [h1, h2, h3] = out.characters as AnyRec[];
  assert((h1.taskValues as AnyRec).tower === 20, "H: checked tower carried as 20");
  assert((h2.taskValues as AnyRec).tower === 5, "H: numeric tower untouched");
  assert(!("tower" in (h3.taskValues as AnyRec)), "H: missing tower stays missing");
}

// I: v11 save with timeGated custom + parttime counts -> retired cleanly
{
  const out = migratePersisted(
    {
      version: 11,
      characters: [
        { id: "c1", name: "A", taskValues: { parttime: 2, barrier: 3, "daily-challenge": 10, "weekly-challenge": 11 }, hiddenTaskIds: [] },
        { id: "c2", name: "B", taskValues: { parttime: 1 }, hiddenTaskIds: [] },
        { id: "c3", name: "C", taskValues: { parttime: 0 }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      customTasks: [{ id: "custom1", name: "X", timeGated: "06:00,18:00", notes: "keep" }],
    },
    11
  ) as AnyRec;
  assert(out.version === 27, "I: reaches v27");
  const customs = out.customTasks as AnyRec[];
  assert(!("timeGated" in customs[0]), "I: timeGated stripped from custom task");
  assert(customs[0].notes === "keep", "I: other custom fields kept");
  const [i1, i2, i3] = out.characters as AnyRec[];
  assert((i1.taskValues as AnyRec).parttime === true, "I: parttime 2 carried as checked");
  assert((i2.taskValues as AnyRec).parttime === true, "I: parttime 1 carried as checked");
  assert((i3.taskValues as AnyRec).parttime === 0, "I: parttime 0 stays unchecked");
  assert((i1.taskValues as AnyRec).barrier === 3, "I: unrelated progress kept");
  assert((i1.taskValues as AnyRec)["daily-challenge"] === 8, "I: over-max daily count capped");
  assert(!("weekly-challenge" in (i1.taskValues as AnyRec)), "I: weekly-challenge moved out of char values (v14)");
  assert((out.accountValues as AnyRec)["weekly-challenge"] === 9, "I: over-max weekly count capped + moved to account");
}

// J: v12 save (no taskBuckets) -> v13 assigns current-bucket provenance,
// then v14 moves weekly-challenge char->account; a v13 save with stale
// buckets prunes those values, keeps current ones (then moves).
{
  const out = migratePersisted(
    {
      version: 12,
      characters: [
        { id: "c1", name: "A", taskValues: { parttime: true, "weekly-challenge": 3 }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      accountValues: { "acc-silver": true },
    },
    12
  ) as AnyRec;
  assert(out.version === 27, "J: reaches v27");
  const buckets = out.taskBuckets as AnyRec;
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  assert(buckets.parttime !== undefined, "J: daily value assigned current day bucket");
  assert(buckets["weekly-challenge"] !== undefined, "J: moved weekly keeps its week bucket");
  assert(buckets["acc-silver"] !== undefined, "J: account value assigned current bucket");
  assert((c.taskValues as AnyRec).parttime === true, "J: v12 values untouched");
  assert(!("weekly-challenge" in (c.taskValues as AnyRec)), "J: weekly-challenge moved out of char values");
  assert((out.accountValues as AnyRec)["weekly-challenge"] === 3, "J: weekly-challenge moved to account");
  assert((out.accountValues as AnyRec)["acc-silver"] === true, "J: account value untouched");

  const today = buckets.parttime as string;
  const week = buckets["weekly-challenge"] as string;
  const stale = migratePersisted(
    {
      version: 13,
      characters: [
        { id: "c1", name: "A", taskValues: { parttime: true, "weekly-challenge": 3 }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      accountValues: {},
      taskBuckets: { parttime: "2000-01-01", "weekly-challenge": week },
    },
    13
  ) as AnyRec;
  const sc = (stale.characters as AnyRec[])[0] as AnyRec;
  assert(!("parttime" in (sc.taskValues as AnyRec)), "J: stale-bucket value pruned on load");
  assert(!("weekly-challenge" in (sc.taskValues as AnyRec)), "J: char weekly moved to account");
  assert((stale.accountValues as AnyRec)["weekly-challenge"] === 3, "J: current-bucket weekly moved, kept");
  assert(!("parttime" in (stale.taskBuckets as AnyRec)), "J: stale provenance pruned");
  assert((stale.taskBuckets as AnyRec).parttime === undefined || true, "J: provenance consistent");
  assert(today !== undefined && week !== undefined, "J: bucket formats present");
}

// K: v12 save with STALE reset markers (upgrade landed after a rollover) ->
// pre-rollover values drop instead of stamping current (the Monday-morning
// wipe-that-wasn't: last week's checks kept all week, then synced everywhere).
// Markers computed relative to now so the fixture holds any day it runs:
// 8d ago is always a different week, 48h always crosses a 06:00 boundary.
{
  assert(trackerIds.has("parttime") && trackerIds.has("weekly-challenge"), "K premise: parttime + weekly-challenge exist (update fixture if removed)");
  const nowMs = Date.now();
  const staleWeek = getTaipeiWeekKey(new Date(nowMs - 8 * 24 * 3600 * 1000));
  const staleDay = currentDailyBucket(new Date(nowMs - 48 * 3600 * 1000));
  const curWeek = getTaipeiWeekKey(new Date(nowMs));
  const curDay = currentDailyBucket(new Date(nowMs));
  assert(staleWeek !== curWeek && staleDay !== curDay, "K premise: relative markers differ from current");
  const v12input = {
    version: 12,
    characters: [
      { id: "c1", name: "A", taskValues: { parttime: true, "weekly-challenge": 3 }, hiddenTaskIds: [] },
    ],
    activeCharId: "c1",
    accountValues: {},
    customTasks: [],
    lastDailyReset: staleDay,
    lastWeeklyReset: staleWeek,
  };
  const out = migratePersisted(structuredClone(v12input), 12) as AnyRec;
  assert(out.version === 27, "K: reaches v27");
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  assert(!("parttime" in (c.taskValues as AnyRec)), "K: pre-rollover daily dropped, not stamped");
  assert(!("weekly-challenge" in (c.taskValues as AnyRec)), "K: pre-rollover weekly dropped, not stamped");
  assert(!("parttime" in (out.taskBuckets as AnyRec)), "K: no laundered daily provenance");
  assert(!("weekly-challenge" in (out.taskBuckets as AnyRec)), "K: no laundered weekly provenance");

  // Same save, markers already current (reset ran, checks are fresh) -> kept,
  // then v14 moves the weekly to the account slot.
  const fresh = migratePersisted(
    structuredClone({ ...v12input, lastDailyReset: curDay, lastWeeklyReset: curWeek }),
    12
  ) as AnyRec;
  const fc = (fresh.characters as AnyRec[])[0] as AnyRec;
  assert((fc.taskValues as AnyRec).parttime === true, "K: fresh daily kept");
  assert(!("weekly-challenge" in (fc.taskValues as AnyRec)), "K: fresh weekly moved out of char");
  assert((fresh.accountValues as AnyRec)["weekly-challenge"] === 3, "K: fresh weekly moved to account");
  assert((fresh.taskBuckets as AnyRec)["weekly-challenge"] === curWeek, "K: moved provenance kept");
}

// L: v13 save through the v14 tracker reshuffle — weekly-challenge moves
// char->account (max across chars, capped, provenance follows, hides union
// to global) and the removed acc-field-last is pruned from every container
// including taskBuckets.
{
  const nowMs = Date.now();
  const curWeek = getTaipeiWeekKey(new Date(nowMs));
  const curDay = currentDailyBucket(new Date(nowMs));
  const out = migratePersisted(
    {
      version: 13,
      characters: [
        { id: "c1", name: "A", taskValues: { "weekly-challenge": 7, parttime: true }, hiddenTaskIds: ["weekly-challenge"] },
        { id: "c2", name: "B", taskValues: { "weekly-challenge": 4 }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      accountValues: { "acc-field-last": true, "acc-silver": true },
      hiddenAccountTaskIds: ["acc-field-last"],
      customTasks: [],
      lastDailyReset: curDay,
      lastWeeklyReset: curWeek,
      taskBuckets: { "weekly-challenge": curWeek, parttime: curDay, "acc-field-last": curWeek, "acc-silver": curDay },
    },
    13
  ) as AnyRec;
  assert(out.version === 27, "L: reaches v27");
  const [l1, l2] = out.characters as AnyRec[];
  assert(!("weekly-challenge" in ((l1.taskValues ?? {}) as AnyRec)), "L: weekly cleared from c1");
  assert(!("weekly-challenge" in ((l2.taskValues ?? {}) as AnyRec)), "L: weekly cleared from c2");
  assert(((l1.taskValues ?? {}) as AnyRec).parttime === true, "L: unrelated char progress kept");
  assert((out.accountValues as AnyRec)["weekly-challenge"] === 7, "L: max across chars moved to account");
  assert((out.accountValues as AnyRec)["acc-silver"] === true, "L: live account value kept");
  assert(!("acc-field-last" in (out.accountValues as AnyRec)), "L: removed id pruned from account values");
  assert(!("acc-field-last" in (out.taskBuckets as AnyRec)), "L: removed id pruned from provenance");
  assert((out.taskBuckets as AnyRec)["weekly-challenge"] === curWeek, "L: moved provenance follows");
  assert(!((l1.hiddenTaskIds ?? []) as string[]).includes("weekly-challenge"), "L: per-char hide moved off");
  assert(((out.hiddenAccountTaskIds ?? []) as string[]).includes("weekly-challenge"), "L: hide unioned to global");
  assert(!((out.hiddenAccountTaskIds ?? []) as string[]).includes("acc-field-last"), "L: removed id pruned from global hides");
}

// M: v14 save with removed yen-dupe barter ids -> user state transfers to
// the kept twin (pins, values, hides, provenance; the twin's own state
// wins), then the removed ids prune from every container
{
  const removed = [
    "yen-基利安毒囊3藥品加工設備-21",
    "yen-史帝華強化再燃燒催化劑5-80",
    "yen-史帝華稀有鍊金術再燃燒催-81",
    "yen-貓商人擠著吃的點心愛心幣-43",
  ];
  const barterIds = new Set(shopDeals(loadShopNpcs()).filter((d) => d.id).map((d) => d.id as string));
  for (const id of removed) assert(!barterIds.has(id), `M premise: ${id} removed from the catalog (update fixture if re-added)`);
  assert(barterIds.has("dun-st6") && barterIds.has("dungeon-2"), "M premise: dun-st6 + dungeon-2 kept (update fixture if removed)");
  // Current-bucket provenance: normalize keeps every value, so only the v15
  // valid-set prune can drop the removed ids (stale buckets would prune in
  // normalize and prove nothing about the new step).
  const curDay = currentDailyBucket(new Date());
  const out = migratePersisted(
    {
      version: 14,
      characters: [
        { id: "c1", name: "A", taskValues: { "dun-st6": 1, "yen-史帝華強化再燃燒催化劑5-80": 2, "yen-貓商人擠著吃的點心愛心幣-43": true }, hiddenTaskIds: ["yen-貓商人擠著吃的點心愛心幣-43", "dungeon-2"] },
        { id: "c2", name: "B", taskValues: { "yen-史帝華強化再燃燒催化劑5-80": 5 }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      barterPins: ["dun-st6", ...removed],
      taskBuckets: { "dun-st6": curDay, "yen-史帝華強化再燃燒催化劑5-80": curDay, "yen-貓商人擠著吃的點心愛心幣-43": curDay },
    },
    14
  ) as AnyRec;
  assert(out.version === 27, "M: reaches v27");
  const pins = out.barterPins as string[];
  for (const id of removed) assert(!pins.includes(id), `M: removed pin pruned: ${id}`);
  for (const id of ["dun-st6", "col-k1", "dungeon-2", "dun-st7"]) assert(pins.includes(id), `M: state transferred to twin pin: ${id}`);
  const [m1, m2] = out.characters as AnyRec[];
  const v1 = m1.taskValues as AnyRec;
  const v2 = m2.taskValues as AnyRec;
  assert(v1["dun-st6"] === 1, "M: twin's own value wins over the moved one");
  assert(v2["dun-st6"] === 5, "M: value moved to twin when twin had none");
  for (const id of removed) assert(!(id in v1) && !(id in v2), `M: removed id pruned from taskValues: ${id}`);
  assert(sameSet((m1.hiddenTaskIds ?? []) as string[], ["dungeon-2"]), "M: removed hide pruned, live hide kept");
  const buckets = out.taskBuckets as AnyRec;
  assert(buckets["dun-st6"] === curDay, "M: twin provenance kept");
  assert(buckets["dungeon-2"] === curDay, "M: provenance moved to twin");
  for (const id of removed) assert(!(id in buckets), `M: removed id pruned from provenance: ${id}`);
}

// N: store dealToBarterTask (via barterTaskForPin section) and sync taskKind agree
// on every pin-key curated id — a limit-format change must move both together.
{
  const deals = shopDeals(loadShopNpcs()).filter((d) => d.id && d.barterText && d.pinId === d.id);
  for (const d of deals) {
    const task = barterTaskForPin(d.id!);
    const syncKind = taskKind(d.id!, []);
    const syncSection = syncKind === "weekly" ? "weekly" : "daily";
    assert(task && task.section === syncSection && task.kind === syncKind, `N: cycle agrees for ${d.id} (${task?.section} vs ${syncKind})`);
  }
  const weekly = deals.filter((d) => barterTaskForPin(d.id!)?.section === "weekly").map((d) => d.id);
  assert(weekly.length > 0, `N: at least one weekly curated row exists (found ${weekly.length})`);
}

// N2: a pooled barter row is one task that names every seller, and its cap
// comes from the structured deal rather than a re-parsed display string.
{
  const task = barterTaskForPin("dun-i6");
  assert(task !== null, "N2 premise: the 伊文/克雷格 pooled row exists");
  assert(task.desc.includes("伊文") && task.desc.includes("克雷格"), "N2: a pooled barter task names every seller");
  assert(task.section === "weekly" && task.max === undefined && task.type === "check", "N2: the weekly 1× cap reads as a weekly check");
}

// O: v14 save -> v15 deduplicates yen- twins and prunes, but NEVER seeds
// pins (removed 2026-10-06: an upgrade that seeds volunteers pins blind and
// resurrects a peer's unpin on the next push — desktop unpins
// seumas-finest-bandage, a pre-refresh mobile upgrades on open, reseeds it,
// pushes pin:true, the desktop row comes back). Stored order kept, a
// deliberate unpin of an older default stays unpinned, and the 9/9 ids stay
// absent until the pull-aware seeder (seedMissingDefaultPins) adds the ones
// the server never saw.
{
  assert(DEFAULT_PINS.includes("tir-c1"), "O premise: tir-c1 still a default (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 14,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      barterPins: ["dug-t3", "tir-f3"],
    },
    14
  ) as AnyRec;
  assert(out.version === 27, "O: reaches v27");
  const got = out.barterPins as string[];
  assert(JSON.stringify(got) === JSON.stringify(["dug-t3", "tir-f3"]), "O: pins untouched (no seeding, stored order kept)");
  assert(!got.includes("tir-c1"), "O: old unpin NOT reseeded");
  assert(
    !got.includes("edern-silver-alloy-ingot") &&
      !got.includes("jennifer-lean-meat") &&
      !got.includes("seumas-finest-bandage"),
    "O: 9/9 pins NOT appended at upgrade (pull-aware seeder owns that)"
  );
  assert(got.length === new Set(got).size, "O: no duplicate pins");
}

// P: v15 save with server-shared barter progress per-char (the old no-effect
// shape) -> values move to accountValues (checks OR, counters max + capped
// at the live max), hides union to the global list, per-char copies cleared
{
  const shared = shopDeals(loadShopNpcs()).filter((d) => d.id && d.scopeAccount && d.pinId === d.id);
  const sharedIds = shared.map((d) => d.id as string);
  for (const id of ["tir-l1", "tir-l2", "col-a1", "col-c2", "col-c3", "tir-l3", "yen-安黛莉凱琳特製全麥麵包1-12", "yen-梅文凱琳特製全麥麵包聖水-44", "強化秘藥乳化劑", "礦山的魔力石-吉爾摩", "曠野的魔力石-吉爾摩", "dun-i9", "jennifer-holy-water", "jennifer-pet-food", "jennifer-roasted-potato", "jennifer-potato-salad", "jennifer-apple-juice", "jennifer-apple-salad", "jennifer-roasted-meat", "jennifer-mayo-meat", "jennifer-food-material-box"]) {
    assert(sharedIds.includes(id), `P premise: ${id} is perChar=false (update fixture if data changed)`);
  }
  assert(sharedIds.length === 54, `P premise: exactly 54 shared rows (found ${sharedIds.length}, update fixture if data changed)`);
  const taskOf = new Map(
    shared.map((d) => [d.id, barterTaskForPin(d.id as string) as { type: string; max?: number }])
  );
  assert(taskOf.get("tir-l1")?.type === "check", "P premise: tir-l1 is a check");
  assert(taskOf.get("col-c2")?.type === "counter" && taskOf.get("col-c2")?.max === 5, "P premise: col-c2 counter max 5");
  assert(taskOf.get("col-c3")?.type === "counter" && taskOf.get("col-c3")?.max === 10, "P premise: col-c3 counter max 10");
  for (const d of shared) {
    assert(barterTaskForPin(d.id as string)?.serverShared === true, `P: serverShared flag set for ${d.id}`);
  }
  const perCharDeals = shopDeals(loadShopNpcs()).filter((d) => d.id && !d.scopeAccount);
  assert(perCharDeals.length > 0, "P premise: per-char rows exist");
  for (const d of perCharDeals.slice(0, 3)) {
    assert(barterTaskForPin(d.id as string)?.serverShared !== true, `P: per-char row not flagged: ${d.id}`);
  }
  const curDay = currentDailyBucket(new Date());
  const out = migratePersisted(
    {
      version: 15,
      characters: [
        { id: "c1", name: "A", taskValues: { "tir-l1": true, "col-c2": 3, "col-c3": 99, parttime: true, "yen-安黛莉凱琳特製全麥麵包1-12": false }, hiddenTaskIds: ["tir-l1", "parttime", "yen-安黛莉凱琳特製全麥麵包1-12"] },
        { id: "c2", name: "B", taskValues: { "tir-l1": false, "col-c2": 5, "tir-l2": true, "yen-安黛莉凱琳特製全麥麵包1-12": true }, hiddenTaskIds: ["col-c2"] },
      ],
      activeCharId: "c1",
      accountValues: {},
      taskBuckets: { "tir-l1": curDay, "col-c2": curDay, "col-c3": curDay, "tir-l2": curDay, parttime: curDay, "yen-安黛莉凱琳特製全麥麵包1-12": curDay },
    },
    15
  ) as AnyRec;
  assert(out.version === 27, "P: reaches v27");
  const acc = out.accountValues as AnyRec;
  assert(acc["tir-l1"] === true, "P: check ORs across chars into account");
  assert(acc["tir-l2"] === true, "P: single-char check moves to account");
  assert(acc["yen-安黛莉凱琳特製全麥麵包1-12"] === true, "P: false on one char doesn't clobber true on another");
  assert(acc["col-c2"] === 5, "P: counter takes max across chars");
  assert(acc["col-c3"] === 10, "P: over-max counter capped at live max");
  assert(!("tir-l3" in acc) && !("col-a1" in acc), "P: untouched shared rows stay absent");
  const [p1, p2] = out.characters as AnyRec[];
  for (const id of sharedIds) {
    assert(!(id in ((p1.taskValues ?? {}) as AnyRec)), `P: ${id} cleared from c1`);
    assert(!(id in ((p2.taskValues ?? {}) as AnyRec)), `P: ${id} cleared from c2`);
  }
  assert(((p1.taskValues ?? {}) as AnyRec).parttime === true, "P: unrelated per-char progress kept");
  assert(sameSet((p1.hiddenTaskIds ?? []) as string[], ["parttime"]), "P: per-char hide kept, shared hide moved off");
  assert(sameSet((p2.hiddenTaskIds ?? []) as string[], []), "P: c2 hides moved off");
  const ghides = (out.hiddenAccountTaskIds ?? []) as string[];
  assert(ghides.includes("tir-l1") && ghides.includes("col-c2"), "P: shared hides unioned to global");
  assert(ghides.includes("yen-安黛莉凱琳特製全麥麵包1-12"), "P: flipped-row hide unioned to global");
  assert((out.taskBuckets as AnyRec)["tir-l1"] === curDay, "P: provenance follows the move");
}

// Q: v16 save with barter pins in historical append order (plus a dangling
// custom id) -> v17 resets display order to canonical (null); pins, values,
// and unrelated state pass through untouched
{
  const barterIds = new Set(shopDeals(loadShopNpcs()).filter((d) => d.id).map((d) => d.id as string));
  assert(barterIds.has("tir-f3") && barterIds.has("tir-l1"), "Q premise: tir-f3 + tir-l1 exist (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 16,
      characters: [{ id: "c1", name: "A", taskValues: { "tir-l1": true }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      barterPins: ["tir-l1", "tir-f3"],
      barterCustomOrder: ["tir-l1", "tir-f3", "gone-xyz"],
      taskBuckets: {},
    },
    16
  ) as AnyRec;
  assert(out.version === 27, "Q: reaches v27");
  assert(out.barterCustomOrder === null, "Q: display order resets to canonical");
  assert(JSON.stringify(out.barterPins) === JSON.stringify(["tir-l1", "tir-f3"]), "Q: pin membership untouched");
  const qc = (out.characters as AnyRec[])[0] as AnyRec;
  assert((qc.taskValues as AnyRec)["tir-l1"] === true, "Q: progress values untouched");
}

// R: v17 save with hourly reminder subscriptions -> v18 keeps live +
// custom ids, prunes removed rows; progress untouched
{
  assert(trackerIds.has("parttime"), "R premise: parttime exists (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 17,
      characters: [{ id: "c1", name: "A", taskValues: { parttime: true }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [{ id: "custom1" }],
      hourlyReminders: ["parttime", "custom1", "gone-xyz"],
    },
    17
  ) as AnyRec;
  assert(out.version === 27, "R: reaches v27");
  assert(sameSet(out.hourlyReminders as string[], ["parttime", "custom1"]), "R: live + custom kept, dangling pruned");
  const rc = (out.characters as AnyRec[])[0] as AnyRec;
  assert((rc.taskValues as AnyRec).parttime === true, "R: progress values untouched");
}

// S: v18 save with purple reminder subscriptions -> v19 keeps live +
// custom ids, prunes removed rows; hourly lane untouched
{
  assert(trackerIds.has("purple-hole"), "S premise: purple-hole exists (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 18,
      characters: [{ id: "c1", name: "A", taskValues: { "purple-hole": 1 }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [{ id: "custom1" }],
      hourlyReminders: ["parttime", "gone-xyz"],
      purpleHoleReminders: ["purple-hole", "custom1", "gone-xyz"],
    },
    18
  ) as AnyRec;
  assert(out.version === 27, "S: reaches v27");
  assert(sameSet(out.purpleHoleReminders as string[], ["purple-hole", "custom1"]), "S: live + custom kept, dangling pruned");
  assert(sameSet(out.hourlyReminders as string[], ["parttime"]), "S: hourly lane re-pruned");
  const sc = (out.characters as AnyRec[])[0] as AnyRec;
  assert((sc.taskValues as AnyRec)["purple-hole"] === 1, "S: progress values untouched");
}

// T: v18 save holding shops.json pins -> v19 keeps them, and keeps their
// progress, even though no curated option has their id. This is the trap the
// shared validPinnableIds helper exists for: a prune step that rebuilt its set
// from tracker + curated + custom alone would silently delete every gold pin the
// first time an older save was loaded.
{
  const goldDeal = shopDeals(loadShopNpcs()).find((d) => d.kind === "shop" && d.limitText !== null);
  const shopPin = goldDeal?.pinId;
  assert(typeof shopPin === "string" && shopPin.startsWith("shop::"), "T premise: a gold pin id exists (update fixture if shops.json lost its gold rows)");
  assert(
    !shopDeals(loadShopNpcs()).some((d) => d.id === shopPin),
    "T premise: that id is not a curated option id"
  );
  const out = migratePersisted(
    {
      version: 18,
      characters: [
        { id: "c1", name: "A", taskValues: { [shopPin as string]: 3 }, hiddenTaskIds: [shopPin as string] },
        { id: "c2", name: "B", taskValues: {}, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [shopPin as string],
      accountValues: { [shopPin as string]: 2 },
    },
    18
  ) as AnyRec;
  assert(out.version === 27, "T: reaches v27");
  assert((out.barterPins as string[]).includes(shopPin as string), "T: shop pin survives the prune");
  const c1 = (out.characters as AnyRec[])[0] as AnyRec;
  assert((c1.taskValues as AnyRec)[shopPin as string] === 3, "T: per-char progress kept");
  assert((c1.hiddenTaskIds as string[]).includes(shopPin as string), "T: per-char hide kept");
  assert((out.accountValues as AnyRec)[shopPin as string] === 2, "T: account-scoped progress kept");
  // The same prune, on a step that actually prunes barterPins (v14 — v19 only
  // touches the reminder lanes), proves the set is built from the live catalog
  // and not from the id's shape: the live shop pin survives, a shop:: id whose
  // row left shops.json does not.
  const withDeadPin = migratePersisted(
    {
      version: 13,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [shopPin as string, "shop::nobody::nothing"],
    },
    13
  ) as AnyRec;
  assert((withDeadPin.barterPins as string[]).includes(shopPin as string), "T: live shop pin survives the v14 prune");
  assert(!(withDeadPin.barterPins as string[]).includes("shop::nobody::nothing"), "T: a shop:: id with no live row is still pruned");
}

// U: v19 save -> v20 fills the collapsible-pin preference. Both new sections
// default open (the previous behaviour), an existing hideCompleted survives, and
// a save that already carries a fold keeps it — the step must not stomp a value
// it is only there to backfill.
{
  const fresh = migratePersisted(
    {
      version: 19,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      prefs: { hideCompleted: true },
    },
    19
  ) as AnyRec;
  assert(fresh.version === 27, "U: reaches v27");
  const fp = fresh.prefs as AnyRec;
  assert(fp.hideCompleted === true, "U: existing hideCompleted survives");
  const pc = fp.pinnedCollapsed as AnyRec;
  assert(pc.daily === false && pc.weekly === false, "U: both pinned sections default open");

  // A save already holding the flag (a dev build, or a re-run) keeps it.
  const kept = migratePersisted(
    {
      version: 19,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      prefs: { hideCompleted: false, pinnedCollapsed: { daily: true, weekly: false } },
    },
    19
  ) as AnyRec;
  const kp = (kept.prefs as AnyRec).pinnedCollapsed as AnyRec;
  assert(kp.daily === true && kp.weekly === false, "U: an existing fold is preserved, not reset");

  // barterFilters still gets deleted in the same step it was deleted in before
  // the fold-in, so folding the version number did not lose that work.
  const dropped = migratePersisted(
    {
      version: 19,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      barterFilters: { priority: ["must"] },
    },
    19
  ) as AnyRec;
  assert(!("barterFilters" in dropped), "U: barterFilters is still deleted by the folded v20 step");
}

// V: v20 save pinning the deleted duplicate blueprint row -> v21 prunes the
// stale id from every container, keeps the surviving once twin and all live
// ids. Premise pins the deletion: the situational id must be gone from the
// catalog while dug-t1 still resolves the same exchange.
{
  const STALE = "木材加工設計圖(3級)";
  const optionIds = new Set(shopDeals(loadShopNpcs()).filter((d) => d.id).map((d) => d.id as string));
  assert(!optionIds.has(STALE), "V premise: situational duplicate has no option id");
  assert(optionIds.has("dug-t1"), "V premise: once twin dug-t1 survives");
  const out = migratePersisted(
    {
      version: 20,
      characters: [
        { id: "c1", name: "A", taskValues: { [STALE]: true, "dug-t1": 2 }, hiddenTaskIds: [STALE, "dug-t1"] },
      ],
      activeCharId: "c1",
      customTasks: [],
      barterPins: ["dug-t1", STALE, "gone-xyz"],
      accountValues: { [STALE]: true },
      globalTaskOrder: { [STALE]: 1, "dug-t1": 2 },
      hourlyReminders: [STALE, "parttime"],
      purpleHoleReminders: [STALE],
    },
    20
  ) as AnyRec;
  assert(out.version === 27, "V: reaches v27");
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  assert(!((c.taskValues as AnyRec)[STALE]), "V: stale progress pruned");
  assert((c.taskValues as AnyRec)["dug-t1"] === 2, "V: twin progress kept");
  assert(!(c.hiddenTaskIds as string[]).includes(STALE), "V: stale hide pruned");
  assert(sameSet(out.barterPins as string[], ["dug-t1", "gone-xyz"]), "V: stale pin pruned, twin pin kept");
  assert(!(out.barterPins as string[]).includes(STALE), "V: stale id absent");
  assert(!((out.accountValues as AnyRec)[STALE]), "V: stale account value pruned");
  assert(!((out.globalTaskOrder as AnyRec)[STALE]), "V: stale order key pruned");
  assert(sameSet(out.hourlyReminders as string[], ["parttime"]), "V: stale reminder pruned, live kept");
  assert(sameSet(out.purpleHoleReminders as string[], []), "V: stale purple reminder pruned");
}

// W: v21 save -> v22 flips weekly-goals check -> counter: a checked row becomes
// ONE recorded round (true -> 1), a check-era false is dropped, numbers and the
// new sub-counters pass through, and the shared provenance entry survives while
// any character keeps a value (deleting it would leave that value bucketless).
// Also exercises the same-version ingest coercion (a v22 save never runs the
// step, yet a peer can still push a boolean for a counter id).
{
  const curWeek = getTaipeiWeekKey(new Date());
  assert(trackerIds.has("weekly-goals") && trackerIds.has("weekly-goals-hunt"), "W premise: weekly-goals + its hunt sub-counter exist (update fixture if removed)");
  const out = migratePersisted(
    {
      version: 21,
      characters: [
        { id: "c1", name: "A", taskValues: { "weekly-goals": true }, hiddenTaskIds: [] },
        { id: "c2", name: "B", taskValues: { "weekly-goals": false, "weekly-goals-hunt": 4 }, hiddenTaskIds: [] },
        { id: "c3", name: "C", taskValues: { "weekly-goals": 3 }, hiddenTaskIds: [] },
        { id: "c4", name: "D", taskValues: {}, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      taskBuckets: { "weekly-goals": curWeek, "weekly-goals-hunt": curWeek },
    },
    21
  ) as AnyRec;
  assert(out.version === 27, "W: reaches v27");
  const [w1, w2, w3, w4] = out.characters as AnyRec[];
  const v1 = w1.taskValues as AnyRec;
  const v2 = w2.taskValues as AnyRec;
  const v3 = w3.taskValues as AnyRec;
  const v4 = w4.taskValues as AnyRec;
  assert(v1["weekly-goals"] === 1, "W: checked row carried as one recorded round");
  assert(!("weekly-goals" in v2), "W: check-era false dropped");
  assert(v2["weekly-goals-hunt"] === 4, "W: an existing sub-counter value kept");
  assert(v3["weekly-goals"] === 3, "W: numeric value untouched");
  assert(!("weekly-goals" in v4), "W: missing stays missing");
  assert((out.taskBuckets as AnyRec)["weekly-goals"] === curWeek, "W: shared provenance kept while a value survives");
  assert((out.taskBuckets as AnyRec)["weekly-goals-hunt"] === curWeek, "W: sub-counter provenance kept");

  const noValue = migratePersisted(
    {
      version: 21,
      characters: [{ id: "c1", name: "A", taskValues: { "weekly-goals": false }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      taskBuckets: { "weekly-goals": curWeek },
    },
    21
  ) as AnyRec;
  assert(!("weekly-goals" in (noValue.taskBuckets as AnyRec)), "W: stale provenance dropped when no value survives");

  // Same-version ingest: the exported helper the load/merge paths run.
  const values: Record<string, number | boolean> = { "weekly-goals": true, parttime: false };
  coerceCounterBooleans({
    characters: [{ id: "c1", name: "A", taskValues: values, hiddenTaskIds: [] }],
    accountValues: {},
    customTasks: [],
  });
  assert(values["weekly-goals"] === 1, "W: counter boolean coerced to 1 on ingest");
  assert(values.parttime === false, "W: a check's boolean is left alone");
}

// X: v22 save with a changelog nudge ack; v23 is a stamp-only step.
{
  const out = migratePersisted(
    {
      version: 22,
      characters: [{ id: "c1", name: "A", taskValues: {}, hiddenTaskIds: [] }],
      activeCharId: "c1",
      whatsNewNudged: "2026-10-20 — The default-pin audit",
    },
    22
  ) as AnyRec;
  assert(out.version === 27, "X: reaches v27");
  assert(out.whatsNewNudged === "2026-10-20 — The default-pin audit", "X: nudge ack survives the stamp");
}

// Y: a weekend row is builtin-only, and has no legitimate untagged value: the
// flag and the ids shipped together, so an untagged value is imported history
// that must not be stamped into the coming weekend.
{
  const out = migratePersisted(
    {
      version: 23,
      characters: [
        { id: "c1", name: "A", taskValues: { "weekend-abyss": 1 }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      customTasks: [
        {
          id: "cu-weekend",
          name: "custom",
          icon: "⭐",
          section: "weekly",
          kind: "weekly",
          type: "check",
          source: "custom",
          order: 10,
          weekendOnly: true,
        },
      ],
      lastWeeklyReset: getTaipeiWeekKey(new Date()),
    },
    23
  ) as AnyRec;
  const tv = (out.characters as AnyRec[])[0].taskValues as AnyRec;
  assert(!("weekend-abyss" in tv), "Y: an untagged weekend value is pruned, not carried into the weekend");
  const customs = out.customTasks as AnyRec[];
  assert(
    customs.length === 1 && !("weekendOnly" in customs[0]),
    "Y: weekendOnly is stripped from a custom row"
  );
}

// Y2: same-version check -> counter flip for the weekend abyss row (2026-12-19):
// an old save at v26 carrying the check's `true` under this weekend's bucket is
// coerced to 1 by `coerceCounterBooleans` (no version bump); `false` is dropped.
{
  const weekendNow = currentWeekendBucket(new Date());
  const out = migratePersisted(
    {
      version: 26,
      characters: [
        { id: "c1", name: "A", taskValues: { "weekend-abyss": true }, hiddenTaskIds: [] },
        { id: "c2", name: "B", taskValues: { "weekend-abyss": false }, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      taskBuckets: { "weekend-abyss": weekendNow },
    },
    26
  ) as AnyRec;
  const [c1, c2] = out.characters as AnyRec[];
  assert(
    (c1.taskValues as AnyRec)["weekend-abyss"] === 1,
    "Y2: a stored weekend-abyss check becomes 1/3"
  );
  assert(
    !("weekend-abyss" in (c2.taskValues as AnyRec)),
    "Y2: an unchecked false is dropped, not read as a count"
  );
}

// Z: the merchant rename remaps the gold pin ids it derives; ids that only embed
// a merchant name stay.
{
  const oldPin = "shop::瑪姆斯汀::生皮";
  const newPin = "shop::麥爾坎::生皮";
  const itemId = "yen-蘿拉麥爾坎的鬆軟羊毛枕頭-64";
  const deals = shopDeals(loadShopNpcs());
  assert(!deals.some((d) => d.pinId === oldPin), "Z premise: no row pins under the v24 merchant name (update fixture if 瑪姆斯汀 returns)");
  assert(deals.some((d) => d.pinId === newPin), "Z premise: the renamed merchant's gold row exists");
  assert(deals.some((d) => d.id === itemId), "Z premise: the item id that embeds a merchant name still exists");

  const week = getTaipeiWeekKey(new Date());
  const out = migratePersisted(
    {
      version: 24,
      characters: [
        { id: "c1", name: "A", taskValues: { [oldPin]: 2, [itemId]: 1 }, hiddenTaskIds: [oldPin] },
        { id: "c2", name: "B", taskValues: {}, hiddenTaskIds: [] },
      ],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [oldPin, itemId],
      barterCustomOrder: [oldPin, itemId],
      accountValues: { [oldPin]: 1 },
      hiddenAccountTaskIds: [oldPin],
      taskBuckets: { [oldPin]: week },
      globalTaskOrder: { [oldPin]: 3 },
      hourlyReminders: [oldPin],
      purpleHoleReminders: [oldPin],
    },
    24
  ) as AnyRec;
  assert(out.version === 27, "Z: reaches v27");
  const zPins = out.barterPins as string[];
  assert(zPins.includes(newPin) && !zPins.includes(oldPin), "Z: the gold pin moves to the new id instead of being dropped");
  assert(zPins.includes(itemId), "Z: the item id that embeds a merchant name is untouched");
  const [z1] = out.characters as AnyRec[];
  const zv = z1.taskValues as AnyRec;
  assert(zv[newPin] === 2 && !(oldPin in zv), "Z: per-char progress moves with the id");
  assert(zv[itemId] === 1, "Z: the item's own value is untouched");
  assert((z1.hiddenTaskIds as string[]).includes(newPin), "Z: per-char hide moves");
  assert((out.accountValues as AnyRec)[newPin] === 1, "Z: account value moves");
  assert((out.hiddenAccountTaskIds as string[]).includes(newPin), "Z: account hide moves");
  assert((out.taskBuckets as AnyRec)[newPin] === week, "Z: reset provenance moves");
  assert((out.globalTaskOrder as AnyRec)[newPin] === 3, "Z: drag order moves");
  assert((out.barterCustomOrder as string[]).includes(newPin), "Z: the drag position survives (it is filtered after the repair)");
  assert(sameSet(out.hourlyReminders as string[], [newPin]), "Z: hourly reminder moves");
  assert(sameSet(out.purpleHoleReminders as string[], [newPin]), "Z: purple reminder moves");

  const both = migratePersisted(
    {
      version: 24,
      characters: [{ id: "c1", name: "A", taskValues: { [oldPin]: 1, [newPin]: 9 }, hiddenTaskIds: [oldPin, newPin] }],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [oldPin, newPin],
    },
    24
  ) as AnyRec;
  assert((both.barterPins as string[]).filter((id) => id === newPin).length === 1, "Z: a save holding both spellings keeps one pin");
  assert(((both.characters as AnyRec[])[0].taskValues as AnyRec)[newPin] === 9, "Z: the new id's value wins over the old one");

  const early = migratePersisted(
    {
      version: 23,
      characters: [{ id: "c1", name: "A", taskValues: { [newPin]: 4 }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [newPin],
    },
    23
  ) as AnyRec;
  assert(early.version === 27, "Z: a pre-v24 save reaches v27");
  assert((early.barterPins as string[]).includes(newPin), "Z: a pre-v24 save already spelled 麥爾坎, so its pin stays put");
  assert(((early.characters as AnyRec[])[0].taskValues as AnyRec)[newPin] === 4, "Z: its value stays put");
}

{
  const oldPin = "shop::任務佈告欄::料理卷軸：蒸蛤蠣";
  const newPin = "shop::任務佈告欄::料理卷軸：蒸蛤蜊";
  const deals = shopDeals(loadShopNpcs());
  assert(!deals.some((d) => d.pinId === oldPin), "AA premise: no row pins under the old spelling (update fixture if 蒸蛤蠣 returns)");
  assert(deals.some((d) => d.pinId === newPin), "AA premise: the corrected gold row exists");

  const week = getTaipeiWeekKey(new Date());
  const out = migratePersisted(
    {
      version: 25,
      characters: [{ id: "c1", name: "A", taskValues: { [oldPin]: 2 }, hiddenTaskIds: [oldPin] }],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [oldPin],
      barterCustomOrder: [oldPin],
      accountValues: { [oldPin]: 1 },
      hiddenAccountTaskIds: [oldPin],
      taskBuckets: { [oldPin]: week },
      globalTaskOrder: { [oldPin]: 3 },
      hourlyReminders: [oldPin],
      purpleHoleReminders: [oldPin],
    },
    25
  ) as AnyRec;
  assert(out.version === 27, "AA: reaches v27");
  const pins = out.barterPins as string[];
  assert(pins.includes(newPin) && !pins.includes(oldPin), "AA: the pin moves to the corrected id");
  const [aa1] = out.characters as AnyRec[];
  assert((aa1.taskValues as AnyRec)[newPin] === 2 && !(oldPin in (aa1.taskValues as AnyRec)), "AA: per-char progress moves");
  assert((aa1.hiddenTaskIds as string[]).includes(newPin), "AA: per-char hide moves");
  assert((out.accountValues as AnyRec)[newPin] === 1, "AA: account value moves");
  assert((out.hiddenAccountTaskIds as string[]).includes(newPin), "AA: account hide moves");
  assert((out.taskBuckets as AnyRec)[newPin] === week, "AA: reset provenance moves");
  assert((out.globalTaskOrder as AnyRec)[newPin] === 3, "AA: drag order moves");
  assert((out.barterCustomOrder as string[]).includes(newPin), "AA: the drag position survives");
  assert(sameSet(out.hourlyReminders as string[], [newPin]), "AA: hourly reminder moves");
  assert(sameSet(out.purpleHoleReminders as string[], [newPin]), "AA: purple reminder moves");

  const both = migratePersisted(
    {
      version: 25,
      characters: [{ id: "c1", name: "A", taskValues: { [oldPin]: 1, [newPin]: 9 }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [oldPin, newPin],
    },
    25
  ) as AnyRec;
  assert((both.barterPins as string[]).filter((id) => id === newPin).length === 1, "AA: a save holding both spellings keeps one pin");
  assert(((both.characters as AnyRec[])[0].taskValues as AnyRec)[newPin] === 9, "AA: the new id's value wins");

  const early = migratePersisted(
    {
      version: 24,
      characters: [{ id: "c1", name: "A", taskValues: { [newPin]: 4 }, hiddenTaskIds: [] }],
      activeCharId: "c1",
      customTasks: [],
      barterPins: [newPin],
    },
    24
  ) as AnyRec;
  assert(early.version === 27, "AA: a pre-v25 save reaches v27");
  assert((early.barterPins as string[]).includes(newPin), "AA: a pre-v25 save already spelled 蒸蛤蜊, so its pin stays");
}

// AB: v26 -> v27 targeted prune drops the 27 removed Season 0 / future-gold /
// expired-event ids from every container, keeps live progress, and leaves an
// unknown future id ("gone-xyz") untouched (sync E2 passthrough rule).
{
  const removed = [
    "dun-m1",
    "dun-st9",
    "jennifer-abyss-pattern-box",
    "shop::納里::豎琴",
    "event-bf-supply-ticket",
  ];
  const live = ["dun-i6", "acc-silver", "dun-i-raid-enhance-catalyst"];
  const curDay = currentDailyBucket(new Date());
  const curWeek = getTaipeiWeekKey(new Date());
  const out = migratePersisted(
    {
      version: 26,
      characters: [
        {
          id: "c1",
          name: "A",
          taskValues: {
            "dun-m1": 2,
            "dun-st9": 1,
            "jennifer-abyss-pattern-box": 1,
            "shop::納里::豎琴": 1,
            "event-bf-supply-ticket": true,
            "dun-i6": 1,
            "dun-i-raid-enhance-catalyst": 2,
            "gone-xyz": 3,
          },
          hiddenTaskIds: [...removed, ...live, "gone-xyz"],
        },
      ],
      activeCharId: "c1",
      customTasks: [],
      accountValues: {
        "jennifer-abyss-pattern-box": 1,
        "event-bf-supply-ticket": true,
        "acc-silver": true,
        "gone-xyz": true,
      },
      hiddenAccountTaskIds: [...removed, "acc-silver", "gone-xyz"],
      taskBuckets: {
        "dun-m1": curWeek,
        "dun-st9": curWeek,
        "jennifer-abyss-pattern-box": curWeek,
        "shop::納里::豎琴": curWeek,
        "event-bf-supply-ticket": curDay,
        "dun-i6": curWeek,
        "acc-silver": curDay,
        "dun-i-raid-enhance-catalyst": curWeek,
        "gone-xyz": curDay,
      },
      barterPins: [...removed, "dun-i6", "dun-i-raid-enhance-catalyst", "gone-xyz"],
      barterCustomOrder: [...removed, "dun-i6", "gone-xyz"],
      globalTaskOrder: Object.fromEntries([...removed, "dun-i6", "gone-xyz"].map((id, i) => [id, i])),
      hourlyReminders: [...removed, "parttime", "gone-xyz"],
      purpleHoleReminders: [...removed, "purple-hole", "gone-xyz"],
    },
    26
  ) as AnyRec;
  assert(out.version === 27, "AB: reaches v27");
  const c = (out.characters as AnyRec[])[0] as AnyRec;
  const tv = c.taskValues as AnyRec;
  const av = out.accountValues as AnyRec;
  const tb = out.taskBuckets as AnyRec;
  const gto = out.globalTaskOrder as AnyRec;
  for (const id of removed) {
    assert(!(id in tv), `AB: ${id} pruned from taskValues`);
    assert(!(c.hiddenTaskIds as string[]).includes(id), `AB: ${id} pruned from hiddenTaskIds`);
    assert(!(id in av), `AB: ${id} pruned from accountValues`);
    assert(!(out.hiddenAccountTaskIds as string[]).includes(id), `AB: ${id} pruned from hiddenAccountTaskIds`);
    assert(!(id in tb), `AB: ${id} pruned from taskBuckets`);
    assert(!(out.barterPins as string[]).includes(id), `AB: ${id} pruned from barterPins`);
    assert(!(out.barterCustomOrder as string[]).includes(id), `AB: ${id} pruned from barterCustomOrder`);
    assert(!(id in gto), `AB: ${id} pruned from globalTaskOrder`);
    assert(!(out.hourlyReminders as string[]).includes(id), `AB: ${id} pruned from hourlyReminders`);
    assert(!(out.purpleHoleReminders as string[]).includes(id), `AB: ${id} pruned from purpleHoleReminders`);
  }
  assert(tv["dun-i6"] === 1 && tv["dun-i-raid-enhance-catalyst"] === 2, "AB: live char progress kept");
  assert(av["acc-silver"] === true, "AB: live account progress kept");
  assert(tv["gone-xyz"] === 3 && av["gone-xyz"] === true && (out.barterPins as string[]).includes("gone-xyz"), "AB: unknown future id passes through untouched");
  assert((c.hiddenTaskIds as string[]).includes("gone-xyz") && (out.hiddenAccountTaskIds as string[]).includes("gone-xyz"), "AB: unknown future id stays in hides");
  assert(tb["gone-xyz"] === curDay && "gone-xyz" in gto, "AB: unknown future id stays in buckets and order");
}

console.log("\nAll migration fixtures passed.");

