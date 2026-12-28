# Tracker data — TW-only source & filtering guide

This repo clones `https://mabinogimobile.nipponhashi.com/tracker/` + `/barter/` but **only 台服 (TW) data**. 韓服 (KR) is preview/not yet live and must never be seeded into `src/data/*`.

## Sources (canonical + cross-ref)

1. **nipponhashi Tracker (primary — tracker only):** `https://mabinogimobile.nipponhashi.com/tracker/` — `server-switch-block [data-server-aware]`, `button[data-server-set="tw"]` active default, hint `預設只顯示台服現在拿得到的內容。切到「韓服」可以看到台服尚未實裝的部分`. This is the **tracker** seeding source; default `tw` view is TW.
2. **Meowka Notebook (primary golden for barter, per user):** `https://mabinogi-mobile-notebook.vercel.app/` + `barter-data.js` — 88 rows, `verified: "tw"|"kr"` (70 tw / 18 kr), `rec: 必換/推薦/首次必換/視需求`. **This is the barter gold set** — do not use nipponhashi for barter seeding.
3. **yenyen DB (historical, no new intake):** `https://mabi.yenyen.dev/` — 86 rows, `地區` (tir/dugald/dunbarton/colhen/ice/dungeon) + `推薦度 必換/首次必換/推薦/視需求`. All shown are TW. Its rows were merged with notebook 70 before 2026-11-27 (70 + 16 extra); new data comes from the client extraction, and the site is treated as outdated (user, 2026-11-27).
4. **nipponhashi Barter (cross-ref only, demoted per user):** `https://mabinogimobile.nipponhashi.com/barter/` — 226 rows `每角色獨立計算`. **Not golden** — only diff to find rows the notebook or the legacy rows miss; never seed from it.
5. **mabitw Daily:** `https://mabitw.com/daily` —韓服前輩 initial KR frame, now **逐項校正為台版實裝**, but still carries `黑洞/結界` weekly counts as 玩家實測 非官方.
6. **bobogameguides Checklist (official-vs-community arbiter):** `https://bobogameguides.com/mabinogi-mobile/checklist/daily/` — Only `專注遊玩活動/公會任務/格里斯貝恩` etc are `官方已確認` (counts+reset+range all明文). `兼職/黑洞/結界/狩獵場頭目` are `社群整理／待核` — **not counted in completion** there, even though they exist in TW.

KO mirrors for diff only: `/ko/tracker/`, `/ko/barter/` — never seed, only diff to find `krOnly`.

## Item Inventory — Reviewed 2026-09-04, cross-ref 6 sources, TW-only (hardcode per user)

**Rule for ambiguous counts:** `召喚結界 7次` and `黑色坑洞 每日1+每週7=14` are **hardcoded as TW per user confirmation** (`confirmed 結界 7次 and 黑色坑洞 7+7次. you can hardcode`), even though bobogameguides still marks them 待核. Descriptions below are stripped of `韓服社群數值` wording and state TW rule as fact. If TW official later publishes different, bump this doc and `tracker.json`.

