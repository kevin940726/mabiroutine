import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import * as C from "../battle/core.ts";
import * as S from "../battle/share.ts";
import { madeUp } from "./made-up.ts";

const here = import.meta.dirname;
const zip = (x: unknown) => new Uint8Array(gzipSync(typeof x === "string" ? x : JSON.stringify(x)));
const reason = (r: string) => (e: unknown) => e instanceof S.BadFight && e.reason === r;
/** A share that is fine but for what `spoil` does to it. */
function spoiled(spoil: (head: any, body: any) => void) {
  const { head, body } = madeUp();
  const pair = structuredClone(S.stripped(head, body, true)) as any;
  spoil(pair.head, pair.body);
  return zip([pair.head, pair.body]);
}

test("a shared copy has the listed fields and no other", async () => {
  const { head, body } = madeUp();
  // as if the saved file had learned something new at every level
  for (const x of [head, head.target, body, body.people[1], body.targets[0], body.hits, body.hurt, body.falls, body.hp, body.breaks])
    Object.assign(x, { secret: "SECRET" });
  const packed = await S.pack(S.stripped(head, body, false));
  const text = gunzipSync(packed).toString();
  for (const gone of ["SECRET", "甲玩家", "乙玩家", "made-up", "990000000000000001", "1798812", "left", "holes", "character"])
    assert.ok(!text.includes(gone), gone);
  const [h, b] = JSON.parse(text);
  const keys = (x: object) => Object.keys(x).join(" ");
  assert.equal(keys(h), "v shared day seconds target class damage dps share total incomplete party limit complete");
  assert.equal(keys(h.target), "id name max first last pack");
  assert.equal(keys(b), "people targets skills monsters kinds hits hp breaks falls hurt");
  assert.equal(keys(b.people[0]), "class me");
  assert.equal(keys(b.targets[0]), "id name max boss object");
  assert.equal(keys(b.hits), "t who target skill kind pet amount");
  assert.equal(keys(b.hurt), "t who change by skill");
  assert.equal([keys(b.hp), keys(b.breaks), keys(b.falls)].join("; "), "t hp; target from to; t who");
});

test("names only when asked for, and then nothing else that tells who", () => {
  const { head, body } = madeUp();
  const text = JSON.stringify(S.stripped(head, body, true));
  assert.ok(text.includes("甲玩家") && text.includes("乙玩家"));
  for (const gone of ["made-up", "990000000000000001", "1798812"]) assert.ok(!text.includes(gone), gone);
});

test("what hurt somebody is shared only around their own fall", () => {
  const { head, body } = madeUp();
  const { hurt } = S.stripped(head, body, false).body;
  assert.deepEqual(hurt.t, [3100, 3200, 3900, 3995]);
  assert.deepEqual(hurt.who, [1, 1, 1, 1]);
});

test("the day is that of the place where it was fought", () => {
  const { head, body } = madeUp();
  const at = (start: string, utc: number) =>
    S.stripped({ ...head, start: Date.parse(start) / 1000, utc }, body, false).head.day;
  assert.equal(at("2026-12-31T15:59:00Z", 480), "12/31");
  assert.equal(at("2026-12-31T16:00:00Z", 480), "1/1");
});

test("there and back: the numbers stay, and the original is not touched", async () => {
  const { head, body } = madeUp();
  const before = structuredClone({ head, body });
  const got = await S.openShare(await S.pack(S.stripped(head, body, false)));
  assert.deepEqual({ head, body }, before);
  assert.deepEqual(C.hitsOf(got.body), C.hitsOf(body));
  assert.deepEqual(C.breaksOf(got.body, got.head.seconds), C.breaksOf(body, head.seconds));
  assert.deepEqual(C.stepsOf(got.body, 0), C.stepsOf(body, 0).map((s) => ({ ...s, left: null })));
});

// Written once and never again: if one of these fails, files on people's disks or links they sent no longer open.
test("the first version of both formats still opens", async () => {
  const share = await S.openShare(new Uint8Array(fs.readFileSync(path.join(here, "fixtures/share-v1.gz"))));
  assert.equal(C.tally(C.hitsOf(share.body), 3, share.head.seconds, false).total, 811474);
  const saved = fs.readFileSync(path.join(here, "fixtures/fight-v1.js"), "ascii");
  const own = await new Promise<{ body: C.Body }>((done) =>
    new Function("fight", saved)((_: string, head: unknown, data: unknown) => done(S.openOwn(head, data)))
  );
  assert.deepEqual(C.hitsOf(own.body), C.hitsOf(share.body));
});

