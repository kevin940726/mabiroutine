// The numbers of a fight. No page, no texts. The format is described in CONTRACT.md.

export type Target = {
  id: number;
  name: string;
  max: number;
  first: number | null;
  last: number | null;
  /** How many of them it was. Fights from before 2026-12-29 do not say. */
  pack?: number;
};
export type Head = {
  v: number;
  seconds: number;
  target: Target;
  class: string | null;
  damage: number | null;
  dps: number | null;
  share: number | null;
  total: number;
  incomplete: boolean;
  party: number | null;
  limit: number;
  complete: boolean;
};
/** What only a fight on one's own disk has. */
export type OwnHead = Head & { id: string; file: string; start: number; utc: number };
/** What only a shared one has. */
export type SharedHead = Head & { shared: number; day: string };
export type Person = { class: string | null; me: boolean; name?: string | null };
/** Lists are columns of equal length. Times are hundredths of a second from the first hit. */
export type Body = {
  people: Person[];
  targets: { id: number; name: string; max: number; boss: boolean; object: boolean }[];
  skills: Record<string, string>;
  monsters: Record<string, string>;
  kinds: number[];
  hits: Record<"t" | "who" | "target" | "skill" | "kind" | "pet", number[]> & { amount: (number | null)[] };
  hp: Record<"t" | "hp", number[]>;
  breaks: Record<"target" | "from" | "to", number[]>;
  falls: Record<"t" | "who", number[]>;
  hurt: Record<"t" | "who" | "change" | "by" | "skill", number[]> & { left?: number[] };
};
export type Hit = {
  /** Seconds. */
  t: number;
  /** Index into `people`, -1 when nobody can be named. */
  who: number;
  target: number;
  /** The line it is listed under: a skill, 0 other damage, or one of the two below. */
  skill: number;
  amount: number | null;
  /** Could this hit have had a proc at all, and one of the three that only direct hits have? */
  able: boolean;
  direct: boolean;
  broken: boolean;
  is: boolean[];
};
export type Span = [from: number, to: number];
export type Rates = (number | null)[];

export const PET = -1;
export const OVER_TIME = -2;
export const PROCS = ["暴擊", "強擊", "連擊", "追擊"] as const;
const PROC_BITS = [1, 512, 1024, 2 ** 27];
const BROKEN = 4;
const DOT = 2 ** 36;
const INDIRECT = [2048, 32768, 65536];
const MIN_SAMPLE = 10;
const MAX_BLIND = 0.02;
const MIN_REST = 0.01;
/** Seconds before a fall that are shown, and after it: the killing blow can be logged a moment late. */
export const FALL_BEFORE = 10;
export const FALL_AFTER = 0.5;

// Some flags lie above 32 bits, where & no longer works.
const has = (flags: number, bit: number) => Math.floor(flags / bit) % 2 === 1;

export function sum<T>(list: readonly T[], value: (x: T) => number): number {
  let s = 0;
  for (const x of list) s += value(x);
  return s;
}

/** For lists that may be too long for `Math.max(...list)`. */
export function highest(list: Iterable<number>, least = 0): number {
  let top = least;
  for (const x of list) if (x > top) top = x;
  return top;
}

export function hitsOf(body: Body): Hit[] {
  const h = body.hits;
  const kinds = body.kinds.map((flags) => ({
    tick: has(flags, DOT),
    direct: !INDIRECT.every((b) => has(flags, b)),
    broken: has(flags, BROKEN),
    is: PROC_BITS.map((bit) => has(flags, bit)),
  }));
  return h.t.map((t, i) => {
    const kind = kinds[h.kind[i]];
    const pet = h.pet[i] === 1;
    return {
      t: t / 100,
      who: h.who[i],
      target: h.target[i],
      skill: kind.tick ? OVER_TIME : pet ? PET : h.skill[i],
      amount: h.amount[i],
      able: !pet && !kind.tick,
      direct: kind.direct,
      broken: kind.broken,
      is: kind.is,
    };
  });
}

/**
 * The main target's breaks. Files saved before the evening of 2026-12-29 hold each break several times, and only
 * the last one has an end; the others run to the end of the fight.
 */
export function breaksOf(body: Body, seconds: number): Span[] {
  const b = body.breaks;
  const out: Span[] = [];
  let open: number | null = null;
  const mine = b.from
    .map((_, i) => i)
    .filter((i) => b.target[i] === 0)
    .sort((x, y) => b.from[x] - b.from[y]);
  for (const i of mine) {
    open ??= b.from[i] / 100;
    if (b.to[i] / 100 < seconds - 0.02) {
      out.push([open, b.to[i] / 100]);
      open = null;
    }
  }
  if (open !== null) out.push([open, seconds]);
  return out;
}

/** How often each of PROCS came. Null where there were too few hits to say. */
export function rates(hits: Hit[]): Rates {
  const able = hits.filter((h) => h.able);
  const direct = able.filter((h) => h.direct);
  return PROCS.map((_, i) => {
    const of = i ? direct : able;
    return of.length < MIN_SAMPLE ? null : of.filter((h) => h.is[i]).length / of.length;
  });
}

export type Row = {
  hits: Hit[];
  damage: number | null;
  dps: number | null;
  rates: Rates;
  share: number | null;
  /** The part of the damage that fell into breaks. */
  broken: number | null;
};