### ☀️ 每日 (per-char, 06:00 Asia/Taipei)
| id | name | type | max | desc (TW-only) | cross-ref |
|---|---|---|---|---|---|
| daily-dungeon | 週幾地下城 | check | - | 每日 1 次。一／四 閃耀洞穴（金幣）・二／五 璀璨宅邸（寶石）・三／六 燦爛遺跡（催化劑）・日 自選。需先接每週兼職。 | nipponhashi |
| daily-challenge | 每日挑戰 | counter | 8 | 每日 8 個挑戰，會員有另外 2 個專屬挑戰，6 次拿滿額外獎勵。06:00 重置。 | user hand-added 2026-09-04; max 10→8, store v11→v12 caps over-max |
| deep-dungeon | 深層地下城 | check | - | 每天都要見茉莉！消耗魔族貢品進入。貢品每 12 小時 +1、上限 10。 | nipponhashi; bobogameguides 深淵指南 |
| parttime | 兼職 | check | - | 18:00 刷新 1 個 | nipponhashi; bobogameguides 已確認 週一06:00重置 + 每日18:00 |
| black-hole-daily | 每日黑色坑洞 | check | - | 每日更新 1 次，沒用隔天會消失；點一下也會同步更新下面每週黑色坑洞次數。與 `black-hole` 合起來是每週 14 次（每日 7 + 每週額外 7）的另一半。 | **hand-added 2026-10-19**; the daily half of the 7+7 rule; new row id (no store bump) |
| tower | 亡靈之塔 | counter | 20 | 每日 20 次挑戰機會（06:00 重置） | nipponhashi — flipped check→counter back 2026-09-05 now that grab-adjust exists; store v10→v11 carries checked `true` as 20 |
| purple-hole | 深淵的黑色坑洞 | counter | 4 | 約 36 小時 15 分出現一次（無證據顯示維護會影響週期）。女神庭園、冰霜峽谷、雲海曠野、山米爾平原各生成一個。時間為預測值，實際以遊戲內為準。 | **hand-added 2026-09-17**; 2026-12-04: max 3→4 and 山米爾平原 added per in-game clears (witnessed sheet ids in the private listener log); anchor feed-owned (`/purple-schedule`, code fallback 2026-09-30 17:44:35 Taipei in `src/lib/purpleHole.ts`); maintenance stands notifications down only; render-only off-day parking, no store change |

### 🗓️ 每週 (Mon 06:00)
| id | name | type | max | desc (TW-only) | cross-ref |
|---|---|---|---|---|---|
| barrier | 召喚結界 | countdown | 7 | 每小時整點出現（約 10 分鐘）。戰利品次數每週 7 次，週一 06:00 重置，開箱時扣次數。Tile 顯示剩餘（剩 N / 7）。 | **hardcoded per user**; nipponhashi prior "7次為韓服社群" stripped; mabitw 整點出現; bobogameguides 待核 but user hardcodes |
| black-hole | 每週黑色坑洞 | countdown | 7 | 每週更新 7 次，包含每日次數，上限 14 次；優先使用上面的每日次數；此剩餘次數與遊戲內顯示的數字一樣。儲存值是已用的每週額外次數（0..7）；磁磚大字＝遊戲內同一個合計剩餘（0..8），小字＋進度＝`resolved / 14`（已用銀行 + 已過每日 + 今天已用），週日 06:00 後才可能滿 14。 | **hardcoded per user**; 7+7 rule; reworked 2026-10-19: max 14→7 (stored bank; the tile variant shows 14), the daily row added, elapsed days derived from the date; no store bump; an old 0..14 value clamps to 7 on read |
| weekly-goals | 冒險家公會的定期委託 | counter | 無上限 | 每週可重複完成：三項子計數（`subTasks`，深層地下城 3／地下城 5／狩獵場 5）全部完成時自動回報 +1 並歸零。回報次數每週一 06:00 歸零，但三項子計數跨週保留（沒做完的一輪不因重置而消失）。次數僅供記錄，1 即視為完成；磁磚永不顯示 ✓。 | user hand-added; repeatable-quest rework 2026-10-15 (store v22, check → unbounded counter); carry-over 2026-10-19 |
| ↳ weekly-goals-deep-dungeon | 通關深層地下城 | counter | 3 | weekly-goals 的子計數，只在父列展開時顯示，不單獨成列。 | user hand-added |
| ↳ weekly-goals-dungeon | 通關地下城 | counter | 5 | 同上。 | user hand-added |
| ↳ weekly-goals-hunt | 通關狩獵場 | counter | 5 | 同上。 | user hand-added |
| abyss | 深淵 | counter | 3 | 每週通關獎勵 3 次，入場次數無限制；週一 06:00 重置。 | nipponhashi 官方原文 |
| raid-gris | 團隊副本（格里斯貝恩） | counter | 1 | 每個首領每週 1 次獎勵，各難度共用同一次。週一 06:00 重置。 | nipponhashi; bobogameguides 已確認 65級+困難已開放 |
| white-succubus | 團隊副本（白魅魔） | counter | 1 | 每週 1 次獎勵。週一 06:00 重置。 | 補列（以 `tracker.json` 為準；原始來源標註未記錄） |
| field-boss | 野外首領 | counter | 1 | 每週 1 次討伐戰利品，週一 06:00 重置。之後仍有基本獎勵。每日 12/18/20/22 時出現。 | nipponhashi |
| weekend-abyss | 週末就上深淵！ | counter | 3 | 週六 06:00 至週一 06:00 限定。通關深淵 3 次即完成。 | hand-added 2026-11-14; current quest `8879017` active record objective `ClearAbyssDungeon` Count 0..3 (one clear = 1/3, 2026-12-19), completion `170996` closes at 3; old `3405049` (`mabiroutine-private` `quests.md` M-0015) maps to the same row; one completion per character per weekend; Link sends the count |
| weekend-raid | 週末團隊副本！ | check | - | 週六 06:00 至週一 06:00 限定。通關任一團隊副本即完成。 | hand-added 2026-11-14; quest `5595474` (M-0016); fires once per character per weekend, any raid and difficulty; Link sets done |