const refused: Record<string, (h: any, b: any) => void> = {
  "no seconds": (h) => (h.seconds = 0),
  "years of seconds": (h) => (h.seconds = 1e9),
  "seconds as text": (h) => (h.seconds = "60"),
  "a day that is a text": (h) => (h.day = "<b>1/1</b>"),
  "a share above all": (h) => (h.share = 7),
  "a target without a name": (h) => delete h.target.name,
  "no pack": (h) => delete h.target.pack,
  "nobody in it": (_, b) => (b.people = []),
  "too many people": (_, b) => (b.people = Array(301).fill({ class: null, me: false })),
  "two of me": (_, b) => (b.people[1].me = true),
  "a name of 61": (_, b) => (b.people[1].name = "長".repeat(61)),
  "a name that turns the text around": (_, b) => (b.people[1].name = "a\u202eb"),
  "a name that is an object": (_, b) => (b.people[1].name = { toString: 1 }),
  "no targets": (_, b) => (b.targets = []),
  "columns of two lengths": (_, b) => b.hits.t.pop(),
  "a column missing": (_, b) => delete b.hits.pet,
  "a hit by -2": (_, b) => (b.hits.who[0] = -2),
  "a hit by somebody who is not there": (_, b) => (b.hits.who[0] = 3),
  "a hit on nothing": (_, b) => (b.hits.target[0] = 2),
  "a kind that is not there": (_, b) => (b.hits.kind[0] = 6),
  "a half skill": (_, b) => (b.hits.skill[0] = 1.5),
  "damage below nothing": (_, b) => (b.hits.amount[0] = -1),
  "a time below nothing": (_, b) => (b.hits.t[0] = -1),
  "a time that is null": (_, b) => (b.hits.t[0] = null),
  "a fall of nobody": (_, b) => (b.falls.who[0] = -1),
  "a break of nothing": (_, b) => (b.breaks.target[0] = -1),
  "hurt: nobody": (_, b) => (b.hurt.who[0] = -1),
  "too many falls": (_, b) => (b.falls = { t: Array(201).fill(1), who: Array(201).fill(0) }),
  "a skill that is no number": (_, b) => (b.skills = JSON.parse('{"__proto__": "x"}')),
  "skills as a list": (_, b) => (b.skills = ["x"]),
  "a list as an object": (_, b) => (b.kinds = { length: 6 }),
};
for (const [what, spoil] of Object.entries(refused))
  test(`refused: ${what}`, () => assert.rejects(S.openShare(spoiled(spoil)), reason("damaged")));

test("accepted: a hit by nobody, an unknown amount, no class, odd names", async () => {
  await S.openShare(
    spoiled((_, b) => {
      b.hits.who[0] = -1;
      b.hits.amount[0] = null;
      b.people[2].class = null;
      b.skills["101"] = "__proto__";
      b.skills["102"] = "<img src=x onerror=alert(1)>";
      b.later = { field: 1 };
    })
  );
});

test("refused: what is no fight at all", async () => {
  const good = spoiled(() => {});
  for (const bytes of [good.slice(0, good.length / 2), new Uint8Array(0), zip("[1,2"), zip("null"), zip([1]), zip([null, null]), zip([[], []])])
    await assert.rejects(S.openShare(bytes as Uint8Array<ArrayBuffer>), reason("damaged"));
  const padded = gunzipSync(good).toString() + " ".repeat(S.SHARE_BYTES);
  await assert.rejects(S.openShare(new Uint8Array(gzipSync(padded, { level: 0 }))), /too large/);
});

test("a file that unpacks to 100 MB is dropped at once", async () => {
  const bomb = new Uint8Array(gzipSync(Buffer.alloc(100 * 1024 * 1024, 32)));
  assert.ok(bomb.length < S.SHARE_BYTES);
  const before = performance.now();
  await assert.rejects(S.openShare(bomb), /unpacked/);
  assert.ok(performance.now() - before < 1000);
});

test("a newer version says so, in the fight and in the share", async () => {
  await assert.rejects(S.openShare(spoiled((h) => (h.v = 2))), reason("newer"));
  await assert.rejects(S.openShare(spoiled((h) => (h.shared = 2))), reason("newer"));
  await assert.rejects(S.openOwn({ v: 2, anything: 1 }, "?"), reason("newer"));
});

test("one's own fight is not refused for its size, nor for its age", async () => {
  const { head, body } = madeUp();
  body.people = Array.from({ length: 400 }, (_, i) => ({ class: "弓箭手", me: !i, name: "長".repeat(80) }));
  delete head.target.pack;
  assert.equal(S.stripped(head, body, false).head.target.pack, 0);
  const open = (h: unknown) => S.openOwn(h, gzipSync(JSON.stringify(body)).toString("base64"));
  assert.equal((await open(head)).body.people.length, 400);
  await assert.rejects(open({ ...head, seconds: 1e9 }), reason("damaged"));
  await assert.rejects(S.openOwn(head, "%%%"), reason("damaged"));
});

test("no saved fight of a real player lies in this folder", () => {
  const root = path.join(here, "..");
  const files = fs
    .globSync("**/*", { cwd: root, exclude: (f) => /^(dist|node_modules|\.wrangler)$/.test(path.basename(String(f))) })
    .filter((f) => fs.statSync(path.join(root, f)).isFile());
  assert.ok(files.length > 5);
  assert.deepEqual(fs.readdirSync(path.join(here, "fixtures")).sort(), ["README.md", "fight-v1.js", "share-v1.gz"], "a fixture is added here by name");
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "latin1");
    for (const [, id] of text.matchAll(/^fight\("([^"]*)"/gm)) assert.match(id, /^made-up/, file);
  }
});
