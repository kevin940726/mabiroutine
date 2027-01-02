import type { Body, OwnHead } from "../battle/core.ts";

/** A made-up fight of a minute. No real fight and no player's name belongs in this repository. */
export function madeUp(): { head: OwnHead; body: Body } {
  const hits: Body["hits"] = { t: [], who: [], target: [], skill: [], kind: [], pet: [], amount: [] };
  for (let i = 0; i < 240; i++) {
    hits.t.push(i * 25);
    hits.who.push(i % 40 === 39 ? -1 : i % 3);
    hits.target.push(i % 7 === 6 ? 1 : 0);
    hits.skill.push(i % 11 === 10 ? 0 : 101 + (i % 4));
    hits.kind.push(i % 6);
    hits.pet.push(i % 13 === 12 ? 1 : 0);
    hits.amount.push(1000 + ((i * 7919) % 5000));
  }
  const head: OwnHead & Record<string, unknown> = {
    v: 1,
    id: "made-up-1",
    file: "2027-01/made-up-1 稻草人王.js",
    start: 1798812345.678,
    end: 1798812405.678,
    utc: 480,
    seconds: 59.75,
    target: { id: 501, name: "稻草人王", max: 900000, first: 1, last: 0, pack: 0 },
    class: "大劍戰士",
    character: { id: "990000000000000001", name: "甲玩家" },
    damage: 270000,
    dps: 4518.8,
    share: 0.33,
    total: 810000,
    incomplete: false,
    party: 3,
    limit: 0,
    complete: true,
    open: false,
    build: "made-up-build",
    meter: "1",
  };
  const body: Body & Record<string, unknown> = {
    people: [
      { class: "大劍戰士", me: true, name: "甲玩家" },
      { class: "弓箭手", me: false, name: "乙玩家" },
      { class: "弓箭手", me: false },
    ],
    targets: [
      { id: 501, name: "稻草人王", max: 900000, boss: true, object: false },
      { id: 502, name: "小稻草人", max: 20000, boss: false, object: false },
    ],
    skills: { "101": "一", "102": "二", "103": "三", "104": "四", "201": "草叉" },
    monsters: { "501": "稻草人王" },
    // nothing, 暴擊, in a break, 強擊 and 暴擊, 追擊, over time
    kinds: [0, 1, 5, 513, 2 ** 27, 2 ** 36],
    hits,
    hp: { t: [0, 3000, 5975], hp: [900000, 450000, 0] },
    breaks: { target: [0, 1], from: [1000, 2000], to: [1500, 2500] },
    falls: { t: [4000], who: [1] },
    hurt: {
      t: [100, 2999, 3100, 3200, 3900, 3990, 3995, 4051],
      who: [1, 1, 1, 1, 1, 0, 1, 1],
      change: [-50, -60, -700, -800, 400, -90, -1100, 30],
      left: [9950, 9890, 9190, 8390, 8790, 9910, 0, 30],
      by: [501, 501, 501, 501, 0, 501, 501, 0],
      skill: [201, 201, 201, 201, 0, 201, 201, 0],
    },
    holes: { from: [500], to: [700] },
  };
  return { head, body };
}