### 👥 帳號共通
| id | name | kind | desc (TW-only) | cross-ref |
|---|---|---|---|---|
| acc-stella | Stella Pick | account-daily | 每日 1 次免費抽選（06:00 重置） | nipponhashi TW |
| acc-silver | 銀幣箱採買 | account-daily | 商城德卡商店每日銀幣箱——銀幣是副本入場瓶頸，必買 | nipponhashi |
| acc-gem | 碎裂寶石箱 ×10 | account-daily counter 0/10 | 金幣商店每日 10 個——餵星稜鏡製作 | nipponhashi |
| acc-shopfree | 商店免費禮包 | account-daily | 商城每日免費物品領取 | nipponhashi |
| acc-attendance | 每日簽到 | account-daily | 出席獎勵領取 | nipponhashi |
| acc-member | 會員每日領取 | account-daily | 會員每日道具會寄到伺服器信箱（06:00 發放），記得收。 | nipponhashi |
| guild-challenges | 公會挑戰 | account-weekly | 每週全公會完成 80 次公會挑戰，週一 06:00 重置。 | user hand-added (replaces acc-guild-weekly) |
| weekly-challenge | 每週挑戰 | account-weekly counter 0/9 | 每週 9 個挑戰，會員有另外 2 個專屬挑戰，7 次拿滿額外獎勵。週一 06:00 重置。 | user hand-added 2026-09-04; max 11→9 (store v11→v12 caps over-max); moved weekly→account 2026-09-07 per user (store v13→v14 moves progress char→account, max wins) |
| friend-challenges | 好友共同挑戰 | account-weekly | 每週與好友共同完成挑戰，週一 06:00 重置。 | user hand-added |

