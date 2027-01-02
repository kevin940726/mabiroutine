// Made-up fights in the real shape, for the picture on /link and for trying the page out. No real fight, no player's name.
import { gzipSync } from "node:zlib";

const START = 1798812000;
const CRIT = 1, BROKEN = 4, HEAVY = 512, MULTI = 1024, CHASE = 2 ** 27, DOT = 2 ** 36;
const KITS = {
  大劍戰士: ["裂地重斬", "迴旋斬", "蓄力突刺", "怒吼", "斷鋼", "終結一擊", "踏步斬", "普通攻擊"],
  弓箭手: ["連珠箭", "穿雲箭", "箭雨", "後躍射擊", "鷹眼狙擊", "爆裂箭", "普通攻擊"],
  火焰術士: ["火球術", "烈焰風暴", "灼熱之環", "隕石", "餘燼", "點燃", "普通攻擊"],
  治癒師: ["聖光彈", "淨化之光", "懲戒", "光之長槍", "普通攻擊"],
  盜賊: ["背刺", "影襲", "淬毒匕首", "連環刃", "處決", "普通攻擊"],
  吟遊詩人: ["不協和音", "強音", "刺耳旋律", "安可", "普通攻擊"],
  冰霜術士: ["冰矛", "暴風雪", "凍結新星", "寒冰碎裂", "普通攻擊"],
};
const MOVES = ["橫掃", "震地", "腐蝕吐息", "落石", "狂暴連擊"];

/** The same numbers every time. */
let seed = 7;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (list) => list[Math.floor(random() * list.length)];
const around = () => (random() + random() + random() - 1.5) / 1.5;
const sum = (rows) => rows.reduce((s, r) => s + r[6], 0);

function make({ id, start, seconds, target, adds = [], people, breaks = [], falls = [], limit = 0, party = null, pack = 0, last = 0, incomplete = false }) {
  const skills = {};
  const numbers = {};
  let next = 51001;
  const skillId = (name) => (numbers[name] ??= ((skills[next] = name), next++));
  const kinds = [];
  const kindOf = (flags) => (kinds.includes(flags) ? kinds.indexOf(flags) : kinds.push(flags) - 1);

  const rows = []; // t, who, target, skill, kind, pet, amount
  people.forEach((p, who) => {
    const kit = KITS[p.class];
    let t = random() * 2;
    while (t < seconds) {
      const down = falls.find((f) => f.who === who && t > f.t && t < f.t + 14);
      if (down) {
        t = down.t + 14 + random();
        continue;
      }
      const k = Math.min(kit.length - 1, Math.floor(random() ** 1.5 * kit.length));
      const burst = 1 + 0.9 * Math.max(0, Math.sin(t / 19 + who));
      const broken = breaks.some(([a, z]) => t >= a && t <= z);
      const hits = 1 + Math.floor(random() * ((k % 3) + 2));
      const at = adds.length && random() < 0.14 ? 1 + Math.floor(random() * adds.length) : 0;
      for (let i = 0; i < hits; i++) {
        let flags = (random() < p.crit ? CRIT : 0) + (random() < 0.22 ? HEAVY : 0) + (random() < 0.3 ? MULTI : 0) + (random() < 0.16 ? CHASE : 0) + (broken ? BROKEN : 0);
        const dot = p.class === "火焰術士" && random() < 0.2;
        const pet = random() < 0.04;
        if (dot) flags = DOT;
        const amount = p.power * (1.9 - k * 0.2) * burst * (1 + 0.35 * around()) * (flags & CRIT ? 1.8 : 1) * (broken ? 1.45 : 1) * (dot ? 0.3 : pet ? 0.4 : 1);
        const when = t + i * 0.12;
        if (when < seconds) rows.push([Math.round(when * 100), who, at, skillId(kit[k]), kindOf(flags), pet ? 1 : 0, Math.max(1, Math.round(amount))]);
      }
      t += 0.7 + random() * 1.3;
    }
  });
  rows.sort((a, b) => a[0] - b[0]);
  const total = sum(rows);
  const max = target.object ? 0 : Math.round(sum(rows.filter((r) => r[2] === 0)) / (1 - last));

  const hp = { t: [], hp: [] };
  if (!target.object) {
    let left = max;
    let mark = -Infinity;
    for (const r of rows) {
      if (r[2] !== 0) continue;
      left = Math.max(0, left - r[6]);
      if (r[0] - mark > 90) {
        hp.t.push((mark = r[0]));
        hp.hp.push(left);
      }
    }
    hp.t.push(Math.round(seconds * 100));
    hp.hp.push(left);
  }

  const moves = MOVES.map(skillId);
  const hurt = []; // t, who, change, by, skill, left
  for (const f of falls) {
    let left = 42000;
    for (const before of [9.2, 7.8, 7.1, 5.5, 4.4, 2.9, 1.6, 0.9, 0.1]) {
      const heal = before === 7.1 || before === 2.9;
      const change = heal ? Math.round(5200 + random() * 3000) : before === 0.1 ? -left : -Math.round(left * (0.15 + random() * 0.3));
      left = Math.max(0, left + change);
      hurt.push([Math.round((f.t - before) * 100), f.who, change, heal ? 0 : 9001, heal ? 0 : pick(moves), left]);
    }
  }
  for (let t = 5; t < seconds; t += 3 + random() * 5) {
    const who = Math.floor(random() * people.length);
    hurt.push([Math.round(t * 100), who, -Math.round(1000 + random() * 6000), 9001, pick(moves), 30000 + Math.round(random() * 12000)]);
  }
  hurt.sort((a, b) => a[0] - b[0]);

  const columns = (list, names) => Object.fromEntries(names.map((name, i) => [name, list.map((r) => r[i])]));
  const fallen = falls.toSorted((a, b) => a.t - b.t);
  const mine = sum(rows.filter((r) => people[r[1]].me));
  return {
    head: {
      v: 1, id, file: `2027-01/${id}.js`, start, utc: 480, seconds,
      target: { id: 9001, name: target.name, max, first: 1, last: target.object ? null : last, pack },
      class: people.find((p) => p.me).class,
      damage: mine, dps: mine / seconds, share: incomplete ? null : mine / total, total, incomplete, party, limit, complete: true,
    },
    body: {
      people: people.map((p) => ({ name: p.name ?? null, class: p.class, me: !!p.me })),
      targets: [
        { id: 9001, name: target.name, max, boss: !pack, object: !!target.object },
        ...adds.map((name, i) => ({ id: 9002 + i, name, max: Math.max(1, sum(rows.filter((r) => r[2] === i + 1))), boss: false, object: false })),
      ],
      skills,
      monsters: Object.fromEntries([target.name, ...adds].map((name, i) => [9001 + i, name])),
      kinds,
      hits: columns(rows, ["t", "who", "target", "skill", "kind", "pet", "amount"]),
      hp,
      breaks: { target: breaks.map(() => 0), from: breaks.map((b) => b[0] * 100), to: breaks.map((b) => b[1] * 100) },
      falls: { t: fallen.map((f) => Math.round(f.t * 100)), who: fallen.map((f) => f.who) },
      hurt: columns(hurt, ["t", "who", "change", "by", "skill", "left"]),
    },
  };
}

