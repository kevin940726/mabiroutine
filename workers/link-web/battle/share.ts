// What leaves this PC when a fight is shared, and what may come in. Nothing else builds or accepts a fight.
import { near, type Body, type Head, type OwnHead, type SharedHead } from "./core.ts";

export const FORMAT = 1;
export const SHARE_FORMAT = 1;
export const SHARE_BYTES = 150 * 1024;
const SHARE_UNPACKED = 4 * 1024 * 1024;
const OWN_UNPACKED = 64 * 1024 * 1024;

/** `newer`: this page is too old for the file. `damaged`: nothing to be done. */
export class BadFight extends Error {
  readonly reason: "newer" | "damaged";
  constructor(reason: "newer" | "damaged", detail: string) {
    super(detail);
    this.name = "BadFight";
    this.reason = reason;
  }
}
const bad = (detail: string): never => {
  throw new BadFight("damaged", detail);
};

// ---- going out

/**
 * The copy that is uploaded. Every object is built field by field: a field added to the saved file later is not
 * shared until somebody adds it here.
 */
export function stripped(head: OwnHead, body: Body, named: boolean): { head: SharedHead; body: Body } {
  const there = new Date((head.start + head.utc * 60) * 1000);
  const { target } = head;
  const { hits, hp, breaks, falls, hurt } = body;
  const shown = hurt.t
    .map((_, i) => i)
    .filter((i) => falls.t.some((t, k) => near(hurt.t[i], hurt.who[i], t, falls.who[k])));
  const only = (column: number[]) => shown.map((i) => column[i]);
  return {
    head: {
      v: head.v,
      shared: SHARE_FORMAT,
      day: `${there.getUTCMonth() + 1}/${there.getUTCDate()}`,
      seconds: head.seconds,
      target: {
        id: target.id,
        name: target.name,
        max: target.max,
        first: target.first,
        last: target.last,
        pack: target.pack ?? 0,
      },
      class: head.class,
      damage: head.damage,
      dps: head.dps,
      share: head.share,
      total: head.total,
      incomplete: head.incomplete,
      party: head.party,
      limit: head.limit,
      complete: head.complete,
    },
    body: {
      people: body.people.map((p) =>
        named && p.name ? { class: p.class, me: p.me, name: p.name } : { class: p.class, me: p.me }
      ),
      targets: body.targets.map((t) => ({ id: t.id, name: t.name, max: t.max, boss: t.boss, object: t.object })),
      skills: table(body.skills),
      monsters: table(body.monsters),
      kinds: [...body.kinds],
      hits: {
        t: hits.t,
        who: hits.who,
        target: hits.target,
        skill: hits.skill,
        kind: hits.kind,
        pet: hits.pet,
        amount: hits.amount,
      },
      hp: { t: hp.t, hp: hp.hp },
      breaks: { target: breaks.target, from: breaks.from, to: breaks.to },
      falls: { t: falls.t, who: falls.who },
      hurt: {
        t: only(hurt.t),
        who: only(hurt.who),
        change: only(hurt.change),
        by: only(hurt.by),
        skill: only(hurt.skill),
      },
    },
  };
}
const table = (names: Record<string, string>) =>
  Object.fromEntries(Object.entries(names).map(([id, name]) => [id, name]));

export async function pack(fight: { head: SharedHead; body: Body }): Promise<Uint8Array<ArrayBuffer>> {
  const text = new Blob([JSON.stringify([fight.head, fight.body])]);
  return new Uint8Array(await new Response(text.stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

// ---- coming in

/** Counts while it unpacks: a few KB of gzip can hold gigabytes. */
async function unpack(bytes: Uint8Array<ArrayBuffer>, most: number): Promise<unknown> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  try {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > most) {
        await reader.cancel();
        bad(`more than ${most} bytes unpacked`);
      }
      parts.push(value);
    }
    return JSON.parse(await new Blob(parts).text());
  } catch (e) {
    if (e instanceof BadFight) throw e;
    return bad("not gzip of JSON");
  }
}