**Result: `src/data/tracker.json` now 28 TW rows (7 daily + 12 weekly + 9 account; 3 of the weekly rows are weekly-goals' `subTasks` and never render as rows of their own). 2026-12-28 (TW build 59826): retired the expired `event-bf-supply-ticket` row (store v27 targeted prune); added `伊文` 格里斯貝恩 raid stock, `公會商店` under the new `其他` town (account-scoped), and missing TW merchants/stock while dropping retired Season 0 abyss rows and unreleased gold rows. 2026-10-19: `black-hole` reworked — the week row stores the carryable bank (max 7) and a new `black-hole-daily` check carries today's daily; the tile's big number is the game's combined remaining and its fill is the derived `resolved / 14` (elapsed days come from the date), so the row can only complete in the week's last daily slot (Sunday 06:00 → Monday 06:00). No store bump: the new row id is additive and the max change is content-only. 2026-10-15: `weekly-goals` reworked check → unbounded counter (no `max`: tile shows the bare count, never a ✓, done at >= 1; tap +1; the three sub-counters auto-turn the round in when all three complete) — store v22 turns a stored `true` into 1. 2026-09-07: `weekly-challenge` moved to account-shared (progress migrates, max across chars), `acc-field-last` (野外首領尾刀) removed — store v14 prunes it from every container incl. provenance.** 2026-09-04: added `daily-challenge` + `weekly-challenge`, `tower` counter→check, `black-hole` daily→weekly (prior hunt / barter-check / life-weekly / acc-guild-weekly removals already landed). `barrier` + `black-hole` are type `countdown` (倒數: counter semantics, tile shows 剩餘, mobile + desktop; fill still rises with used). No KR rows. 2026-11-14: added two weekend-only rows (`weekend-abyss`, `weekend-raid`); existing rows keep their bucket, the two new rows are bucketed by their window's Saturday, and the store needs no step. 2026-12-19: `weekend-abyss` reworked check → counter (max 3) now that the live quest (`8879017`) exposes the `ClearAbyssDungeon` objective count; no store bump — `coerceCounterBooleans` reads an old check's `true` as 1 and drops `false` on every load/ingest.

**Event rows.** A builtin row with `endTime` is live only before that instant: it is dropped from the tracker and its progress after it, and carries the 活動 chip whose hover/tap shows the end in Taipei time. To retire one, delete its `tracker.json` row; its value is a normal daily bucket and expires on its own, so no store step or sync delete is needed. The field and chip stay for the next event.

**Weekend rows.** A builtin row may carry `weekendOnly: true` (`src/lib/types.ts`): it is a normal weekly row (weekly reset, per character) rendered only inside `Sat 06:00 → Mon 06:00` Taipei. Outside the window it leaves the section lists, the header total, the section denominator and the celebration roster, and it is not parked in 已隱藏項目 either; a closed row renders nowhere. Its bucket is the window's Saturday date (`currentWeekendBucket` in `lib/reset.ts`), so a value cannot outlive the weekend and expires at the Monday reset like any weekly row. The window test is `isWeekendOpen` (the next weekly reset is at most 48h away), read by the same 30s UI clock that removes an expired event row. Custom rows cannot set the flag: the add dialog never offers it, `normalizePersisted` strips it from an import, and `test:tracker` pins the two builtin rows that carry it. Two rows ship: `weekend-abyss` (counter 0..3, quest `8879017`/old `3405049`) and `weekend-raid` (check, quest `5595474`), both in-game event quests (see the private `mabiroutine-private` `quests.md`) that the Link producer ticks.

Unbounded counters (one rule, one shape): a counter with **no `max`** is unbounded — done is read as `>= 1` (`isTaskDone`, TaskRow's `isDone`, the hideCompleted filter), its tile renders the count with no ✓ and no tap-reset, and only `weekly-goals` ships this today. `subTasks` is the single parent→child link (children are real rows with their own ids/values/buckets; they are excluded from section lists, the overall denominator and the celebration roster) and a grouped parent's children CARRY OVER a cycle rollover — their progress is an open round's, not the week's, so a stale bucket is re-stamped instead of pruned (`carriesOverCycle` in `lib/cycle.ts`; the parent's own count is what Monday 06:00 clears, `docs/sync.md` #5) and a half-finished round is never lost to the reset. It needs no extra label field: the parent's body labels a child by its name minus the 通關 verb (`通關深層地下城` → `深層地下城`, `subTaskLabel` in `lib/subTasks.ts`), shown only from the `sm` breakpoint up — a phone's third is ~110px, so it shows the child's emoji and count only. `pnpm test:tracker` enforces the shape + link integrity (label non-empty and unique among siblings).

### Barter — TW-only guidance

- **Primary TW gold set:** `notebook 70 tw` (`verified:"tw"`). These are TW-verified; use as `priority=must` defaults.
- **Historical:** `yenyen 86` (all TW, no new intake) — its rows remain in the old union with notebook 70 + 16 extra TW rows.
- **Full:** `nipponhashi 226` — currently all 226 appear in TW mode, but treat as TW *unless* row has `verified:"kr"` in notebook or `data-available="kr-only"` / hidden when `tw` active.
- `src/data/barter.json` is retired (deleted 2026-10-07; was 107 hand-owned rows: notebook 70 tw base + yenyen union). Curated exchanges now live as `kind: barter` options in `shops.json` (stable `id`, `priority`; the tracker's display text is composed from cost, yield and cap) with order in `src/data/curatedOrder.ts`.
- `src/data/shops.json` (2026-09-12, schema'd by `shops.schema.json`, `$schema`-pointed for editor validation/autocomplete) is the shopping DB: NPC → purchase/exchange options, blocks sorted by town for in-game checking (`kind` omit = shop, spell out barter) with `cost {amount, currency}` (currency omit = gold; gold = per single item, item tokens = per whole exchange; `amount: null` = unfilled gold, enforced token-non-null by the check), `get {amount}` received per exchange (omit when 1), `limit {times, period}` (omit when uncapped; omitted times = uncapped (a bare 1 must be written out); period defaults to daily when times is present, rejected without times), `scope: character|account` (omit = character; account covers the old 伺服器-suffixed caps — today the server-shared barter legs plus the account-scoped gold rows, 安黛莉 聖水, 麗莎 強化秘藥乳化劑, 艾爾文 砂紙, 瓦爾特's five 每週 裝飾 rows and 珍妮佛's eleven 每週 愛心幣 barters), `pool: <npc::town>` on a row that spends another merchant's purchase counter (the partner pins under the owner's id; design in `docs/npc-shop.md` §7). `materials.ts` synthesizes every option into a route at load and merges it with the recipes make/gather/quest routes — single read path, no positional zip, no dual truth. Curated exchanges stay ranking/display-first (priority/pins/order via option `id` + `curatedOrder.ts`); exchange mechanics live here, checked-not-generated. Explorer cap text resolves through `twinTradeLeg` (exact npc+item+outQty shops match owns the display). After touching any of the three files, run `pnpm test:shops` (strict shape + currency + dup + no-trade-routes-in-recipes + shop-gold-only + twin probes + curated completeness + order list; in the `pnpm check` gate since 2026-09-12).
- `src/data/recipes.json` holds make routes (station/level/components/batch/skill) plus gather/quest/drop leaves — never shop/barter (102 legs stripped 2026-09-12 into `shops.json`, 37 emptied entries deleted; `完美繃帶` keeps its pre-empty `routes: []`). Curated from the private item scraper (raw stays in gitignored `suggestions/`) under the same TW-only rule: KR-flagged recipes ship only after in-game verification (`verified: tw-ingame`); known source quirks recorded inline (the source's `棉` typo = `麵`, `完美繃帶` sourceless). Always write `鍊金`, never `煉金`. `鱸魚` resolves two ways: gather-first 釣魚 Lv.25 plus the 貓商人 barter leg (喵幣×20000, 每週 10 次 — corrected 2026-09-12 after the twin-parity check caught barter.json saying 每週 1 次). `銀合金錠` carries four: 金屬加工設備 Lv.4 make (特殊鋼錠×5 + 銀礦石×20 + 煤炭×16, ×3/batch, 約 5 小時 in `note` — no `duration` field in the schema) plus the three non-situational barter legs (艾頓 每週×10, 阿爾米斯 每日 server-shared, 艾琳 每日); the situational 艾琳 合金鋼錠×30 leg also lives in `shops.json` now but the rank engine only falls back to it (once/situational tier). `鱸魚辣魚湯` is a 食物製作台 Lv.4 make (料理 Lv.20, outQty 1 like all food entries); its 白蘿蔔/辣椒粉 have no entries yet and render 找不到資料. 2026-11-27: 泡水的米 is a 食材加工設備 Lv.5 processing row (稻米×30 + 裝水的瓶子×6 → ×5); 稻米/南瓜/茶葉/隕鐵礦石 take their station from the client gatherable nodes (收割/鋤地/日常採集/採礦, level not recorded; notes record the node and region); 金鱗魚/銀鯽魚 are 釣魚 (level not recorded); 藍色繡球花 is 日常採集 on flowers (user in-game 2026-11-27); 禮物用花束 is 黛兒's barter (黏土×100, daily 1). 完美繃帶 still has no recorded source and keeps rendering 找不到資料. Gather-only leaves (銀礦石, 喵幣) intentionally carry no entries: 喵幣 only ever appears as a barter cost inside an alternative route so it never surfaces, while 銀礦石 is a real make component and shows 找不到資料 until it gets a 採礦 entry. → resolved: 銀礦石 now 採礦 Lv.25 (also cleans up the pre-existing 特殊鋼錠 line). 胡椒 already covered both 格莉娜 + 康納, no change. 白蘿蔔/辣椒粉 (珍妮佛 shop) still pending town + limits. → resolved: both 珍妮佛/班克爾 每週 30 次 (gold prices 10000/3000 structured as `price` in `shops.json` and rendered — face tooltips show 金/個, L3 appends a 金幣×N total; the old entry notes are gone with the stripped entries; shop `components` only models item tokens, never gold — enforced by the check). Soup now expands with zero missing leaves. (珍妮佛 NPC portrait still to come.) `休馬斯` chain (2026-09-11): 沙威瑪 is a 食物製作台 Lv.4 make (料理 Lv.13, outQty 1 per food convention), 卓越繃帶 a 藥品製作台 Lv.4 make (藥水調製 Lv.22, ×5/batch — user wrote 藥物製作台, recorded as 藥品製作台 per station precedent); supporting barter legs derived from barter.json (高級布料+ via 潔米, 清淡的肉 via 珍妮佛, four 結晶 via 史帝華). Only remaining unknown leaf: 傷痕花粉末. → resolved: 藥品加工設備 Lv.4 (傷痕花×20 → ×5, ~25min in `note`); 傷痕花 itself still sourceless. → resolved: 採集藥草 Lv.20. Both chains now expand with zero unknown leaves.
- **Resolved in-game 2026-09-06:** `tir-l3`/`col-c2`/`col-c3` are all 伺服器-shared (`perChar=false`) — notebook counts stand (1次/5次/10次), `yen-` twins dropped.
- `perChar` / `limit` / `region` come from the notebook/client data; `priority` tiers are hand-curated from the client handoffs and in-game checks, not invented. `perChar=false` rows (麗莎×3, 阿爾米斯 銀合金錠, 康納 魔力石×2, 安黛莉 聖水×10, 梅文 聖水, 強化秘藥乳化劑, 礦山的魔力石-吉爾摩, 曠野的魔力石-吉爾摩, 伊文 大塊肉) share one tracker value across every character (store v16, 伺服器 badge) — checking on any character checks all of them.
- File order is `TOWN_ORDER` (`src/lib/towns.ts`, game-region order) → npc → `shops.json` items order within one npc (twin-less rows keep a stable tail). Priority is not a file-order key — the tracker lists by town, badges show priority. Same-priority ties in the rank engine resolve to the earliest row, so re-sorting can flip assumed plans — check the probe diff when re-sorting.
- **Default pins are a hand-owned list:** `src/data/defaultPins.ts` (`DEFAULT_PINS`, an array of curated exchange ids and `shop::<npc>::<name>` gold ids) — NOT derived from `priority==="must"`. Curate it by hand; when checking sources by hand, watch for must-priority drift the same way. Pinned rows with a `每週` limit render under the 每週以物易物 subsection (weekly bucket, Mon 06:00); either barter subsection hides when its cycle has no pins. Gold (purchase) rows are seeded only with a stated reason per row (瓦爾特's three 裝飾製作零件 and 珍妮佛's 共鳴板 today; 萊莉's four 幼苗 were removed 2026-11-27); the review and the rule are in `docs/npc-shop.md` § Open questions.
- **Parenthesis width is not freehand.** `shops.json` is the checked record of
  the game's own item text, and it is unanimously half-width: all 9 parenthesised
  names there use `(3級)` and none uses `（3級）`. (Retired history: the deleted
  `barter.json` had once drifted to full-width in 11 rows, which is why those
  blueprint trades stopped matching their shop rows until the names were fixed.)
- **Display is half-width too, and that is a reversal.** `displayName` in `materials.ts`
  used to widen to full-width; it now narrows to half-width, so what renders matches the
  data and the icon files. The width was the reason: measured in the app's font, one
  paren pair is 8.7px wider at the tile name's 13px and 10.7px at the cost line's 16px, so
  a 12-character blueprint name gets 17px back — 15% of the 116px box a two-column phone
  tile gives it. That removed 2 name wraps at 360px, 4 at 390px and all 5 at 430px
  (measured across all 194 rows), and the wraps are what made the mobile tile heights
  vary. It still runs at the render expression, never on a string about to be looked up:
  `MaterialBreakdown` and `giveHasBreakdown` resolve material names against the route
  table by exact key, and transforming a name earlier would silently break the breakdown.
  The rule covers the shop panel, the barter rows, the tracker, the hover card, the
  breakdown, the exported task names, and the barter limit text. A user's own custom task
  name is never transformed — that is their text.
- **It also inserts a thin space (`\u2009`) before a name's own suffix.** `皮革加工設備設計圖`
  followed by `(3級)` has nothing between the ideograph and the bracket, so the two read as
  one stacked block; the thin space is ~2.7px at 13px. It is deliberately not a normal
  space (~4.5px and, worse, a wrap opportunity at a point that is not a word boundary,
  which could start breaking names that fit today). It is display-only, so it is in
  neither the data nor the icon file names, and the `(?<=\S)\((?=\S)` condition is what
  keeps it off the limit text: in `每日 1 次(伺服器)` the character before the bracket is
  already a space, so no space is added between a count and its own qualifier. This is the
  second thing about the helper that a lookup must never see, after the width.
- **Search folds both sides.** `rowMatches` runs `displayName` over the query AND the
  haystack, so a name pasted from the game in either paren width matches a row spelled in
  the other. It then STRIPS the thin space from both sides before comparing, because that
  space is typography rather than content: a paste from the game arrives as `設計圖(3級)`
  with no space and has to match the spaced display form. Without that strip the search
  would fail on exactly the paste it exists to serve, and silently. The same class of bug
  as the 伺服器 one: a display transform leaking into a comparison.
- Two things must not be "fixed" by a blanket width swap: prose punctuation in a
  `note` stays as written, because there the parens wrap a clause rather than a name
  (dungeon-5's `（凱琳/格莉娜 每週 30 次）` is correct as written), and only
  one level exists (`3級`, 21 occurrences) so the parens never disambiguate
  anything. The 伺服器 marker is still GENERATED full-width by `limitText` and narrowed
  by `displayName` on the way out, so it reads half-width with everything else.
- **Pins are two id namespaces, one list.** `barterPins` is a `string[]` holding curated exchange ids *and* ids for the `shops.json` gold rows. A curated row pins under its explicit option `id` (`ShopDeal.pinId === deal.id`), except a pool partner, which pins under its owner's id; a gold row pins under `shop::<npc>::<name>` (`shopPinId` in `src/lib/shops.ts`). That short id is safe because every non-gold leg carries an explicit id, unique file-wide (gated) — measured, 0 collisions, and enforced by a `test:shops` gate that fails with the remedy instead of letting a collision ship. The cost is deliberately absent so a price patch does not orphan a pin. If a second gold listing for the same NPC and item ever appears, give it an explicit `id` rather than widening the key — rewriting existing ids orphans saved pins. Valid ids for pruning and sanitizing come from one helper, `validPinnableIds` in the store, which unions tracker + curated option ids + custom + `shopPinIds()`; a copy of that set that forgets the shop namespace deletes every gold pin on the next version upgrade. Sync needs no change: `pin:<id>` is already id-agnostic, and a dead id adopted from a peer stays until a version bump prunes it, which is how dead pins have always behaved. (Retired 2026-10-07: `barter.json` used to own the curated ids, rows, and order; all three now live in `shops.json` options plus `curatedOrder.ts`.)
- **`shops.json` is town-grouped arrays** (`{ towns: [{ name, npcs: [{ name, aliases?, icon?, items }] }] }`), never keyed objects: key order is a formatter away from a silent reshuffle, and objects cannot hold two same-name NPCs in different towns. NPC order inside a town and deal order inside an NPC follow the arrays; town display sequence follows `TOWN_ORDER`, with a gate keeping file order in sync. Same-name NPCs in different towns are separate entries under their own town (supported, not an error); the same name twice in one town is a `test:shops` failure. **Merchant identity is `npc::town` everywhere except persisted pin ids**: filter values, section keys, pinned-group buckets, drag band ids, twin matching (`twinTradeLeg` takes town), and jump URLs (`?npc=` + `&town=`; a bare `?npc=` with no town resolves to the first group in file order, the old behavior). Displays keep the bare name and suffix the town only where ambiguity would otherwise show (dropdown labels, never silently). An NPC object may carry `aliases` (former in-game names): the shop search is their only consumer, so a rename never moves a section key or a curated pin. A gold row is the exception — the pin id spells the NPC name (above), so renaming a merchant that has them is a store bump plus a remap of the id in `normalizePersisted` (`remapRenamedPins`; v24: 麥爾坎 → 瑪姆斯汀, v25: back to 麥爾坎), which must run before the bucket and drag-order passes, and never a prune, which would drop the pin. The pin id also spells the item name, so a row rename takes the same remap (v26: 料理卷軸：蒸蛤蠣 → 料理卷軸：蒸蛤蜊). Ids that merely embed the old name stay as they are (`yen-蘿拉麥爾坎的鬆軟羊毛枕頭-64`).

## Filtering Rules — manual-only, no fetchers

**You own `src/data/tracker.json` and `src/data/shops.json` by hand. The
suggest/update fetchers are private-local only (gitignored, never committed,
never published); never commit them. Check sources in a browser
by hand:**

1. Open `https://mabinogimobile.nipponhashi.com/tracker/` in TW view (default) for tracker; `https://mabinogi-mobile-notebook.vercel.app/barter-data.js` (`verified==="tw"`) for existing barter rows; `https://mabinogimobile.nipponhashi.com/barter/` for eyeball diff only.
2. Take only TW-visible content: tracker TW tab active; exclude anything marked `韓服`/`KR預覽`/`台服未實裝`; barter excludes notebook `verified==="kr"`. For `barrier`/`black-hole`, use hardcoded 7 / 7+7 above, don't re-derive from KR text.
3. Never use `/ko/*` content for seeding.
4. `召喚結界` and `黑色坑洞` counts are **hardcoded TW** per user (7 and 7+7) — do not overwrite with `韓服社群` fallback.
5. Edit `src/data/tracker.json` and `src/data/shops.json` by hand with filtered rows only (retired 2026-10-07: barter legs used to live in `barter.json`; they are `kind: barter` options now, carrying their stable `id`).

## Maintenance

- On source update, re-run filter, commit `src/data/*`, bump `store` version if schema changes (see AGENTS.md store checklist).
- Do not add `barrier`/`black-hole` back to `韓服社群數值` wording — keep TW hardcoded per this doc.
- This doc is the agent's source of truth for data — do not add KR data even if barter count >226 includes KR preview.

## Source terms (checked 2026-09-05, open-sourcing Phase 1)

Do not re-research from scratch; re-verify only if a source redesigns.

- **nipponhashi (`/about`, `/privacy`):** fan site, no reuse grant anywhere. Posture: 社群公開資訊人工整理, no datamining/packet-sniffing/client extraction; claims NEXON IP-guide compliance; carries the 非官方 disclaimer (NEXON/devCAT 無關, rights belong to owners, in-game wins). Our footer mirrors that disclaimer back.
- **yenyen (`/sources`, `/privacy`):** notebook → yenyen reprint is explicit (已取得作者轉載授權, 骨架從這裡來) but covers that site only, NOT us. Chain also credits Femiwiki (**CC BY-SA 4.0** — share-alike follows derivatives; our note rewrite must be genuinely ours, not a paraphrase hugging the original) and Inven forum authors (no license stated). yenyen ships **no game art** (不使用客戶端解析資料或遊戲美術資產, 物品一律以文字識別) — we ship NPC portraits (in-game captures and client sprite exports) instead, excluded from any CC grant, takedown on request.
- **NEXON game IP guide (KR `m.nexon.com/terms/716` + EN equivalent):** UGC must credit NEXON + game title, non-commercial only, never imply official. Strict clause: non-profit digital contents (applications included) require **prior written consent** via customer center. Decision: disclaimer + takedown path, no pre-consent letter (same posture as the three fan sources). Never add monetization (ads, donations-for-content, paywalled features) without revisiting this.
- **Taiwan scraping law:** facts (NPC/give/get/counts) are low risk; creative expression (`note` commentary, `rec` curation, selection/arrangement as 編輯著作) is protected. Lawsnote precedent criminalized mass-scrape-into-competing-product. Mitigations done: `note` rewrite in user's own voice (two passes) + CC BY-NC stamp shipped (`DATA_LICENSE`, Phase 2); scraper scripts out of the public tree; fetchers stay suggest-only and maintainer-run.
- **Day-one forum posts (e.g. Bahamut 2077):** per user, one-time public knowledge — not cited in footer/README. Dropped from this doc 2026-09-05; do not re-add.