const person = (job, power, crit, name, me = false) => ({ class: job, power, crit, name, me });
/** The first is the one on the pictures; Link's card on /link shows its numbers too. */
export const fights = [
  make({
    id: "party", start: START, seconds: 252.4, party: 4, target: { name: "內弗隆" }, adds: ["侍衛", "祭品"],
    breaks: [[58, 70], [131, 144], [214, 226]], falls: [{ t: 96.3, who: 2 }, { t: 183.7, who: 0 }],
    people: [person("大劍戰士", 21000, 0.41, "茉莉", true), person("火焰術士", 25500, 0.48, "伊文"), person("弓箭手", 18800, 0.55, "娜歐"), person("治癒師", 6100, 0.22, "克莉絲")],
  }),
  make({
    id: "crowd", start: START - 5400, seconds: 398.1, last: 0.127, target: { name: "沉睡的古龍薩爾貢" }, breaks: [[120, 138], [301, 316]],
    falls: [{ t: 77, who: 5 }, { t: 140.2, who: 11 }, { t: 290.5, who: 0 }, { t: 290.9, who: 3 }, { t: 350, who: 19 }],
    people: Array.from({ length: 27 }, (_, i) =>
      person(Object.keys(KITS)[(i * 3) % 7], 7000 + random() * 24000, 0.2 + random() * 0.4, ["茉莉", "伊文", "娜歐", "克莉絲"][i], i === 0)),
  }),
  make({ id: "timed", start: START - 86400, seconds: 180, limit: 180, target: { name: "訓練用木人", object: true }, people: [person("大劍戰士", 21500, 0.41, "茉莉", true)] }),
  make({
    id: "pack", start: START - 90000, seconds: 44.6, pack: 3, party: 2, incomplete: true, target: { name: "森林狼" }, adds: ["森林狼", "森林狼", "巨型森林狼"],
    people: [person("大劍戰士", 17000, 0.38, "茉莉", true), person("盜賊", 19000, 0.6, "伊文")],
  }),
];

/** Older ones, of which only the line in the list is ever seen. */
const older = Array.from({ length: 46 }, (_, i) => {
  const name = pick(["內弗隆", "沉睡的古龍薩爾貢", "鏽蝕守門人", "霜語女巫", "深井之眼", "訓練用木人"]);
  const test = name === "訓練用木人";
  const seconds = test ? 180 : 60 + random() * 340;
  const dps = 21000 + random() * 26000;
  const share = test ? 1 : 0.08 + random() * 0.4;
  return {
    v: 1, id: `older-${i}`, file: `2026-12/older-${i}.js`, start: START - 93000 - i * (5000 + Math.round(random() * 9000)), utc: 480, seconds,
    target: { id: 9001, name, max: test ? 0 : 1e7, first: 1, last: test ? null : random() < 0.2 ? random() * 0.5 : 0, pack: 0 },
    class: "大劍戰士", damage: dps * seconds, dps, share, total: (dps * seconds) / share,
    incomplete: false, party: test ? null : 4, limit: test ? 180 : 0, complete: true,
  };
});

export const list = [...fights.map((f) => f.head), ...older];
/** What a saved file says: `fight(id, head, data)`. */
export const saved = ({ head, body }) => [head.id, head, gzipSync(JSON.stringify(body)).toString("base64")];
