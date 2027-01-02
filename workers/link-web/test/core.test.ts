import assert from "node:assert/strict";
import test from "node:test";
import * as C from "../battle/core.ts";
import { fightOf } from "../battle/format.ts";
import { madeUp } from "./made-up.ts";

const { head, body } = madeUp();
const hits = C.hitsOf(body);

test("every hit is counted once, also those nobody can be named for", () => {
  const { rows, total, rest } = C.tally(hits, 3, head.seconds, false);
  const all = body.hits.amount.reduce<number>((s, a) => s + (a ?? 0), 0);
  assert.equal(total + rest, all);
  assert.ok(rest > 0);
  assert.ok(Math.abs(rows.reduce((s, r) => s + r.share!, 0) + rest / all - 1) < 1e-9);
});

test("no share is claimed when damage is missing", () => {
  assert.ok(C.tally(hits, 3, 60, true).rows.every((r) => r.share === null));
  const blind = hits.map((h, i) => (h.who === 1 && i % 9 === 1 ? { ...h, amount: null } : h));
  const { rows } = C.tally(blind, 3, 60, false);
  assert.deepEqual([rows[1].damage, rows[1].dps, rows[0].share], [null, null, null]);
});

test("one unknown amount in fifty is forgiven, one in forty-nine is not", () => {
  const mine = (n: number) => hits.filter((h) => h.who === 0).slice(0, n).map((h, i) => (i ? h : { ...h, amount: null }));
  assert.ok(C.tally(mine(50), 1, 60, false).rows[0].damage);
  assert.equal(C.tally(mine(49), 1, 60, false).rows[0].damage, null);
});

test("a rate needs ten hits; pets and damage over time have none", () => {
  const able = hits.filter((h) => h.able);
  assert.deepEqual(C.rates(able.slice(0, 9)), [null, null, null, null]);
  assert.ok(C.rates(able.slice(0, 10)).every((r) => r !== null));
  assert.ok(hits.some((h) => h.skill === C.PET) && hits.some((h) => h.skill === C.OVER_TIME));
  assert.ok(hits.every((h) => h.able === h.skill >= 0));
});

test("flags above 32 bits are read", () => {
  const [, , , , chase, dot] = [0, 1, 2, 3, 4, 5].map((k) => hits.find((_, i) => body.hits.kind[i] === k)!);
  assert.deepEqual(chase.is, [false, false, false, true]);
  assert.equal(dot.skill, C.OVER_TIME);
});

test("breaks are the main target's, and a repeated one counts once", () => {
  assert.deepEqual(C.breaksOf(body, head.seconds), [[10, 15]]);
  const again = { ...body, breaks: { target: [0, 0, 0], from: [1000, 1100, 1200], to: [5975, 5975, 1500] } };
  assert.deepEqual(C.breaksOf(again, head.seconds), [[10, 15]]);
  const open = { ...body, breaks: { target: [0], from: [5000], to: [5975] } };
  assert.deepEqual(C.breaksOf(open, head.seconds), [[50, 59.75]]);
});

test("the curve holds all damage and survives a long list", () => {
  const curve = C.rolling(hits, head.seconds, 1);
  assert.equal(curve.length, 61);
  assert.equal(curve.reduce((a, b) => a + b), body.hits.amount.reduce<number>((s, a) => s + (a ?? 0), 0));
  assert.equal(C.highest(new Float64Array(500_000).fill(3)), 3);
});

test("people without names are told apart by class", () => {
  assert.deepEqual(C.aliases(body.people), ["大劍戰士", "弓箭手", "弓箭手 2"]);
  const same = [{ class: "弓箭手", me: false }, { class: "弓箭手", me: true }, { class: "弓箭手", me: false }];
  assert.deepEqual(C.aliases(same), ["弓箭手", "弓箭手", "弓箭手 2"]); // the page marks oneself in another way
  const odd = ["constructor", "constructor", "__proto__", null].map((c) => ({ class: c, me: false }));
  assert.deepEqual(C.aliases(odd), ["constructor", "constructor 2", "__proto__", "未知"]);
});