export async function openShare(bytes: Uint8Array<ArrayBuffer>): Promise<{ head: SharedHead; body: Body }> {
  if (bytes.length > SHARE_BYTES) bad("too large");
  const pair = await unpack(bytes, SHARE_UNPACKED);
  if (!Array.isArray(pair) || pair.length !== 2) return bad("not a pair");
  const [head, body] = pair;
  check(head, body, true);
  return { head: head as SharedHead, body };
}

/** `data` is the base64 in a saved file. */
export async function openOwn(head: unknown, data: unknown): Promise<{ head: OwnHead; body: Body }> {
  if (!isObject(head)) return bad("no summary");
  known(head.v, FORMAT);
  if (typeof data !== "string") return bad("no data");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return bad("not base64");
  }
  const body = await unpack(bytes, OWN_UNPACKED);
  check(head, body, false);
  return { head: head as OwnHead, body };
}

// ---- is it a fight?

type Limits = typeof SHARED;
/** Far above the most seen in 199 fights: 639 s, 91 people, 62 targets, 399 kinds, 250 skills, 15,264 hits. */
const SHARED = {
  seconds: 7200,
  people: 300,
  targets: 500,
  kinds: 4000,
  names: 2000,
  hits: 100_000,
  hp: 10_000,
  breaks: 1000,
  falls: 200,
  hurt: 20_000,
  text: 60,
  amount: 1e15,
};
/** One's own file is not refused for its size. The length is, because the curve needs memory for each second. */
const OWN: Limits = {
  seconds: 7 * 86_400,
  people: Infinity,
  targets: Infinity,
  kinds: Infinity,
  names: Infinity,
  hits: Infinity,
  hp: Infinity,
  breaks: Infinity,
  falls: Infinity,
  hurt: Infinity,
  text: Infinity,
  amount: Number.MAX_SAFE_INTEGER,
};
/** A name holding these could rearrange or hide the text around it. */
const UNSEEN = /[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const FLAGS = 2 ** 53 - 1;

type Loose = Record<string, unknown>;
const isObject = (x: unknown): x is Loose => typeof x === "object" && x !== null && !Array.isArray(x);

function known(v: unknown, newest: number): void {
  if (!Number.isInteger(v) || (v as number) < 1) bad("no version");
  if ((v as number) > newest) throw new BadFight("newer", `version ${v}`);
}

function object(x: unknown, where: string): Loose {
  return isObject(x) ? x : bad(`${where} is no object`);
}
function number(x: unknown, where: string, least: number, most: number, whole = false): number {
  if (typeof x !== "number" || !(x >= least && x <= most) || (whole && !Number.isInteger(x)))
    return bad(`${where}: ${String(x)}`);
  return x;
}
function text(x: unknown, where: string, limits: Limits): void {
  if (typeof x !== "string") return bad(`${where} is no text`);
  if (limits.text !== Infinity && ([...x].length > limits.text || UNSEEN.test(x))) bad(`${where}: text`);
}
function flag(x: unknown, where: string): void {
  if (typeof x !== "boolean") bad(`${where} is neither true nor false`);
}
function list(x: unknown, where: string, most: number, least = 0): unknown[] {
  if (!Array.isArray(x) || x.length > most || x.length < least) return bad(`${where}: length`);
  return x;
}
function maybe<T>(x: unknown, then: (x: unknown) => T): void {
  if (x !== null) then(x);
}

/** Columns of one length, each value a whole number between its two limits. */
function columns(
  x: unknown,
  where: string,
  most: number,
  rules: Record<string, [least: number, most: number, mayBeNull?: boolean]>
): void {
  const all = object(x, where);
  let length = -1;
  for (const [key, [low, high, mayBeNull]] of Object.entries(rules)) {
    const column = list(all[key], `${where}.${key}`, most);
    if (length >= 0 && column.length !== length) bad(`${where}: columns differ`);
    length = column.length;
    for (const value of column) if (value !== null || !mayBeNull) number(value, `${where}.${key}`, low, high, true);
  }
}

function names(x: unknown, where: string, limits: Limits): void {
  const entries = Object.entries(object(x, where));
  if (entries.length > limits.names) bad(`${where}: too many`);
  for (const [id, name] of entries) {
    if (!/^-?\d{1,16}$/.test(id)) bad(`${where}: id`);
    text(name, where, limits);
  }
}

/**
 * Throws unless this can be drawn. Anybody may upload anything, and anybody may frame the page and hand it a file, so
 * every value the page reads is looked at here. Fields it does not know are left alone.
 */
export function check(head: unknown, body: unknown, shared: boolean): asserts body is Body {
  const limits = shared ? SHARED : OWN;
  checkHead(head, shared);
  const b = object(body, "body");
  const ids = [0, Number.MAX_SAFE_INTEGER] as [number, number];

  const people = list(b.people, "people", limits.people, 1).map((p) => object(p, "person"));
  for (const p of people) {
    maybe(p.class, (x) => text(x, "class", limits));
    flag(p.me, "me");
    if (p.name !== undefined) maybe(p.name, (x) => text(x, "name", limits));
  }
  if (people.filter((p) => p.me).length > 1) bad("two of me");

  const targets = list(b.targets, "targets", limits.targets, 1);
  for (const x of targets) {
    const t = object(x, "target");
    number(t.id, "target.id", ...ids, true);
    text(t.name, "target.name", limits);
    number(t.max, "target.max", 0, limits.amount);
    flag(t.boss, "target.boss");
    flag(t.object, "target.object");
  }
  names(b.skills, "skills", limits);
  names(b.monsters, "monsters", limits);
  const kinds = list(b.kinds, "kinds", limits.kinds);
  for (const k of kinds) number(k, "kinds", 0, FLAGS, true);

  const time: [number, number] = [0, (limits.seconds + 60) * 100];
  const who: [number, number] = [0, people.length - 1];
  const target: [number, number] = [0, targets.length - 1];
  const change: [number, number] = [-limits.amount, limits.amount];
  columns(b.hits, "hits", limits.hits, {
    t: time,
    who: [-1, people.length - 1],
    target,
    skill: ids,
    kind: [0, kinds.length - 1],
    pet: [0, 1],
    amount: [0, limits.amount, true],
  });
  columns(b.hp, "hp", limits.hp, { t: time, hp: [0, limits.amount] });
  columns(b.breaks, "breaks", limits.breaks, { target, from: time, to: time });
  columns(b.falls, "falls", limits.falls, { t: time, who });
  columns(b.hurt, "hurt", limits.hurt, {
    t: time,
    who,
    change,
    by: ids,
    skill: ids,
    ...(shared ? {} : { left: [0, limits.amount] as [number, number] }),
  });
}

/** The summary alone: the list shows many before any of their files is opened. */
export function checkHead(head: unknown, shared: boolean): asserts head is Head {
  const limits = shared ? SHARED : OWN;
  const h = object(head, "head");
  known(h.v, FORMAT);
  if (shared) {
    known(h.shared, SHARE_FORMAT);
    if (typeof h.day !== "string" || !/^\d{1,2}\/\d{1,2}$/.test(h.day)) bad("day");
  } else {
    if (typeof h.id !== "string") bad("id");
    number(h.start, "start", 0, 1e11);
    number(h.utc, "utc", -1440, 1440);
  }
  number(h.seconds, "seconds", 0.01, limits.seconds);
  const t = object(h.target, "target");
  number(t.id, "target.id", 0, Number.MAX_SAFE_INTEGER, true);
  text(t.name, "target.name", limits);
  number(t.max, "target.max", 0, limits.amount);
  maybe(t.first, (x) => number(x, "first", 0, 1e6));
  maybe(t.last, (x) => number(x, "last", 0, 1e6));
  if (shared || t.pack !== undefined) number(t.pack, "pack", 0, 1e6, true);
  maybe(h.class, (x) => text(x, "class", limits));
  for (const key of ["damage", "dps"]) maybe(h[key], (x) => number(x, key, 0, limits.amount));
  maybe(h.share, (x) => number(x, "share", 0, 1));
  number(h.total, "total", 0, limits.amount);
  flag(h.incomplete, "incomplete");
  maybe(h.party, (x) => number(x, "party", 0, 1e6, true));
  number(h.limit, "limit", 0, limits.seconds);
  flag(h.complete, "complete");
}
