# npc-shop ledger

Working ledger for the NPC shop browser: what shipped on `wip/shop-browser`,
why it looks the way it does, and the scoped plan for the one piece of real
work left (pinning gold-only shop purchases).

Data knowledge for the two source files lives in `docs/tracker-data.md`; this
file is about the UI and the pin model, not about scraping or field meanings.

**Read section 0 first.** It is the handoff: what is next, in what order, and
the traps that cost time on this branch.

---

## 0. Start here

### Current facts vs. measurements

The ledger is updated **as the work happens**, in the same commit as the change it
describes — not swept at the end. Current behavior, and the data facts in section 4,
are the parts that must match the tree. Figures quoted inside a decision record are
measurements from the state at the time and are intentionally not updated; when one
disagrees with today's data, it is still history and section 4 is the current count.
If prose about current behavior contradicts the tree, the tree wins and the prose is
the thing to fix.

### Status

The shop browser is merged into `main`; this ledger records the build.

The prototype era is over: the `?shopproto=` / `?gridproto=` / `?rows=1` gates are
gone, `src/proto-grid/` no longer exists, and the grid is the only shop view. See
section 5 for the fold-in that did it and the proto-era commit list it replaced.

Historical note, since the ledger was written as the work happened: commit 1 was a
discarded prototype, 2-8 the shop browser, 9-15 the gold-pin work, 16-21 the data
and test work, and the commits after that were the grid rebuild.

### What is next, in order

**No code work is left.** Every open item from this ledger is closed: gold pins
shipped, the panel shipped, the grid folded in, shop and barter coverage agrees in
both directions, and the `test:shops` blind spot that let two data defects through
is closed. What remains before this reaches users is a push, not code.

1. Push, as a separate decision.

Deliberately **not** doing, and why:

- **Item icons.** 169 distinct item names for the shop view, all with art from the
  catalog source. A capture pipeline was
  built and proven on 11 of them, then deleted: the stock-count pill in the
  in-game tile overlaps the art and could not be removed without leaving visible
  notches, and the user called the effort not worth it. Revisit only with a
  capture method that avoids the pill.
- **Reminder bells for gold pins** and **seeded gold pins** — both declined by the
  user, with reasons in section 2. Do not re-open without new information.
- **Removing `barterFilters` from the store.** Done at store v20. It was left
  persisted after the old barter explorer was deleted and nothing read it; the
  v19→v20 step deletes the field and the sync layer no longer emits or reads its
  `filter:*` keys.
- **The pinned-list fold (`prefs.pinnedCollapsed`).** Also store v20, in the same
  step as the `barterFilters` removal — the step only fills defaults and prunes,
  so the two changes share one version. Per device, not synced (how much room the
  screen has is a property of the device), and it defaults open, so an existing
  save behaves as before until the user folds a section.
- **A store version bump for gold pins.** Reasoned out in section 2; adding one
  would be wrong.
- **Widening the pin id.** `shop::<npc>::<name>` is correct because every barter
  row is curated, so the namespace is the gold rows, which are unique on
  `npc::name`. If a second gold listing for one NPC and item ever appears, give
  the shop row an explicit `id` instead — widening the key orphans saved pins.
  (Amendment 2026-10-05: the rule is now first-in-file-keeps-the-bare-id,
  qualify only the newcomer — same constraint, stated as a procedure — and a
  `test:shops` gate enforces the uniqueness instead of a comment asserting it.)

### Traps on this branch

Each of these cost real time and will again.

- **CJK and PowerShell: see `AGENTS.md` § "Editing CJK files" for the measured rules.**
  Short version, since the original note here overstated it: the *terminal display* of
  CJK is what gets mangled (`必換` prints as `����`), and that is not file damage — a
  `Get-Content -Raw | Set-Content` round-trip was byte-identical on PS 7.6.6. The
  genuinely destructive form is `Set-Content -NoNewline` on an **array**, which silently
  collapsed a 429-line file to one line. Use the editor's own edit tool; if output looks
  corrupted, confirm with a real file read, never with the terminal.
- **Test harnesses: write CJK literals, never `\uXXXX` escapes.** Escapes written
  into a `.mjs` file got mangled twice and produced false readings that looked
  like real bugs (a "missing" 伺服器 badge, a "missing" pin button). Both were
  harness bugs, not app bugs.
- **`element.click()` via `page.evaluate` bypasses actionability checks.** Using
  it to select dropdown items is what let a 37-item menu pass tests while the
  lower half of the list was physically unclickable: the menu panel was
  `overflow-hidden` with no max-height. Prefer a real `locator.click()`; if it
  times out with "element is outside of the viewport", that is a genuine bug.