test("skills are grouped by name, whatever the name is", () => {
  const names: Record<number, string> = { 101: "__proto__", 102: "toString", 103: "toString", 104: "<img onerror>" };
  const rows = C.skillsOf(hits, (s) => names[s] ?? `#${s}`);
  const named = rows.map((r) => r.name);
  assert.ok(["__proto__", "toString", "<img onerror>"].every((n) => named.filter((x) => x === n).length === 1));
  assert.equal(rows.reduce((s, r) => s + r.damage, 0), hits.reduce((s, h) => s + (h.amount ?? 0), 0));
  assert.ok(rows.every((r, i) => !i || rows[i - 1].damage >= r.damage));
});

test("the steps before a fall: one player, ten seconds, the same thing once", () => {
  const steps = C.stepsOf(body, 0);
  assert.deepEqual(
    steps.map((s) => [s.at, s.to, s.change, s.left, s.times]),
    [
      [-9, -8, -1500, 8390, 2],
      [-1, -1, 400, 8790, 1],
      [-0.05, -0.05, -1100, 0, 1],
    ]
  );
});

const hit = (t: number, amount: number): C.Hit => ({ t, who: 0, target: 0, skill: 1, amount, able: true, direct: true, broken: false, is: [] });

test("the curve of a steady fight is flat to both ends", () => {
  const steady = Array.from({ length: 600 }, (_, i) => hit(i / 10 + 0.05, 10)); // 100 a second for a minute
  const curve = C.centred(steady, 60);
  assert.equal(curve.length, 61);
  for (const v of curve) assert.ok(Math.abs(v - 100) < 0.001, String(v));
});

test("the curve has a burst where it was, and not after it", () => {
  const curve = C.centred([hit(30, 1000)], 60);
  assert.deepEqual(curve.flatMap((v, i) => (v ? [i] : [])), [26, 27, 28, 29, 30, 31, 32, 33, 34, 35]);
  assert.ok(curve.every((v) => v === 0 || v === 100));
});

test("the curve keeps the first and the last hit, also of a very short fight", () => {
  assert.ok(C.centred([hit(0, 50)], 60)[0] > 0);
  assert.ok(C.centred([hit(59.75, 50)], 59.75).at(-1)! > 0);
  for (const seconds of [0, 0.3, 1, 2.5]) for (const v of C.centred([hit(0, 50), hit(seconds, 50)], seconds)) assert.ok(Number.isFinite(v) && v > 0);
});

test("a fall and the boss's last HP after the last hit are shown at the end, and the steps of that fall stay", () => {
  const late = structuredClone(body);
  const end = Math.round(head.seconds * 100);
  const last = { t: end + 300, who: 1, change: -500, by: 0, skill: 0 };
  for (const key of ["t", "who", "change", "by", "skill"] as const) late.hurt[key].push(last[key]);
  late.falls.t.push(end + 320);
  late.falls.who.push(1);
  late.hp.t.push(end + 200);
  late.hp.hp.push(0);
  const fight = fightOf({ head, body: late });
  const fall = fight.falls.at(-1)!;
  assert.equal(fall.t, head.seconds);
  assert.equal(fall.steps.at(-1)!.change, -500);
  assert.deepEqual(fight.hp.at(-1), { t: head.seconds, hp: 0 });
  assert.equal(late.falls.t.at(-1), end + 320, "what is shared keeps its times");
});

test("a fight made up to fill the memory does not", () => {
  const many = structuredClone(body);
  const n = 20_000;
  many.hurt = { t: Array(n).fill(1000), who: Array(n).fill(0), change: Array(n).fill(-1), by: Array.from({ length: n }, (_, i) => i), skill: Array(n).fill(0) };
  many.falls = { t: [1000], who: [0] };
  assert.equal(C.stepsOf(many, 0).length, 300);
});
