import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { gzipSync } from "node:zlib";
import { BadFight } from "../battle/share.ts";
import * as S from "../battle/source.ts";
import worker from "../worker/index.ts";
import { madeUp } from "./made-up.ts";

const APP = "https://link.test";

// ---- the shell

/** A window with somebody around it. `sent` is what the page said. */
function framed() {
  const sent: any[] = [];
  const ears = new Set<(e: MessageEvent) => void>();
  const parent = { postMessage: (m: unknown) => void sent.push(m) };
  const frame = {
    parent,
    addEventListener: (_: string, f: any) => void ears.add(f),
    removeEventListener: (_: string, f: any) => void ears.delete(f),
  };
  const say = (data: unknown, source: unknown = parent) => ears.forEach((f) => f({ data, source } as MessageEvent));
  const lists: S.List[] = [];
  const shell = S.openShell(frame as any, (l) => lists.push(l));
  return { sent, say, lists, shell, ears };
}
const { head, body } = madeUp();
const listed = (file: string, more = {}) => ({ ...head, file, ...more });
const saved = (b: unknown = body) => gzipSync(JSON.stringify(b)).toString("base64");

test("the shell's list arrives whole, in parts, and again", () => {
  const { sent, say, lists } = framed();
  assert.deepEqual(sent, [{ v: 1, ready: true }]);
  say({ v: 1, fights: [listed("a.js")], wish: "made-up-1", folder: "C:/x", replace: true, done: true });
  assert.equal(lists[0].fights[0].file, "a.js");
  assert.equal(lists[0].wish, "made-up-1");
  assert.equal(lists[0].folder, "C:/x");
  say({ v: 1, fights: [listed("b.js")], replace: true });
  assert.equal(lists.length, 1, "not before it is complete");
  say({ v: 1, fights: [listed("c.js")], done: true });
  assert.deepEqual(lists[1].fights.map((f) => f.file), ["b.js", "c.js"]);
  assert.equal(lists[1].wish, null);
  say({ v: 1, fights: [], replace: true, done: true });
  assert.deepEqual(lists[2].fights, []);
});

test("a summary that cannot be shown costs only itself", () => {
  const { say, lists } = framed();
  const fights = [listed("a.js"), null, { v: 1 }, { ...head, file: undefined }];
  say({ v: 1, fights, replace: true, done: true });
  assert.equal(lists[0].fights.length, 1);
  assert.equal(lists[0].unreadable, 3);
  assert.equal(lists[0].newer, false);
  say({ v: 1, fights: [listed("a.js", { v: 2 })], replace: true, done: true });
  assert.equal(lists[1].newer, true);
});

test("only the window around the page is heard, and only what it knows", () => {
  const { say, lists, shell, ears } = framed();
  const list = { v: 1, fights: [listed("a.js")], replace: true, done: true };
  say(list, {});
  for (const m of [null, 1, "x", [], {}, { ...list, v: 2 }, { v: 1, fights: 3 }, { v: 1, file: "never asked", fight: [] }]) say(m);
  assert.equal(lists.length, 0);
  shell.close();
  assert.equal(ears.size, 0);
});

test("a fight is asked for once and read", async () => {
  const { sent, say, shell } = framed();
  const twice = [shell.fight("a.js"), shell.fight("a.js")];
  assert.deepEqual(sent.slice(1), [{ v: 1, want: "a.js" }]);
  say({ v: 1, file: "a.js", fight: ["made-up-1", head, saved()] });
  for (const f of await Promise.all(twice)) assert.deepEqual(f.body, body);
  void shell.fight("a.js").catch(() => {});
  assert.equal(sent.length, 3, "asked for again once it has been answered");
});

test("answers find their own question", async () => {
  const { say, shell } = framed();
  const [a, b] = [shell.fight("a.js"), shell.fight("b.js")];
  say({ v: 1, file: "b.js", fight: ["b", { ...head, id: "b" }, saved()] });
  say({ v: 1, file: "a.js", fight: ["a", { ...head, id: "a" }, saved()] });
  assert.equal(((await a).head as any).id, "a");
  assert.equal(((await b).head as any).id, "b");
});

test("a fight that is gone, damaged or from a newer Link says which", async () => {
  const { say, shell } = framed();
  const is = (reason: string) => (e: unknown) => e instanceof BadFight && e.reason === reason;
  const cases: [object, (e: unknown) => boolean][] = [
    [{ missing: "a.js" }, (e) => e instanceof S.Missing],
    [{ bad: "a.js" }, is("damaged")],
    [{ file: "a.js" }, is("damaged")],
    [{ file: "a.js", fight: ["x", head, "!"] }, is("damaged")],
    [{ file: "a.js", fight: ["x", { ...head, v: 2 }, saved()] }, is("newer")],
    [{ file: "a.js", fight: ["x", head, saved({ ...body, people: [] })] }, is("damaged")],
  ];
  for (const [answer, expected] of cases) {
    const asked = shell.fight("a.js");
    say({ v: 1, ...answer });
    await assert.rejects(asked, expected);
  }
});