- **`AGENTS.md` said the store was at `v17`. It is at 19.** Corrected 2026-09-27.
  The authoritative numbers are `useAppStore.ts:305` (`initial.version`) and
  `:1110` (the persist config's `version`), which must match.
- **Never name an item, NPC or string that came out of a terminal.** PowerShell
  mangles CJK on the way out, so a node script piped or redirected through it
  returns mojibake. Writing plausible-looking names over the top of that is
  fabrication, and it happened: an explanation of the pin-id collisions quoted
  an NPC and two items that do not exist anywhere in the data (0 occurrences
  across all four files), invented to fill in unreadable output. The fix is
  mechanical: have the script write the file itself with
  `fs.writeFileSync(path, text, "utf8")` and read *that* back, or query with the
  read/grep tool. Counts and ids are ASCII and survive the console, so a summary
  full of numbers can still be trusted while any prose in it cannot.
- **The load-time sanitizer has no test coverage.** The `barterCustomOrder`
  filter lives in the store's load path, not in `migratePersisted`, so
  `scripts/migration-check.entry.ts` cannot reach it. A green `pnpm check` does
  not prove it. This is the one change in Phase A with that gap.
- **The dev server is the user's.** It runs on `localhost:5173` and they start
  it. Do not start, kill, or restart a long-running dev server. A throwaway
  `pnpm exec vite preview` on another port, started and killed inside one
  command, is fine when the dev server serves stale modules.
- **A test that passes because its setup silently failed is the same failure as
  the original bug.** A sabotage script anchored on `"\n"` did not match the
  CRLF working tree, exited non-zero, and the `test:shops` run that followed was
  green against unmodified data — which I read as the defect being caught. Check
  the setup's exit code and confirm the mutation is present before believing a
  verification. Two more setup scripts in this session "passed" for the same
  reason.
- **Guarding an edit to formatted JSON: compare parsed structures, not lines.**
  Deleting one key from `shops.json` shifts every later line, so a "exactly one
  line changed" guard reported 1434 differences and refused a correct edit. A
  verbatim substring guard fails too, because the file is pretty-printed. What
  holds is a recursive diff of the before/after objects asserting exactly one
  change at exactly one path. Assert the *meaning* of the edit, not its shape in
  the file.
- **Do not hand-write a measured number into this file.** "23 barter-only, 14
  mixed" was typed from a hunch; measured, it is 24 and 13. Every count in
  section 4 came from a script that wrote a UTF-8 file, and re-running it after a
  data change is the only way these stay true.
- **Two house rules, both learned the hard way in the grid prototype.**
  1. **Never truncate; always wrap.** A cost line forced to one line with
     `truncate` turned 麗莎's two 10-character names into 稀有鍊金術再燃… . A
     wrapped second line costs height but hides nothing. The one exception is the
     tile's title, which keeps `line-clamp-2 min-h-[2lh]`: that reservation is
     what every tile on the grid aligning its limit row depends on, and the longest
     real title is 13 characters against 18 that fit, so two lines is never
     reached by real data. The barter COST band is the second exception, added
     later: it holds one line so a long give cannot orphan its own `×N` onto a
     second line, which means a give name longer than the tile is cut at the tile's
     edge. The two facts it carries read wrong split, and that trade was taken
     deliberately.
  2. **Never use the `title` attribute.** No HTML tooltips anywhere in `src/`.
     The last one (on the schedule button in `SchedulePopover.tsx`) was removed and
     it keeps its `aria-label`; the popover it opens carries the same label. React
     component *props* named `title` (`TrackerSection title=`, `ExpRow title=`) are
     unaffected — they are props, not attributes.
- **Fitting text to a width: what was tried, what failed, and the tool that
  actually does it.** This is the long one; it cost most of a session.
  - **The problem.** 麗莎 has two barter rows whose cost line, 稀有鍊金術再燃燒催化劑
    ×50, is 181px at 14px against a 144px content box in a 4-column tile.
  - **Hardcoding the width fails** as soon as the reader's font differs. A reader
    with a larger default font changes both the glyph widths AND the tile width
    (measured: the 4-column content box goes 144px at root ×1, 181px at ×1.25,
    162px at ×2 at the same viewport).
  - **A CSS clamp cannot fit text.** `clamp(min, 100cqw / N, max)` needs one
    divisor to encode "the widest run in em", but the ratio the text needs varies
    per item and per breakpoint. Measured, `100cqw` also did not track the tile's
    content box under a scaled root font. There is no CSS `fit-content` for font
    size; anything that fits text must measure it.
  - **Measuring + `setState` oscillated at 60Hz.** The hook watched `<html>`
    attributes with a `MutationObserver`, and its own state write changed the
    layout it was watching: a two-state flip every frame, `changes=59` in a
    60-frame sample. Two more mistakes in the same hook: it wrote candidate sizes
    onto the live element (`scrollWidth` on a truncating block always equals
    `clientWidth`, so its overflow probe was a false negative), and it searched for
    "the largest size that fits", which under a large root font returns a size
    LARGER than the author's.
  - **What works if you need real fit-to-width: `@chenglou/pretext`.** MIT,
    v0.0.9, zero runtime deps. `prepare(text, font)` does the one-time canvas
    measurement and returns an opaque handle; `layout(prepared, maxWidth, lineHeight)`
    is pure arithmetic after that, no reflow. `measureLineStats(prepared, maxWidth)`
    returns `{ lineCount, maxLineWidth }`, and `maxLineWidth` is the tightest width
    that still fits the text — the shrink-wrap primitive CSS lacks. Deferred, not
    rejected; the deciding factor was that it solves a 2-of-194-tile problem.
  - **Measured cost of pretext**, because "it should be small" is not a number:
    raw ESM 145.8 KB over 8 files, **minified 46.4 KB**, **minified+gzip 16.1 KB**
    for the base entry point. **Not tree-shakeable**: the package has no
    `sideEffects: false` and `layout.js` statically pulls `analysis.js` (48.6 KB),
    `line-break.js` (31 KB) and `generated/bidi-data.js` (23.4 KB), so importing
    just `prepare` + `layout` still gives you the lot, bidi tables included.
  - **If you adopt it, three obligations, none of which runtime calculation
    removes:** (a) pass a whole font stack like
    `-apple-system, BlinkMacSystemFont, "Segoe UI", …` verbatim — that is fine,
    `ctx.font` takes a family list and resolves it the same way CSS does, so no
    font-naming change is needed; (b) resolve `rem`/`em` to px yourself and
    re-`prepare` when the root font changes, since pretext cannot read your CSS;
    (c) verify on macOS, because pretext's own `PLATFORM_BUGS.md` flags
    `-apple-system`/`system-ui` as unsafe for `layout()` accuracy there. It also
    measures the size you pass, so a browser minimum-font-size setting can make it
    confidently wrong. Prefer whole-pixel sizes;
    Firefox rounds fractional canvas font sizes, which can wrap differently.

### Running and verifying

- `pnpm check` is the gate: lint, shops, migrations, engine, quota, SQL smoke,
  fallback, sync, build. The `api-live` and `browser-e2e` sync suites skip
  loudly without `pnpm dev:api`; they do not cover this code.
- Browser checks were done with `playwright-core` driving the already-running
  dev server, in throwaway scripts under
  `C:\Users\User\AppData\Local\Temp\opencode\pwtest\`. Nothing was committed for
  that work; a committed harness (`pnpm test:shop-e2e`,
  `scripts/check-shop-e2e.mjs`) landed later on the same Playwright stack and now
  covers these paths.
- Useful selectors: the NPC field is `getByRole("button", { name: "NPC" })`, the
  town field `name: "城鎮"`, the multi-select `name: "優先度"` (options are
  `menuitemcheckbox`), the kind field `name: "交易類型"` (options are
  `menuitemradio`), and every tile carries `data-shop-tile`. The tile a jump
  focuses carries `data-tile-key="<pinId>"`.
- **Tab count trap.** Since both tabs stay mounted (`<Activity>`), the shop tab's
  `h1` and its `getByText` matches are in the DOM even while the tracker is shown.
  Scope a locator to the visible region or you will count hidden nodes.

---

## 1. What shipped

### The fork, and how it was decided

Eight layouts were built and thrown away (variants A-M) behind a
`?shopproto=` gate. The gate is gone. The winner was **K, compact selectors**:
a town dropdown, an NPC dropdown, and one content panel. The deciding argument
was that once a direction is chosen, the remaining work is polish, and polish
done in a prototype shell gets written twice because the shell reimplements
search, pin, and selection state.

These layout rules were kept when the grid replaced the row layout; the one about
the per-NPC `金幣` / `以物易物` tab pair was retired by the grid, which does not
need a toggle because both kinds render as tiles and 類型 filters them.

| Rule | Why |
|---|---|
| All shop rows, not just the curated barter ones | The old tab showed a flat 107-row curated list, hiding most real trades |
| A tab renders only when that NPC has that kind of trade | A barter-only NPC gets no dead 金幣 tab |
| Default order is `curatedOrder.ts`, gold last | The curated order is hand-written intent; `shops.json` order is not |
| No item icons | 169 distinct item names for the shop view, all with art; not worth the capture |

### Files

| File | Role |
|---|---|
| `src/lib/shops.ts` | Adapter over `shops.json`. Curated `ShopDeal` with `curatedIndex` / `barterId` / `scopeAccount`, `costText`, `getText`, `pinId` |
| `src/components/MerchantPanel.tsx` | The whole tab: filters, search, jump/返回, pin resolution and the header. Exports one component |
| `src/components/shop/types.ts` | `ShopRow`, the one row type the grid and the panel both name. Lives here so neither imports the other |
| `src/components/shop/NpcFace.tsx` | The NPC portrait with its initial fallback. Moved out of the panel for the same reason |
| `src/components/shop/shared.tsx` | Grid pieces: `TradeGrid` (sectioning), `TradeLine` (the trade popover), `compareRows`, `PRIORITY`, `limitOf`, `pinButton`, `GRID` |
| `src/components/shop/Cost.tsx` | One price, as every surface shows it: the currency→art table and the amount. Its own module so the material breakdown can read it without a cycle through `MaterialHoverCard` |
| `src/components/shop/Tile.tsx` | The tile, its merchant band and the price line |
| `src/components/shop/ShopGrid.tsx` | The grid entry point the panel mounts |
| `src/components/MenuSelect.tsx` | Shared dropdown-select. Takes an optional per-option `group` (rendered as a heading), optional `ariaLabel`, optional `contentClassName`, and floors the popup at the trigger width |
| `src/components/ui/dropdown-menu.tsx` | Capped to Radix's available height and made scrollable. This is what made every NPC reachable |
| `src/App.tsx` | Lazy-loads `MerchantPanel` on the 商店 / 以物易物 tab. There is no A/B harness any more |

### Decisions worth remembering

- **No router.** Deep links are query params, matching the existing
  `?task=` / `?chars=` reminder convention. `?npc=` is deliberately **not**
  stripped after use, unlike those, so an NPC view is shareable and survives a
  reload. The panel reads it once on mount and forces `town` back to `all` so a
  stale town can never hide the deep-linked merchant.
- **Pins are the tracker's pins.** The grid's `pinButton` writes the store's
  `barterPins` directly, with no panel-local list. One pin per barter id, shared
  with the tracker tab, synced, and visible from a second device. Verified: pin in
  the panel, the tracker renders it, survives a tab switch and a reload.
- **The 已選 count is the tracker's count**, so it opens at the seeded default
  pins (9) rather than 0. Intended, but visible.
- **All rows are pinnable.** Curated barter rows pin under their explicit option
  `id`, or their pool owner's; gold rows pin under a `shop::` id, or their pool
  owner's. See section 2.
- **Item names are spelled one way on screen.** Parenthesis width is half-width
  everywhere the user reads, on every screen, matching the data files and the icon
  file names, with a thin space before a name's own `(3級)` suffix, and search
  accepts either width and either spacing. Owned by `docs/tracker-data.md`;
  recorded here because it touched every screen rather than one, and because the
  direction was reversed late: full-width was the original choice and half-width
  won on width (a paren pair is 8.7px at 13px, which is the difference between one
  line and two on the longest blueprint names).
- **A renamed merchant is still findable.** `shops.json` may carry former names in
  `aliases`; the shop search folds them into its haystack, and nothing else reads
  them: no label, no `?npc=` resolution, no pin. 尚 is 史恩, 麥爾坎 is 瑪姆斯汀 and
  伊比 is 貝蒂 as of 2026-11-18; the client renamed all three back on 2026-11-25, so
  today the names are 尚, 麥爾坎 and 伊比 and the older spellings are the aliases. A
  rename that reaches a gold row also rewrites its pin id — see the pin-id note in
  `docs/tracker-data.md` § Item Inventory.
- **Search reaches the recipe behind a barter cost.** A query matches the cost's
  make tree at any depth, so 稻米 finds 歐絲拉's 鐵錠 through 咖哩飯 › 飯 ›
  泡水的米. Only `make` components are followed: a `barter` or `shop` leg is an
  acquisition trade, not a recipe, and the data often has several (愛心幣 has
  three), so indexing one is arbitrary and indexing all is noise. Route labels
  (收割, 食材加工設備) are not searchable. A deep hit prints `材料含 <ingredient>`
  on the tile, naming the nearest match when several do.
- **Deliberately not built:** item icons (see section 0), reminder bells and
  seeded gold pins (see section 2). Removal of `barterFilters` used to be on this
  list; it shipped at store v20 (see section 0).

### Verified

`pnpm check` green (shops, migrations, engine 300 iterations, quota, SQL
smoke, fallback, sync; the `api-live` and `browser-e2e` suites skip loudly
without `pnpm dev:api` and do not cover this code). In-browser at 1440px and
390px: no console errors, no horizontal overflow, deep link survives reload and
ignores an unknown name, every NPC reachable by mouse, pin shared with the
tracker and persisted, grouped NPC list one heading per town, popup never
narrower than its trigger.

---

## 2. Gold pins: shipped

Pinning gold-only purchases is **built and merged into this branch**. All rows are
pinnable. Phases A to D each landed as their own commit, in this order:

| Phase | Commit | What |
|---|---|---|
| A: ids and model | `Give shops.json rows a pin id, and the store a shared valid set` | `shopPinId`, `ShopDeal.pinId`, `TaskSource` += shop, `shopMeta`, `validPinnableIds`, `shopDealToTask`, mixed ordering, widened load filter |
| B: tracker rows | `Render a pinned shop purchase on the dailies` | `TrackerSection` resolves both namespaces, `TaskRow` grows a shop case |
| C: panel affordance | `Put the pin button back on the 102 rows that had none` | A pin on tiles and on uncurated rows, one shared button, `已選交易` matches on `pinId` (the tile and row components it used were later replaced by the grid; see section 5) |
| D: sync and docs | `Sync a shops.json pin, and say so in the docs` | E2 adoption case, `docs/tracker-data.md`, both READMEs |

Still deliberately not done: reminder bells (decision 1) and seeded gold pins
(decision 2), both for the reasons recorded under "Open questions — answered".

### Two premises in this ledger were wrong, and the data said so

Worth keeping, because both were reasoned rather than measured.

1. **The recommended id `shop::<npc>::<name>` collided — and then it didn't.**
   It was justified by `npc::name` being unique across the gold rows, which is
   true but irrelevant on its own, because the namespace also covered barter
   rows nobody had curated. Over the 192 rows that existed at the time (194 now,
   after 阿蘭雯 was added) `npc::name` collided **9 times**, 4 of them across
   kinds: 基利安 sells 四葉草 for 750 gold and also trades
   蒜香橄欖油義大利麵 ×1 for it; 艾琳's 銀合金錠 goes for 特殊鋼錠 ×3 *and*
   合金鋼錠 ×30; 愛麗沙's 麵粉 goes for 雞蛋 ×3 *and* 薰衣草花 ×1.

   The first fix was a fourth `::currency` segment, which made all of them
   distinct.
   That turned out to be treating the symptom. Two measurements collapsed it:
   in all 4 cross-kind pairs the **barter** side was already curated and it was
   the **gold** side that was not; and in all 5 barter-vs-barter pairs **both**
   sides were already curated. So no collision sat between two rows that both
   needed a `shop::` id.

   The real cause was upstream: 8 blueprint barter rows were failing to match on
   bracket width alone (`(3級)` vs `（3級）`), which is what left them uncurated
   in the first place. Folding that in `matchKey` made all 98 barter rows
   curated, the `shop::` namespace became exactly the 94 gold rows, and those are
   unique on `npc::name`. The short id is now correct on its own terms, and the
   currency segment is gone.

   The data was then unified as well, so the fold is defence rather than a
   necessity: `shops.json` is the checked record of the game's item text and is
   unanimously half-width (9 of 9), and the 11 full-width rows in `barter.json`
   were the drift. Prose parens in a `note` are a different thing and stay as
   written rather than being swapped.

   The lesson worth keeping: I reached for a key that was unique across a
   *narrower* set than the one the key had to cover, and the symptom I found
   (9 collisions) was measured on the right set while the fix was reasoned from
   the wrong one. Measure the set the key must span, not the set that is handy.
2. **Sync adoption does not filter dangling ids.** The plan implied a peer could
   not inject an id for a row that no longer exists. It can: the protocol unions
   every `pin:` key into `barterPins` and has no catalog to check against. A dead
   `shop::` id survives until a version bump prunes it, which is exactly how a
   dead barter pin has always behaved. Proven by the E2 case and by fixture T.

### Two things the work list missed, found while building

- **清除本區** resolved pins through row-finding and skipped anything
  else, so a gold counter would never have been clearable. `pinCycleOf` and
  `isServerSharedPinId` now resolve both namespaces. (The button was later removed
  from the section header as unused; the `clearSection` store action and the
  resolution it depends on are unchanged, and the sync case still pins them.)
- **The load-time `barterCustomOrder` filter** was barter-only, so a shop pin
  would have dropped out of the drag order on every load. Widened to the shared
  set. This is the change the ledger had flagged as having no automated
  coverage, and it still does not: `normalizePersisted` is not exported, so
  `migration-check` cannot reach it. The migrate-step prune *is* covered, by
  fixture T.

### Id namespace, for whoever edits this next

`barterPins: string[]` holds both curated exchange ids and `shop::` ids. Valid ids
come from one helper, `validPinnableIds` in the store, which unions tracker +
curated option ids + custom + `shopPinIds()`. Every prune step calls it. **If you add a
third id space, that helper is the only place that learns about it** — a step
that rebuilds the set by hand is how every gold pin gets deleted on the next
version upgrade. The v5 step is the one deliberate exception: it treats an
unknown id as corruption and reseeds, so it stays barter-only.

`ShopDeal.pinId` is the single place a deal's pin identity is decided, and
`ShopRow.pinId` carries it into the panel. Do not reuse `ShopRow.key` for this: it
includes the row's index within its NPC and is not a stable id.

### Tradeoffs taken, so they are not mistaken for oversights

- A tile's pin target is `size-6`. It was measured against the shipped row button's
  44px, and the grid kept the denser target: a tile has room for one control and the
  emerald fill makes the action read as the same one the tracker uses. The row
  buttons are gone now (section 5), so the compact target is the only one.
- A shop row keeps its yield in the title ("紙 ×5") where a barter row strips it,
  because the barter hover card spells out the full exchange and a shop row has
  no such card.
- The material breakdown shows for a barter-only item, and stays shut for one
  that is also sold, handed out as a 通關獎勵, dropped or disassembled. A
  breakdown that decomposes a trade is worth reading; one that presents a guess
  between several acquisition routes is not. The earlier "a lone route stays
  shut" rule hid the barter case along with the shop and gather ones, which is
  why 凱琳特製全麥麵包 looked broken rather than deliberately suppressed. Eleven
  items gained a `quest` route in `recipes.json` to express this, since the data
  recorded no source for them. 愛心幣 and 喵幣 are quest currencies, so `quest` is
  their real source rather than a stand-in. Five of the eleven had no entry at all
  and were suppressed only by that absence, which is the fragile form of the same
  fact: any of them becoming a barter get in `shops.json` would have started
  showing a breakdown with nothing in the data to stop it.
- 豆乳防風草蛋糕 was the one item whose own recipe was missing rather than its
  source. It now carries its 食物製作台 Lv.4 / 料理 Lv.13 recipe, along with the
  three ingredient rows missing behind it: 豆乳 and 泡水的豆子 at 食物加工設備
  Lv.4, and 防風草 gathered at 鋤地 Lv.10. Craft time is not a route field, so it
  rides an entry `note` (自行加工約需 55 分鐘 / 約需 20 分鐘), the form 傷痕花粉末
  and 銀合金錠 already use; nothing reads it. 食物加工設備 rows carry no `skill`,
  because that station has none; only 食物製作台 rows do.
- Shop pins carry no 必換 badge. Every barter leg carries its tier inline, so there are no uncurated rows left to fall back to a `shop::` id.
- Ordering is curated-order-list order, then shops.json order, both spaces sinking
  unknown ids to the end so a stale id cannot displace a real one. That is
  decision 3, and it is why the load-time order filter is load-bearing.

### Verified

`pnpm check` green. 19 migration fixtures including T. E2 proves a real `shop::`
id is adopted from a peer and a fabricated one is accepted by the protocol.
In-browser at 1440px, against the then-14-row 康納 list: 14 gold tiles, each with a
pin button, 已選 9 to 10 on pin, the row appears in 已選交易, the tracker shows it
under 以物易物已釘選 sorted
after the barter pins reading "50 金幣 · 不限次數" with no material card, and it
survives a reload. No console errors.

### Open questions — answered

Decided by the user 2026-09-27:

1. **Reminder bells: no.** Gold pins are not reminder-eligible. "Go spend gold"
   is not the same kind of reminder as "gather these eight herbs". Keep step 8
   out of the plan; do not touch `useHourlyReminders`.
2. **Seeded gold pins: not until a row earns it.** `src/data/defaultPins.ts`
   was barter-only until 2026-11-04, when 瓦爾特's three 裝飾製作零件 rows joined
   it (user decision; each is a make input, so the "a *reason* per row" test
   below is met), 2026-11-06, when 萊莉's four 幼苗 decoration rows joined
   it (user decision; decoration purchases rather than make inputs, so this is
   an explicit exception to that test), and 2026-11-09, when 珍妮佛's 共鳴板
   joined it (user decision; the client flavor says it is a crafting part and
   the row is 必換, so it is the second explicit exception until a `recipes.json`
   route consumes it). The 幼苗 exception was retired 2026-11-27: the four rows
   keep 必換 but are no longer default pins (user decision). The rule stands: a
   gold row is seeded only with a stated reason, never because it has a weekly
   cap.
   Reviewed again 2026-10-20 and deferred: "gold-only item, weekly cap" screens
   too broadly to seed as it stands. Most gold-only items have no barter output
   and no `recipes.json` route only because the source data does not model their
   gathering, and the weekly-limited set is dominated by quest-board scrolls (buy
   the one the board asks for) and unmodelled reagent/hide inputs. What makes
   a small, defensible set is a *reason* per row: an item a `recipes.json` make
   route consumes, or one that completes a chain an existing default pin already
   spends.
   Seeding is cheap because the derived `shop::<npc>::<name>` ids need no
   minting and no pin migration, the prune steps and `seedMissingDefaultPins`
   already accept `shop::` ids, and the store keys `DEFAULT_MUST_PINS` on
   `deal.pinId` — the same key for both namespaces, where `deal.id` is null for
   gold rows and would have dropped a `shop::` entry in silence (that silent drop
   is why `test:shops` now asserts every `DEFAULT_PINS` id resolves to a deal).
   Minting an explicit `id` for every gold row is NOT the way in: the shops gate
   requires a `priority` beside an `id`, and changing a pinned row's id orphans
   saves. Tiering gold rows with `priority` is an independent, data-only
   decision — the schema, gate, tile and panel filter already read it.
3. **Ordering: after the barter pins, and reorderable.** Shop pins sort after
   barter pins in `shops.json` order by default, and the user can drag them
   anywhere. This makes step 3 load-bearing rather than cosmetic: the drag order
   array must accept a mixed list, not just barter ids.
4. **Account-scoped gold rows: yes.** `scope: account` mirrors barter's
   `perChar: false`, keeping value and hide state in the account scope.

### No version bump was needed, and that is load-bearing

The whole branch is unreleased and the gold shop is unreleased too, so no user
could hold a gold pin when this landed. Against the store's own trigger for a
bump (a changed persisted shape):

- `barterPins` stays `string[]`; only its *values* widen. No shape change.
- `barterCustomOrder` stays `string[] | null`. No shape change.
- `shopMeta` is an optional key on the `Task` value type, never written for
  custom tasks, and `TaskSource` merely gains a member. Neither appears in the
  persisted state object.

So the 19 to 20 step collapsed to nothing, and no migration fixture is required
for a migrate step. **This stops being true the moment the branch ships.** If
gold pins ever ship to users and the persisted shape then changes, both the bump
and a fixture come back — and the prune steps must already be calling
`validPinnableIds` by then, which they now are.

---

## 3. Other known follow-ups

1. **Dead code: fully resolved.** `BarterExplorer.tsx` lost its 107-row list UI
   (429 to 283 lines) along with the explorer-only `PRIORITY_ORDER` /
   `PRESENT_PRIORITIES` / `TOWNS` and nine imports. What remained was only what the
   panel reused: the two row components, the pin buttons, `BarterJsonRow`,
   `capText`. The file was misnamed for what it held and a rename to something like
   `BarterRows.tsx` was considered and rejected as churn. **The fold-in then deleted
   the file outright**: those row components existed only for the `?rows=1` view the
   grid replaced, so there was nothing left to rename. See section 5.

   `barterFilters` / `setBarterFilters` in the store were unreferenced but still
   persisted for a while. They are gone as of store v20: the field is deleted by
   the v19→v20 step and the sync layer no longer carries its `filter:*` keys. The
   panel's own 優先度 and 類型 filters are panel-local state, so there is no
   persisted filter set to keep in sync with them.

2. **`?npc=` staleness: checked, no change needed.** This was flagged
   speculatively and turned out to be wrong. Verified in the browser: selecting an
   NPC sets the param, choosing 全部 NPC clears it, 清除篩選 clears it, changing
   town clears it, a cold load of `?npc=佛格斯` selects that merchant and forces
   the town back to 全部城鎮, an unknown name is ignored and falls back to 全部商店
   with all 194 rows rather than blanking, and the param survives a tab round
   trip, which is the point of a shareable link. Nothing to fix.
3. **NPC faces and the 37-item list: done.** The NPC dropdown is grouped under
   town headings in `TOWN_ORDER` and the popup is now at least as wide as the
   trigger that opened it. The original note here blamed the 20px portraits, and
   that was wrong: inspected at 2x, most faces are distinguishable and only a
   few pairs are close. The real cost was 36 rows in one flat scroll (37 NPCs
   now) that was
   *already* town-ordered while showing nothing about it. Grouping surfaced the
   ordering that was there and cut the scan. If the faces still read poorly in
   person, `size-6` is the cheap follow-up, not the fix. The list is 37 NPCs now,
   not the 36 this was first written against.
4. **Gold tiles dropped the limit line** when the kind badges were removed. It is
   back on line 3, but the tile no longer shows which NPC it belongs to, because
   the grid is only used inside a selected merchant. Correct as-is; noting it in
   case a future all-shops grid is wanted.
5. **Gold tiles went square and were caught late: done.** Commit 10 in section 0
   was reached by making the tile reachable again without a screenshot of it, so
   the fix was to pin the invariant: the check then was a browser scan asserting no
   visible text contained a half-width paren, which was the right test while the
   display helper widened them. It has since been inverted at the source —
   half-width IS the display form now — so that scan would assert the opposite and
   is no longer in the repo; what replaced the rule is `displayName` itself, one
   function every surface passes through. Compactness itself is still only verified
   by measuring — 72px tall at 178px wide.
6. **A curated NPC missing from the shop catalog: done.** 阿蘭雯 had two curated
   trades and no `shops.json` entry, so both were injected as fallback rows and
   the NPC could not be picked in the town list. The user added the entries.
   Their 精靈的痕跡 row then missed its curated entry by one character, which is
   now fixed and, more usefully, is a failing check rather than a silent gap.
7. **A gold price was spelled out in one place and glyphed everywhere else:
   done.** A pinned gold purchase read "1,500 金幣" on the dailies while the shop
   tile read 🪙1,500. The glyph lived in a ternary inside `toItem`, and
   `costText` — which feeds both the tracker row and the row layouts — spelled the
   word. `costText` now owns the glyph and the ternary is gone, so there is one
   place that formats a price. Worth noting the pattern: the special case was
   written first and the shared helper was never updated to match, which is the
   same shape as the "measured one set, reasoned about another" mistake in
   section 2. Follow-up (2026-10-18): that unifying glyph was itself the `🪙`
   emoji, which iOS renders as a moon, so gold now draws real art —
   `public/items/金幣.webp`, looked up through the same `Cost` as 喵幣 / 愛心幣.
   `costText` no longer builds the rendered price at all; it is the folded text
   form for a pin's `desc` and the shop's search fold, and spells 金幣.
   Follow-up (2026-10-18): a pinned row also states what its cap costs —
   `🪙250 · 共 🪙7,500` — from the one `ShopPrice` line in `TaskRow`. Gold's
   `cost.amount` is per single item, so the total is unit × the counter's max, and
   only a gold row with a counter has one: a token currency is priced per whole
   exchange, and an uncapped row has no ceiling to state.

---

## 4. Data facts this depends on

Measured, not assumed. This is the only current-data ledger in this file; re-run the
counts if `shops.json` or `curatedOrder.ts` change, and do not propagate a new total
into the measurements above. Measure them by having a script write a UTF-8 file rather
than printing to the console (see the terminal trap in section 0).

- `shops.json`: 716 rows, 70 NPCs, 11 towns (including `其他` for `公會商店`,
  whose 9 weekly items are account-scoped). 312 gold (`kind` omitted), 404 barter.
- 28 NPCs are barter-only, 32 are mixed, 10 are gold-only.
- Every barter row carries a stable `id` and a `priority`, and the loader
  composes its `give` / `get` / `limit` display text from cost, yield and cap.
  The hand-written strings inherited from `barter.json` were dropped 2026-11-25,
  so the mechanics are the only copy and only the 312 gold rows need a `shop::`
  pin id. The ids, tiers and order live on the options plus `curatedOrder.ts`.
- **Zero** curated rows lack a shop entry, and zero shop barter rows lack their
  inline curation, in both directions. `test:shops` asserts it directly now
  (check 6): a barter leg missing an `id` or a `priority` fails, and the
  composed display text is checked against the structured mechanics so
  the formatter cannot drift from them.
- All 312 gold rows are unique on `npc::name`; none has a null price. This is the
  invariant that lets the pin id be `shop::<npc>::<name>`, and `test:shops`
  now enforces it (check 0b) instead of merely measuring it.
- Shared purchase counters are declared with `pool` (109 partner rows: 71 barter,
  38 gold), including `伊文` 格里斯貝恩 / 魔物討伐證明 (`鄧肯`, `凱雅拉`,
  `克雷格`, and capped `貓船長` rows), `珍妮佛` 愛心幣 (`皮爾斯`, `芙蘿拉`,
  `奧古斯塔`, `提爾`), `迪莉絲` daily potions (`馬努斯`, `安格妮絲`, `基利安`,
  `康格`), `安格妮絲` `卓越恢復藥水`, `安黛莉` `聖水`, `瓦爾特` 裝飾製作零件,
  and `萊莉` 幼苗. A partner takes the owner's pin id, so one cap covers the
  pool and the task description names every seller.
- Pin counts: **all 716 rows pinnable, 607 distinct ids** — every barter row
  carries an explicit option `id` and every gold row a `shop::` id, and the 109
  pooled partners (71 barter, 38 gold) share their owner's id.

---

## 5. The grid, folded in

The shop view is a grid of tiles. It began as a throwaway prototype behind
`?gridproto=`, was reviewed and polished, then the gate was inverted so the grid
became the shop and the old row/tab UI moved behind a dev-only `?rows=1`. This
section records the finish: the prototype names, the `?rows=1` view and the
`BarterExplorer` row components are all deleted.

### What the prototype cost while it lived

The prototype shell reimplemented the panel's filters and selection state. That
was the known trap from the first fork (section 1: polish in a shell gets written
twice), and it held again here — the grid's filters lived in `protoPriority` /
`protoKind` and had to be threaded through every jump and 返回. Both are now the
shop's own `priorityFilter` / `kindFilter`, applied in `MerchantPanel` so every
view and count sees the same list.

### The fold-in, in order

1. `src/proto-grid/` → `src/components/shop/`; `ProtoGrid.tsx` → `ShopGrid.tsx`,
   `ProtoShop` → `ShopTiles`, `ProtoItem` → `ShopRow`, `ProtoProps` → `ShopProps`.
   `ShopGrid` then absorbed `ShopTiles` outright, since a `ShopGrid` that only
   forwarded eight props to `ShopTiles` was a second place the prop shape could
   drift. `ShopProps` stayed in `shared.tsx` and `ShopGrid` takes it directly.
2. **The circular import is gone.** It was `MerchantPanel` → `proto-grid` →
   `MerchantPanel`, on `NpcFace` and the row type. `ShopRow` now lives in
   `shop/types.ts` and `NpcFace` in `shop/NpcFace.tsx`, so both sides import a leaf
   module instead of each other.
3. The `?rows=1` view and its components are deleted: `MerchantRows`,
   `MerchantGrid`, `PlainRow`, `NpcTabToggle`, `TabContent`, the `NpcTab` type and
   the `npcTab` state. The row type's `barterRow` field went with them — its only
   consumer was the row UI, so `ShopRow` no longer reaches into `barter.json`.
4. `BarterExplorer.tsx` is deleted. `BarterRowDesktop` / `BarterRowMobile` /
   `BarterPinButton` / `MobilePinButton` / `capText` existed only for the row view;
   the grid pins through `shared.tsx`'s `pinButton` and states the cap inline in
   the deal card. `BarterJsonRow` was only a cast alias and is inlined.
5. `data-proto-tile` → `data-shop-tile`.

### Why `ShopRow` instead of widening per component

`MerchantItem` and `ProtoItem` were the same shape, one a structural superset of
the other, and the grid accepted `MerchantItem[]` while rendering `ProtoItem`. That
worked by structural typing and cost nothing at runtime, but it meant two names for
one thing and a type whose home was the module that consumed it. One type, in a
leaf module, is what let the cycle go.

### Verified

`pnpm check` green. In-browser at 1440px: `商店 / 以物易物` header, 39 tiles on the
`必換、推薦` default, 47 with 一次性 ticked, 194 after 清除篩選, 94 with 金幣 and 100
with 以物易物 (sum 194), 194 merchant-band buttons on the unfiltered view, band click
opens 安黛莉's shop with filters kept and a 返回 chip, 返回 restores the full list,
and a town filter sections by merchant with portrait headers. Zero console errors,
and zero `[contain-intrinsic-size]` nodes — proof the row UI is not merely hidden.

---

## 6. The tile, re-cut around the item art

165 item icons landed as static assets, and they changed what the tile should be. The
art is now the tile's SUBJECT, and the band order follows the game's own:

```
name → icon → limit → cost → merchant
```

The first three are the game's (name, art, its 購入N/M limit). The merchant band and
the 必換 / 推薦 verdict are this app's additions: the merchant closes the card, and
the verdict is a chip on the tile's top-left rather than a line of its own.

### What changed, and the measurement behind each

| change | why |
|---|---|
| art 48px → **72px**, name 15px bold → **13px muted** | in the game's tile the art carries recognition and the name captions it, so the weight is inverted from the pre-art cut |
| `聖水 ×10` → **`聖水` + a count on the art's bottom-right** | the count belongs with the art, as the game shows it; the name is not a number |
| verdict moved out of its own row to a **chip, top-left** | it judges the item rather than being one of its facts, and the row it vacated was 15px on all 194 tiles |
| grid 4 columns at a normal desktop width | more of a merchant's stock on one screen |
| merchant band **header → footer** | keeps the item's own facts contiguous, and lets the merchant close the card |

### The two drifts, and why the fixes are what they are

**The name wraps at four columns.** At 169px the longest real names (11–13 characters,
8 rows of 194) wrap to a second line, which pushed that tile's limit and cost 18px
below its row-mates — measured. The fix is a reservation on the name band
(`min-h-[2lh]`), applied only when the tile is actually four columns so 1–3 columns pay
nothing: at those widths every name already fits on one line, and reserving would be
empty height on 186 rows to fix 8.

That gate has moved twice, and both moves are the same mistake corrected. It began as a
viewport query (`xl`), which asked the window a question about the tile: a reader at the
20px browser default got a 4-column grid with the reservation switched OFF, because the
`rem` breakpoint had drifted to 1600px, and the 18px drift came straight back. It is now
a container query on the grid's own width, so it engages exactly when the columns do. The
width is deliberately kept off the grid's own 4-column threshold — see the `GRID`
docblock for why sharing a container width loses the column rule.

`2lh` rather than an em value, specifically: a first attempt at `2.6em` was 33.8px
against the 35.75px a real second line takes (`leading-snug` = 1.375 on 13px), and left
a **2px** drift. `lh` tracks the leading, so the reservation cannot fall behind it if
the size changes. This is rule 3 of the tile's own header: nothing reserves height it
does not use, with the one exception the alignment forces.

**The verdict chip sat off-grid.** It was placed at `left-3` (12px), then `left-2`,
and each read as stuck to the edge — because the tile's content starts at **21px**
(20px `pl-5` + 1px border) and the chip was on no shared line. `left-5 top-2.5` puts it
on the scale's 20px/10px, so `chipLeft` = `nameBoxLeft` = 21. The lesson is that
"move it in a bit" is not a fix when the element is on the wrong grid line entirely.

### The pinned children show the item, not the face

Inside a merchant's group the parent already names the merchant, so the child's
portrait repeated it while the item — the thing you act on — was only in the text. The
children now show item art instead, via a `portrait` slot on `TaskRow`; a lone pin and
every other trade row keep the merchant's face, where the merchant is news.

The slot's size comes from `ITEM_ART_*` in `rowStyle.ts`, NOT from `PFP_*`. Reusing the
portrait constants passed `rounded-full` and `object-cover` into the icon frame, so the
art came out a circle and cropped in the tracker while the grid showed a rounded
square — same dimensions, two shapes, from one shared string. Faces are circles; item
art is a rounded rectangle whose radius the component owns.

### Verified

`pnpm check` green, 16 lint warnings (baseline). Measured in-browser:

- **Band alignment across a row** at 390 / 768 / 1024 / 1280 / 1440px: cost band at one
  offset for every tile in every row, `nameH` 18px below the reservation's threshold and
  36px at it.
  The name band reserves its second line (`min-h-[2lh]`, gated on the grid's container
  width); the COST band deliberately
  does not, and the pair is worth telling apart. A wrapped NAME shifts the artifact below
  it, which is what the eye lands on; a wrapped COST changes only its own tile's height.
  Four trade lines genuinely wrap at 4 columns (凱琳特製全麥麵包 ×10, 格莉娜的蘋果奶茶 ×2,
  特蕾西的原木音樂盒 ×1, 檸檬橄欖油義大利麵), and `GRID`'s `items-start` keeps them from
  stretching their row-mates: measured on row `top=569` the heights are 265/248/248/248
  against cost bands 37/20/20/20, where the grid's default stretch had given 265/265/265/265.
  Reserving a second cost line was tried and rejected — it equalised every row at 268px but
  put 20px of empty band under 35 of 39 tiles to tidy 4.
- **Column counts**: 2 / 3 / 4 as the grid's own container grows: 2 below 768px,
  3 from 768px, 4 from 840px. Those are container widths, not window widths, and they
  are in px so the browser's default font size does not move them. The phone count was 1
  until the tile was re-cut: the old rejection ("a 154px tile wrapped a long name to
  three lines and truncated the merchant") was measured before that re-cut and before
  the name band reserved its second line, and forcing two columns across all 194 rows
  now tops out at two lines for both name and cost at every phone width. Measured
  320 / 360 / 390 / 414 / 430 / 640 / 768px, all with 0 truncated labels and 0 bands
  over two lines. A barter cost band is the one band that does not wrap, so its own
  long names are the exception to that count.
- **The phone tile's height is near-uniform**: 172 of 194 rows are the same 214/215px,
  with six distinct heights in total and the rest the genuinely long strings
  (`稀有鍊金術再燃燒催化劑` plus a 13-character cost, which would need a 9-10px font to
  fit). Getting there needed three things, and the first two are the ones that matter:
  two columns instead of one, the merchant band dropping its ` · town` below 640px
  (its common label needed 101px in a 90px box, so 46 rows wrapped and there were TEN
  distinct heights), and tighter phone gaps — 12px on the grid and 4px inside the tile,
  against 20px and 8px from `sm`. The town is still shown from 640px, in the section
  header when grouped by NPC, and in the material popover at any width.
  Grid height for all 194 rows at 360px: 4667px, against 9976px at one column.
- **The chip** at `(21, 11)` in light and dark, no collision with the name or the pin.
  **On a phone the chip is the only priority mark**: the left stripe is `hidden sm:block`,
  because the stripe and the chip appear on exactly the same 39 rows and the stripe was
  therefore the same fact in colour only. The chip's WORD is what carries the tier without
  colour vision, so dropping the stripe below 640px loses nothing for a colour-blind
  reader. From `sm` both render, unchanged.
- **The material trigger carries no icon**: `MaterialHoverCard` shows the give as a
  dotted-underlined button and nothing else. A small receipt glyph used to follow it, at
  14px plus a 4px gap on a 120px line at 360px (15% of the line), and removing it took the
  wrapping cost bands from 10 to 8 at 360px and 7 to 4 at 390px. The underline is the
  affordance, the tap still opens the card, and `aria-label` names the action.
- **The art**: native 128px inside a 72px frame, `object-contain`, no crop.
- **The placeholder**: a designed state the current data no longer reaches — every name
  the app looks up has a file (see `docs/item-icons.md`). The frame is
  still size-unconditional, so a name whose art has not landed yet keeps the row aligned.
- **The pinned children**: item art at 20px mobile / 40px desktop, row heights unchanged
  at 105px / 88px.
- **The hover card's contents stay left-aligned while the trigger line stays centred**:
  `text-align` measured `left` on the card and `center` on the tile's cost band. The card
  is a DOM child of that band, so without an explicit reset it inherits the centring and
  every line inside it (the deal, the 共需 total, the footer button) came out centred.
- Zero console errors.

## 7. Shared stocks (pools)

The client shares a shop **tab** between shops, and a tab is one restock: two
merchants that list the same capped product draw on one counter. `scope: account`
does not cover that (it is one value across characters), so the data gained a third
axis.

- **`pool: "<npc>::<town>"`** on a partner row names the row that owns the counter.
  The owner carries no `pool` and keeps its id; the partner takes the owner's
  `pinId` at load, so pinning either merchant yields one tracker row. The id never
  moves, which is why a pool cannot orphan a saved pin.
- **Declared on partners only.** The gate (`test:shops`) rejects a self-pool, a
  chain, a target that does not resolve to exactly one row, a missing limit, and any
  disagreement on cost, times, period or scope. A pool is two rows minimum by
  construction: one owner plus at least one partner.
- **One row, not one per merchant.** `shopDealToTask` reads `poolMembers(pinId)` and
  lists every merchant in the description when there is more than one; the section
  count, hide flag and drag order all key on the one id.
- **The tile marks it.** `poolSize > 1` renders a 共用 marker next to 伺服器, because
  spending the stock at one merchant spends it at the others. With no partner
  recorded the marker stays hidden: the app would be promising a second merchant it
  cannot show.

Three pools ship now: 克雷格 draws on 伊文's 魔物討伐證明 stock, 黛蓮 on 瓦爾特's
five 裝飾 rows, and 唐娜 on 安黛莉's 聖水. The chip is not a
link yet: opening "both merchants" needs a pool filter, not the name search, which
matches the same item across unrelated merchants (蜂蠟 sits at three).

### Verification owed for the shipped pairs

The data contract is gated and three pairs ship. The **render** is not verified in
a browser, so nothing below has been seen with real data. This is the checklist
for verifying them:

- **The 共用 marker on the limit line.** That line is a flex row with no height
  reservation (unlike the name band), so 伺服器 + 共用 at 2 columns on a 360px
  phone is the case to measure: if the pair wraps, the tile grows and the band
  alignment this section spent its budget on breaks.
- **The tracker description.** A pooled row appends " / 黛蓮" to
  `cost · town · merchants`; check it stays on one line at the mobile width, or
  that wrapping it does not shift the row's count.
- **Which group and jump a pinned partner takes.** Model A puts the row under the
  canonical merchant (瓦爾特), including 在商店中查看, even when it was pinned
  from 黛蓮's tile.
- **The chip's click.** Not built. Decide then whether it becomes a pool filter
  (`?pool=`) or stays decorative.