/** Everyone's numbers over these hits. A number that would not be honest is null. */
export function tally(hits: Hit[], people: number, seconds: number, incomplete: boolean) {
  const by: Hit[][] = Array.from({ length: people }, () => []);
  const lost: Hit[] = [];
  for (const h of hits) (h.who < 0 ? lost : by[h.who]).push(h);
  const rows = by.map((mine): Row => {
    const blind = mine.filter((h) => h.amount === null).length;
    const damage = blind > MAX_BLIND * mine.length ? null : sum(mine, (h) => h.amount ?? 0);
    return {
      hits: mine,
      damage,
      dps: damage === null ? null : damage / seconds,
      rates: rates(mine),
      share: null,
      broken: damage ? sum(mine, (h) => (h.broken ? (h.amount ?? 0) : 0)) / damage : null,
    };
  });
  const total = sum(rows, (r) => r.damage ?? 0);
  let rest = sum(lost, (h) => h.amount ?? 0);
  if (rest < MIN_REST * (rest + total)) rest = 0;
  if (total && !incomplete && rows.every((r) => r.damage !== null))
    for (const r of rows) r.share = r.damage! / (total + rest);
  return { rows, total, rest };
}

/** Everyone's class instead of the name, and a number when several others share it. */
export function aliases(people: readonly Person[]): string[] {
  const seen = new Map<string, number>();
  return people.map((p) => {
    const job = p.class || "未知";
    if (p.me) return job;
    const n = (seen.get(job) ?? 0) + 1;
    seen.set(job, n);
    return n > 1 ? `${job} ${n}` : job;
  });
}

/** Damage per second over the last `span` seconds, for every second. */
export function rolling(hits: Hit[], seconds: number, span = 10): number[] {
  const n = Math.ceil(seconds);
  const per = new Float64Array(n + 1);
  const out: number[] = [];
  for (const h of hits) per[Math.min(n, Math.floor(h.t))] += h.amount ?? 0;
  for (let i = 0, run = 0; i <= n; i++) {
    run += per[i] - (i >= span ? per[i - span] : 0);
    out.push(run / span);
  }
  return out;
}

/**
 * The same as a picture: the average of the seconds around each second, so that a burst stands where it was. At both
 * ends the window is what there is of it, at least half.
 */
export function centred(hits: Hit[], seconds: number, span = 10): number[] {
  const last = Math.max(1, Math.ceil(seconds * 10)); // tenths of a second
  const until = new Float64Array(last + 1); // damage dealt before each of them
  for (const h of hits) until[Math.min(last, Math.floor(h.t * 10) + 1)] += h.amount ?? 0;
  for (let i = 1; i <= last; i++) until[i] += until[i - 1];
  return Array.from({ length: Math.ceil(seconds) + 1 }, (_, i) => {
    const at = Math.min(last, i * 10); // the last point is the end, not the full second after it
    const from = Math.max(0, at - span * 5);
    const to = Math.min(last, at + span * 5);
    return ((until[to] - until[from]) / Math.max(5, to - from)) * 10;
  });
}

export type SkillRow = { name: string; hits: Hit[]; damage: number; high: number; rates: Rates; other: boolean };

/** One player's damage by skill, most first. Skills of one name are one line. */
export function skillsOf(hits: Hit[], nameOf: (skill: number) => string): SkillRow[] {
  const by = new Map<string, Hit[]>();
  for (const h of hits) {
    const name = nameOf(h.skill);
    const list = by.get(name);
    if (list) list.push(h);
    else by.set(name, [h]);
  }
  return [...by]
    .map(([name, list]) => ({
      name,
      hits: list,
      damage: sum(list, (h) => h.amount ?? 0),
      high: highest(list.map((h) => h.amount ?? 0)),
      rates: rates(list),
      other: list[0].skill <= 0,
    }))
    .filter((s) => s.damage)
    .sort((x, y) => y.damage - x.damage);
}

export type Step = { at: number; to: number; by: number; skill: number; change: number; left: number | null; times: number };

/** More than any real fall has: a made-up fight must not fill the memory. */
const MOST_STEPS = 300;

/** What changed a player's HP around a fall, in seconds relative to it. The same thing within 1.5 s is one step. */
export function stepsOf(body: Body, fall: number): Step[] {
  const h = body.hurt;
  const t = body.falls.t[fall];
  const who = body.falls.who[fall];
  const steps: Step[] = [];
  for (let i = 0; i < h.t.length && steps.length < MOST_STEPS; i++) {
    if (!near(h.t[i], h.who[i], t, who)) continue;
    const heal = h.change[i] > 0;
    const step: Step = {
      at: (h.t[i] - t) / 100,
      to: (h.t[i] - t) / 100,
      by: heal ? 0 : h.by[i],
      skill: heal ? 0 : h.skill[i],
      change: h.change[i],
      left: h.left?.[i] ?? null,
      times: 1,
    };
    const last = steps.at(-1);
    const same = last && last.change > 0 === heal && last.by === step.by && last.skill === step.skill;
    if (same && step.at - last.to <= 1.5) {
      last.to = step.at;
      last.change += step.change;
      last.left = step.left;
      last.times++;
    } else steps.push(step);
  }
  return steps;
}

/** Does this change of HP belong to that fall? Times in hundredths. */
export const near = (t: number, who: number, fall: number, fallen: number) =>
  who === fallen && t >= fall - FALL_BEFORE * 100 && t <= fall + FALL_AFTER * 100;