// ---- shares, against the real Worker

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});
function online({ allowed = true, sharing = "on" } = {}) {
  const kept = new Map<string, any>();
  const env = {
    SHARING: sharing,
    SHARES: {
      put: async (k: string, bytes: Uint8Array, o: any) => void kept.set(k, { bytes, uploaded: new Date(), ...o }),
      get: async (k: string) => (kept.has(k) ? { ...kept.get(k), body: new Blob([kept.get(k).bytes]).stream() } : null),
      head: async (k: string) => kept.get(k) ?? null,
      delete: async (k: string) => void kept.delete(k),
    },
    UPLOADS: { limit: async () => ({ success: allowed }) },
    DELETES: { limit: async () => ({ success: allowed }) },
  };
  globalThis.fetch = async (address, init) => {
    const request = new Request(address as string, init);
    if (request.method !== "GET") request.headers.set("Origin", APP); // what a browser adds
    return worker.fetch(request, env as any);
  };
  return kept;
}
const refused = (why: S.Why) => (e: unknown) => e instanceof S.Refused && e.why === why;

test("shared, opened, deleted", async () => {
  const kept = online();
  const made = await S.share(APP, { head, body }, false);
  assert.equal(S.idIn("#" + made.id), made.id);
  const there = await S.openShared(APP, made.id);
  assert.deepEqual(there.body.hits, body.hits);
  assert.ok(!JSON.stringify(there).includes("玩家"), "no names unless asked for");
  await assert.rejects(S.unshare(APP, { id: made.id, key: "wrong" }), refused("failed"));
  assert.equal(kept.size, 1);
  await S.unshare(APP, made);
  assert.equal(kept.size, 0);
  await S.unshare(APP, made);
  await assert.rejects(S.openShared(APP, made.id), refused("gone"));
  const named = await S.share(APP, { head, body }, true);
  assert.ok(JSON.stringify(await S.openShared(APP, named.id)).includes("乙玩家"));
});

test("every refusal has its own word", async () => {
  online({ allowed: false });
  await assert.rejects(S.share(APP, { head, body }, false), refused("busy"));
  online({ sharing: "off" });
  await assert.rejects(S.share(APP, { head, body }, false), refused("off"));
  globalThis.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
  await assert.rejects(S.share(APP, { head, body }, false), refused("offline"));
  await assert.rejects(S.openShared(APP, "abcdefghijkl"), refused("offline"));
  globalThis.fetch = async () => new Response("<html>", { status: 502 });
  await assert.rejects(S.openShared(APP, "abcdefghijkl"), refused("failed"));
  globalThis.fetch = async () => Response.json({ id: "../x", key: "k" }, { status: 201 });
  await assert.rejects(S.share(APP, { head, body }, false), refused("failed"));
});

test("a fight too large to share is not sent", async () => {
  let asked = 0;
  globalThis.fetch = async () => (asked++, new Response());
  const big = structuredClone(body);
  let x = 1;
  for (const column of Object.values(big.hits) as number[][]) column.length = 0;
  for (let i = 0; i < 90_000; i++) {
    big.hits.t.push(i % 5900);
    big.hits.who.push(0);
    big.hits.target.push(0);
    big.hits.skill.push(101);
    big.hits.kind.push(0);
    big.hits.pet.push(0);
    big.hits.amount.push((x = (x * 48271) % 2147483647));
  }
  await assert.rejects(S.share(APP, { head, body: big }, false), refused("size"));
  assert.equal(asked, 0);
});

test("the page draws on its own address or locked, nowhere else", () => {
  assert.ok(S.mayDraw("null", APP) && S.mayDraw(APP, APP));
  for (const other of ["https://mabiroutine.vercel.app", "https://link.test.evil", "", "file://"]) assert.ok(!S.mayDraw(other, APP));
  for (const hash of ["", "#", "#own", "#abcdefghijk", "#abcdefghijklm", "#abcdefghijk/", "#abcdefghijkl\n"]) assert.equal(S.idIn(hash), null);
});

test("a fight that nobody could open is not uploaded", async () => {
  globalThis.fetch = () => assert.fail("it was sent");
  const long = structuredClone(body);
  long.people[1].name = "長".repeat(61);
  const why = (e: unknown) => e instanceof S.Refused && e.why === "unfit";
  await assert.rejects(S.share(APP, { head, body: long }, true), why);
  await assert.rejects(S.share(APP, { head: { ...head, seconds: 7260 }, body }, false), why);
});
