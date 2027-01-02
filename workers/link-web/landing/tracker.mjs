// The live tracker on /link: real rows, tiles and character tabs captured from the running tracker into a zero-script Declarative Shadow DOM.
import { transform } from "esbuild";
import { open } from "./open.mjs";

/** A Wednesday evening: no weekend row, and black-hole elapsed dailies = 2 (resolved 2..10, remaining 8..0). */
const WHEN = new Date("2027-01-06T20:47:12+08:00");
const PLAYERS = ["茉莉", "伊文", "娜歐"];
/** 伊文's two weekly trades, pinned: the tracker draws them as one closed group. */
const PINS = ["dun-i7", "dun-i8"];
/** The rows shown, from top to bottom. A missing one stops the build. */
const ROWS = ['[data-task-id="deep-dungeon"]', '[data-task-id="black-hole"]', "[data-pin-group] > div"];
/** What was there before, and what Link fills in on the first character, one after the other. */
const START = { "black-hole-daily": true, "black-hole": 2 };
const STEPS = [{ "deep-dungeon": true }, { "black-hole": 3 }, { [PINS[0]]: true }, { [PINS[1]]: true }];
/** Resolved counts reachable on WHEN (Wed: elapsed 2, bank 0..7 + today 0..1 => 2..10). */
const BH_VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10];
/** Exact (bank, today) pairs that produce each resolved count in BH_VALUES on WHEN. */
const BH_PAIRS = [
  { bank: 0, today: false },
  { bank: 0, today: true },
  { bank: 1, today: true },
  { bank: 2, today: true },
  { bank: 3, today: true },
  { bank: 4, today: true },
  { bank: 5, today: true },
  { bank: 6, today: true },
  { bank: 7, today: true },
];
const BH_END_V = 6;

/** Which of 伊文's two trades are done: none, the first, the second, both. */
const TRADES = ["00", "10", "01", "11"];

/** Builds the scoped extra stylesheet for the interactive tracker shadow root. */
function buildExtraCss(tokens) {
  const tradeRules = TRADES.map(
    (s) =>
      `.g:has(.tr-gr[data-s="${s}"]:checked) :is(.tr-gp-${s}, .tr-cs[data-s="${s}"]){opacity:1;visibility:visible;pointer-events:auto}`,
  ).join("\n");

  const bhRules = BH_VALUES.map(
    (v) =>
      `.tr-bh:has(.tr-bh-r[data-v="${v}"]:checked) .tr-bh-v[data-v="${v}"]{opacity:1;visibility:visible;pointer-events:auto}`,
  ).join("\n");

  const charRules = PLAYERS.map(
    (_, i) => `
.tracker-root:has(.tr-char-r[data-c="${i}"]:checked) .tr-panel[data-c="${i}"],
.tracker-root:has(.tr-mob-select option[value="${i}"]:checked) .tr-panel[data-c="${i}"] {
  visibility: visible; position: relative; inset: auto; height: auto; overflow: visible; pointer-events: auto;
}
.tracker-root:has(.tr-mob-select option[value="${i}"]:checked) .tr-mname[data-c="${i}"] { display: inline; }
`,
  ).join("\n");

  return `
:host {
  display: block;
  color-scheme: dark;
  font-family: "Familjen Grotesk", -apple-system, BlinkMacSystemFont, "PingFang TC", "Microsoft JhengHei UI", "Noto Sans TC", sans-serif;
  --tr-card-bg: ${tokens.cardBg};
  --tr-card-border: ${tokens.cardBorder};
  --tr-done-bg: ${tokens.doneBg};
  --tr-done-border: ${tokens.doneBorder};
  --tr-hover-bg: ${tokens.hoverBg};
  --tr-focus: var(--gold, #e4b86a);
}
.tracker-root {
  color: var(--foreground);
  background: transparent;
  cursor: default;
  user-select: none;
  -webkit-user-select: none;
  touch-action: manipulation;
}
.tracker-root label,
.tracker-root input,
.tracker-root select { touch-action: manipulation; }
.tracker-root [data-task-row],
.tracker-root .tr-grp-head { transition: none; }
.tracker-root [data-task-id="black-hole"] p { text-wrap: pretty; }
.tracker-root .tr-img {
  display: block;
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
}
.tracker-root .tr-img-contain { background-size: contain; }
.tracker-root .tr-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

/* Pre-:has() baseline: zero-specificity :where() renders character 0's ticked picture cleanly even without :has(). */
:where(.tracker-root .tr-panels) { position: relative; }
:where(.tracker-root .tr-panel) {
  visibility: hidden;
  position: absolute;
  inset: 0 0 auto 0;
  height: 0;
  overflow: hidden;
  pointer-events: none;
}
:where(.tracker-root .tr-panel[data-c="0"]) {
  visibility: visible;
  position: relative;
  inset: auto;
  height: auto;
  overflow: visible;
  pointer-events: auto;
}
.tracker-root .tr-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  min-width: 44px;
  margin-block: -3px;
}
:where(.tracker-root .tr-tab > .tr-tab-on) { display: none; }
:where(.tracker-root .tr-tab > .tr-tab-off) { display: inline-flex; }
:where(.tracker-root .tr-tab[data-tab="0"] > .tr-tab-on) { display: inline-flex; }
:where(.tracker-root .tr-tab[data-tab="0"] > .tr-tab-off) { display: none; }
.tracker-root .tr-mob-bar { position: relative; display: flex; align-items: center; }
:where(.tracker-root .tr-mob-select) { display: none; }
:where(.tracker-root .tr-mname) { display: none; }
:where(.tracker-root .tr-mname[data-c="0"]) { display: inline; }

.tracker-root .tr-tile { position: relative; width: var(--tile, 3.5rem); height: var(--tile, 3.5rem); flex-shrink: 0; text-align: center; }
.tracker-root .tr-layer,
.tracker-root .tr-anim-layer {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
}
:where(.tracker-root .tr-layer) { opacity: 0; visibility: hidden; pointer-events: none; }
:where(.tracker-root .tr-auto-dd .tr-dd-on),
:where(.tracker-root .tr-dd:not(.tr-auto-dd) .tr-dd-off),
:where(.tracker-root .tr-auto-bh .tr-bh-v[data-v="${BH_END_V}"]),
:where(.tracker-root .tr-bh:not(.tr-auto-bh) .tr-bh-v[data-v="${BH_VALUES[0]}"]),
:where(.tracker-root .tr-auto-grp .tr-gp-11),
:where(.tracker-root .tr-grp:not(.tr-auto-grp) .tr-gp-00) { opacity: 1; visibility: visible; pointer-events: auto; }
:where(.tracker-root .tr-strip-open),
:where(.tracker-root .tr-grp-sheet) { display: none; }
:where(.tracker-root .tr-row-toggle) { pointer-events: none; }

/* One-shot auto-tick animations on character 0. */
.tracker-root [data-link-tick="true"] { position: relative; overflow: hidden; animation: link-row-tick 0.75s ease-out var(--at) 1; }
.tracker-root [data-link-tick="true"]::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(90deg, transparent 0%, rgba(16, 185, 129, 0.22) 50%, transparent 100%);
  transform: translateX(-105%);
  animation: link-row-sweep 0.7s cubic-bezier(0.22, 1, 0.36, 1) var(--at) 1 forwards;
}
.tracker-root .tr-anim-layer {
  --pop: link-tile-pop 0.36s cubic-bezier(0.22, 1, 0.36, 1) calc(var(--in) + 0.07s) 1 forwards;
  --go: link-tile-go 0.2s linear calc(var(--out) + 0.07s) 1 forwards;
}
.tracker-root .tr-anim-in { opacity: 0; visibility: hidden; transform: scale(0.86); animation: var(--pop); }
.tracker-root .tr-anim-out { animation: var(--go); }
.tracker-root .tr-anim-in.tr-anim-out { animation: var(--pop), var(--go); }
@keyframes link-tile-go {
  0% { opacity: 1; visibility: visible; }
  99% { opacity: 0; visibility: visible; }
  100% { opacity: 0; visibility: hidden; }
}
@keyframes link-tile-pop {
  0% { opacity: 0; visibility: visible; transform: scale(0.86); }
  100% { opacity: 1; visibility: visible; transform: scale(1); }
}
@keyframes link-row-sweep {
  0% { transform: translateX(-105%); opacity: 0.9; }
  100% { transform: translateX(105%); opacity: 0; }
}
@keyframes link-row-tick {
  38% { border-color: var(--tick-line, rgba(16, 185, 129, 0.65)); background-color: var(--tick, rgba(16, 185, 129, 0.13)); }
}

@media (prefers-reduced-motion: reduce) {
  .tracker-root [data-link-tick="true"] { animation: none; }
  .tracker-root [data-link-tick="true"]::after { animation: none; display: none; }
  .tracker-root .tr-anim-out { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; animation: none !important; }
  .tracker-root .tr-anim-final { opacity: 1 !important; visibility: visible !important; transform: none !important; animation: none !important; }
}

@supports selector(:has(*)) {
  .tracker-root .tr-tab,
  .tracker-root .tr-row-toggle,
  .tracker-root .tr-strip,
  .tracker-root label.tr-layer,
  .tracker-root label.tr-anim-layer { cursor: pointer; }
  .tracker-root .tr-row-toggle { pointer-events: auto; }
  .tracker-root .tr-bh-max { cursor: default; }
  .tracker-root .tr-bh-max > * { cursor: default; }

  /* Character switching (desktop tabs and mobile native select). */
  .tracker-root .tr-panel {
    visibility: hidden;
    position: absolute;
    inset: 0 0 auto 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
  }
  .tracker-root .tr-mname { display: none; }
  .tracker-root .tr-mob-select {
    display: block;
    position: absolute;
    inset: -4px 0;
    width: 100%;
    height: calc(100% + 8px);
    min-height: 44px;
    opacity: 0;
    cursor: pointer;
    z-index: 2;
    font-size: 16px;
  }
  .tracker-root .tr-mob-select option { background: #18181b; color: #f4f4f5; }
  .tracker-root .tr-tab:has(> .tr-char-r:checked) > .tr-tab-on { display: inline-flex; }
  .tracker-root .tr-tab:has(> .tr-char-r:checked) > .tr-tab-off { display: none; }
  .tracker-root .tr-tab:has(> .tr-char-r:not(:checked)) > .tr-tab-on { display: none; }
  .tracker-root .tr-tab:has(> .tr-char-r:not(:checked)) > .tr-tab-off { display: inline-flex; }
  ${charRules}

  /* Focus rings (keyboard only). */
  .tracker-root .tr-tab:has(> .tr-char-r:focus-visible) > .tr-tab-on {
    outline: 2px solid var(--tr-focus);
    outline-offset: 2px;
  }
  .tracker-root .tr-mob-bar:has(.tr-mob-select:focus-visible) .tr-mob-face {
    outline: 2px solid var(--tr-focus);
    outline-offset: 2px;
  }
  .tracker-root .tr-tile:has(input:focus-visible) {
    outline: 2px solid var(--tr-focus);
    outline-offset: 2px;
    border-radius: 0.75rem;
  }
  .tracker-root .tr-grp-head:has(.tr-exp:focus-visible) .tr-strip {
    outline: 2px solid var(--tr-focus);
    outline-offset: 1px;
  }

  /* A tap during the first round hides the rest of it. Its animations run on unseen: one that is taken away would start again when it comes back. */

  /* Row 1: deep-dungeon toggle and early-tap latch. */
  .tracker-root .tr-dd:has(.tr-dd-chk:checked) .tr-dd-on { opacity: 1; visibility: visible; pointer-events: auto; }
  .tracker-root .tr-dd:has(.tr-dd-chk:checked) .tr-dd-off { opacity: 0; visibility: hidden; pointer-events: none; }
  .tracker-root .tr-dd:has(.tr-dd-chk:not(:checked)) .tr-dd-on { opacity: 0; visibility: hidden; pointer-events: none; }
  .tracker-root .tr-dd:has(.tr-dd-chk:not(:checked)) .tr-dd-off { opacity: 1; visibility: visible; pointer-events: auto; }
  .tracker-root .tr-dd:has(.tr-dd-chk:checked) { background-color: var(--tr-done-bg); border-color: var(--tr-done-border); }
  .tracker-root .tr-dd:has(.tr-dd-chk:not(:checked)) { background-color: var(--tr-card-bg); border-color: var(--tr-card-border); }
  .tracker-root .tr-dd:has(.tr-dd-chk:not(:checked)):hover { background-color: var(--tr-hover-bg); }
  .tracker-root .tr-auto-dd:has(.tr-dd-early:checked) { --tick: var(--tr-done-bg); --tick-line: var(--tr-done-border); }
  .tracker-root .tr-auto-dd:has(.tr-dd-chk:not(:checked)) { --tick: var(--tr-card-bg); --tick-line: var(--tr-card-border); }
  .tracker-root .tr-auto-dd:has(.tr-dd-early:checked)::after,
  .tracker-root .tr-auto-dd:has(.tr-dd-chk:not(:checked))::after { visibility: hidden; }
  .tracker-root .tr-auto-dd:has(.tr-dd-early:checked) .tr-anim-out { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }
  .tracker-root .tr-auto-dd:has(.tr-dd-early:checked) .tr-anim-final { opacity: 1 !important; visibility: visible !important; transform: none !important; }

  /* Row 2: black-hole 9-state counter and early-tap latch. */
  .tracker-root .tr-bh .tr-bh-v { opacity: 0; visibility: hidden; pointer-events: none; }
  ${bhRules}
  .tracker-root .tr-auto-bh:has(.tr-bh-early:checked),
  .tracker-root .tr-auto-bh:not(:has(.tr-bh-r[data-v="${BH_END_V}"]:checked)) { --tick: var(--tr-card-bg); --tick-line: var(--tr-card-border); }
  .tracker-root .tr-auto-bh:has(.tr-bh-early:checked)::after,
  .tracker-root .tr-auto-bh:not(:has(.tr-bh-r[data-v="${BH_END_V}"]:checked))::after { visibility: hidden; }
  .tracker-root .tr-auto-bh:has(.tr-bh-early:checked) .tr-anim-out { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }
  .tracker-root .tr-auto-bh:has(.tr-bh-early:checked) .tr-anim-final { opacity: 1 !important; visibility: visible !important; transform: none !important; }

  /* Row 3: 伊文 expand/collapse. */
  .g:has(.tr-exp:checked) .tr-grp-head,
  .g:has(.tr-exp:checked) .tr-row-toggle { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
  .g:has(.tr-exp:checked) .tr-strip-closed { display: none; }
  .g:has(.tr-exp:checked) .tr-strip-open { display: flex; }
  .g:has(.tr-exp:checked) .tr-grp-sheet { display: block; }

  /* Row 3: the group box and the two trades, drawn for the one state of the four that is checked. */
  .g { --hb: var(--tr-card-bg); --hbd: var(--tr-card-border); --hh: var(--tr-hover-bg); }
  .g:has(.tr-gr[data-s="11"]:checked) { --hb: var(--tr-done-bg); --hbd: var(--tr-done-border); --hh: var(--tr-done-bg); }
  .g .tr-grp-head { background-color: var(--hb); border-color: var(--hbd); }
  .g .tr-grp-head:hover { background-color: var(--hh); }
  .g :is(.tr-gp, .tr-cs) { opacity: 0; visibility: hidden; pointer-events: none; }
  ${tradeRules}
  .g .tr-child-row { background-color: var(--tr-card-bg); border-color: var(--tr-card-border); }
  .g .tr-child-row:hover { background-color: var(--tr-hover-bg); }
  .g:has(.tr-gr:is([data-s="10"], [data-s="11"]):checked) .tr-child-1,
  .g:has(.tr-gr:is([data-s="01"], [data-s="11"]):checked) .tr-child-2 { background-color: var(--tr-done-bg); border-color: var(--tr-done-border); }

  /* Row 3: an early tap, another state or the open group ends the first round. */
  .tr-auto-grp:has(:is(.tr-g-early, .tr-exp):checked) .tr-grp-head,
  .tr-auto-grp:not(:has(.tr-gr[data-s="11"]:checked)) .tr-grp-head { --tick: var(--hb); --tick-line: var(--hbd); }
  .tr-auto-grp:has(:is(.tr-g-early, .tr-exp):checked) .tr-grp-head::after,
  .tr-auto-grp:not(:has(.tr-gr[data-s="11"]:checked)) .tr-grp-head::after { visibility: hidden; }
  .tr-auto-grp:has(:is(.tr-g-early, .tr-exp):checked) .tr-anim-out { opacity: 0 !important; visibility: hidden !important; pointer-events: none !important; }
  .tr-auto-grp:has(:is(.tr-g-early, .tr-exp):checked) .tr-anim-final { opacity: 1 !important; visibility: visible !important; transform: none !important; }
}
`;
}

/** Scopes a document stylesheet for a dark Declarative Shadow DOM. */
async function scopeCss(rawCss, extraCss = "") {
  const rewritten = rawCss
    .replace(/:root\b/g, ":host")
    .replace(/\bhtml\.dark\b/g, ":host, .dark")
    .replace(/\bhtml\b(?![.-])/g, ":host")
    .replace(/\bbody\b(?![.-])/g, ".shadow-body");
  const { code } = await transform(rewritten + "\n" + extraCss, { loader: "css", minify: true });
  return code;
}

export async function captureTracker(browser, address, width) {
  const isWide = width >= 720;
  const pfx = isWide ? "tw" : "tn";
  const context = await open(browser, width, 1400);
  const page = await context.newPage();
  await page.clock.setFixedTime(WHEN);
  await page.route("**", (route) => {
    const url = new URL(route.request().url());
    return url.origin === new URL(address).origin && !url.pathname.startsWith("/api/")
      ? route.continue()
      : route.abort();
  });
  await page.goto(address);
  await page.waitForSelector("main");

  const settle = () =>
    page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 40)))),
    );

  const fill = async (values) => {
    await page.evaluate(async (vals) => {
      const { useAppStore } = await import("/src/store/useAppStore.ts");
      for (const [id, value] of Object.entries(vals)) {
        if (typeof value === "number") useAppStore.getState().setCounter(id, value);
        else useAppStore.getState().toggleCheck(id);
      }
    }, values);
    await settle();
  };

  await page.evaluate(
    async ({ players, pins }) => {
      const { useAppStore } = await import("/src/store/useAppStore.ts");
      const store = () => useAppStore.getState();
      const first = store().characters[0].id;
      store().renameCharacter(first, players[0]);
      for (const name of players.slice(1)) store().addCharacter(name);
      store().setActiveChar(first);
      useAppStore.setState({ barterPins: pins });
    },
    { players: PLAYERS, pins: PINS },
  );
  await settle();

  // Capture all 9 black-hole tile looks directly from the running tracker.
  const bhLooks = {};
  for (let i = 0; i < BH_VALUES.length; i++) {
    const v = BH_VALUES[i];
    await page.evaluate(async (pair) => {
      const { useAppStore } = await import("/src/store/useAppStore.ts");
      useAppStore.getState().writeBlackHole(pair, false);
    }, BH_PAIRS[i]);
    await settle();
    bhLooks[v] = await page.evaluate(() => {
      const row = document.querySelector('[data-task-id="black-hole"]');
      const btn = row?.querySelector('button[aria-label*="點一下加一"]');
      if (!row || !btn) throw new Error("landing build failed: black-hole row or counter box is missing");
      return { html: btn.outerHTML, text: btn.textContent?.trim() ?? "" };
    });
  }
  const uniqueBh = new Set(Object.values(bhLooks).map((x) => x.html));
  if (uniqueBh.size !== BH_VALUES.length) {
    throw new Error(`landing build failed: expected ${BH_VALUES.length} distinct black-hole looks, got ${uniqueBh.size}`);
  }

  // Restore START and step through STEPS, capturing every tile state and row card theme tokens.
  await page.evaluate(async ({ start }) => {
    const { useAppStore } = await import("/src/store/useAppStore.ts");
    useAppStore.getState().writeBlackHole({ bank: start["black-hole"], today: Boolean(start["black-hole-daily"]) }, false);
  }, { start: START });
  await settle();

  const readTile = (selector, name) =>
    page.evaluate(
      ({ sel, label }) => {
        const row = document.querySelector(sel);
        const btn =
          row?.querySelector('button[role="checkbox"]') ??
          row?.querySelector('button[aria-label*="點一下加一"]');
        if (!row || !btn) throw new Error(`landing build failed: tracker row ${label} or its box is missing`);
        return btn.outerHTML;
      },
      { sel: selector, label: name },
    );

  const tokens = await page.evaluate(() => {
    const dd = document.querySelector('[data-task-id="deep-dungeon"]');
    if (!dd) throw new Error("landing build failed: deep-dungeon row is missing");
    const s = getComputedStyle(dd);
    // Measure hover accent from the document's live CSS variable so undone hover matches the tracker.
    const probe = document.createElement("div");
    probe.className = "bg-accent";
    probe.style.display = "none";
    document.body.appendChild(probe);
    const hoverBg = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { cardBg: s.backgroundColor, cardBorder: s.borderColor, hoverBg };
  });

  const ddOff = await readTile(ROWS[0], ROWS[0]);
  const grpEmpty = await readTile(ROWS[2], ROWS[2]);

  await fill(STEPS[0]);
  const ddOn = await readTile(ROWS[0], ROWS[0]);
  if (ddOff === ddOn) throw new Error("landing build failed: deep-dungeon box did not change when ticked");

  const doneTokens = await page.evaluate(() => {
    const dd = document.querySelector('[data-task-id="deep-dungeon"]');
    if (!dd) throw new Error("landing build failed: deep-dungeon row is missing after tick");
    const s = getComputedStyle(dd);
    return { doneBg: s.backgroundColor, doneBorder: s.borderColor };
  });
  Object.assign(tokens, doneTokens);
  if (tokens.cardBg === tokens.doneBg) {
    throw new Error("landing build failed: ticked row background did not differ from unticked row");
  }

  await fill(STEPS[1]);
  await fill(STEPS[2]);
  const grpPartial = await readTile(ROWS[2], ROWS[2]);
  await fill(STEPS[3]);
  const grpFull = await readTile(ROWS[2], ROWS[2]);
  if (grpEmpty === grpPartial || grpPartial === grpFull || grpEmpty === grpFull) {
    throw new Error("landing build failed: 伊文 group box states (empty, partial, full) are not distinct");
  }

  // Capture the closed strip before opening the group, then expand to capture open strip + real child rows.
  const closedStrip = await page.evaluate(() => {
    const grp = document.querySelector("[data-pin-group]");
    const btn = grp?.querySelector('button[aria-expanded="false"]');
    if (!btn) throw new Error("landing build failed: 伊文 expand strip (closed) is missing");
    return { className: btn.className, innerHTML: btn.innerHTML };
  });

  await page.locator('[data-pin-group] button[aria-expanded="false"]').click();
  await settle();

  const openStrip = await page.evaluate(() => {
    const grp = document.querySelector("[data-pin-group]");
    const btn = grp?.querySelector('button[aria-expanded="true"]');
    if (!btn) throw new Error("landing build failed: 伊文 expand strip (open) is missing after click");
    return { className: btn.className, innerHTML: btn.innerHTML };
  });

  // Capture child checked looks (both are checked after STEPS[2..3]), then untick both to capture unchecked looks.
  const child1On = await readTile(`[data-task-id="${PINS[0]}"]`, PINS[0]);
  const child2On = await readTile(`[data-task-id="${PINS[1]}"]`, PINS[1]);
  await fill({ [PINS[0]]: true, [PINS[1]]: true });
  const child1Off = await readTile(`[data-task-id="${PINS[0]}"]`, PINS[0]);
  const child2Off = await readTile(`[data-task-id="${PINS[1]}"]`, PINS[1]);
  if (child1On === child1Off || child2On === child2Off) {
    throw new Error("landing build failed: 伊文 child row boxes did not change when toggled");
  }
  // Restore both children to ticked so the DOM reflects the post-round state while extracting.
  await fill({ [PINS[0]]: true, [PINS[1]]: true });
  await page.evaluate(() => document.fonts.ready);

  const extracted = await page.evaluate(
    async ({ players, pins, trades, isWide, pfx, bhValues, bhLooks, ddOff, ddOn, grpEmpty, grpPartial, grpFull, closedStrip, openStrip, child1Off, child1On, child2Off, child2On }) => {
      // Deterministic variable name from URL pathname so wide and narrow captures share one :root image map.
      const imgMap = new Map();
      const hashKey = (pathname) => {
        let h = 2166136261;
        for (let i = 0; i < pathname.length; i++) {
          h ^= pathname.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return `--tr-img-${(h >>> 0).toString(36)}`;
      };
      const toDataUri = async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`landing build failed: could not load image ${url}`);
        const blob = await res.blob();
        return new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
      };
      const dedupeImages = async (rootEl) => {
        for (const img of Array.from(rootEl.querySelectorAll("img"))) {
          const src = img.getAttribute("src") || img.src;
          if (!src) continue;
          const pathname = new URL(src, location.href).pathname;
          const varName = hashKey(pathname);
          if (!imgMap.has(varName)) {
            imgMap.set(varName, await toDataUri(new URL(src, location.href).href));
          }
          const span = document.createElement("span");
          const isContain = img.classList.contains("object-contain");
          const kept = Array.from(img.classList).filter((c) => c !== "object-cover" && c !== "object-contain");
          span.className = [...kept, "tr-img", ...(isContain ? ["tr-img-contain"] : [])].join(" ");
          span.setAttribute("aria-hidden", "true");
          span.style.backgroundImage = `var(${varName})`;
          img.replaceWith(span);
        }
      };

      // Convert a captured <button> tile into a passive <div> preserving every visual class and child.
      const toTileVisual = (btnHtml) => {
        const tmp = document.createElement("div");
        tmp.innerHTML = btnHtml;
        const btn = tmp.firstElementChild;
        if (!btn) throw new Error("landing build failed: empty tile markup");
        const box = document.createElement("div");
        box.className = btn.className;
        box.innerHTML = btn.innerHTML;
        return box.outerHTML;
      };

      const unwrapToSpan = (el, dropClasses = []) => {
        const span = document.createElement("span");
        const kept = Array.from(el.classList).filter((c) => !dropClasses.includes(c));
        if (kept.length) span.className = kept.join(" ");
        while (el.firstChild) span.appendChild(el.firstChild);
        el.replaceWith(span);
      };

      const unwrapOnlyChild = (el) => {
        const frag = document.createDocumentFragment();
        while (el.firstChild) frag.appendChild(el.firstChild);
        el.replaceWith(frag);
      };

      // Strip dead controls from a captured TaskRow (deep-dungeon, black-hole, or child pin row) and close gaps.
      const stripTaskRow = (row) => {
        row.removeAttribute("style");
        // Remove mobile left rail (holds only eye + grip) or desktop grip + eye wrapper.
        if (!isWide) {
          const rail = row.querySelector(":scope > div > div.w-7.shrink-0");
          if (!rail) throw new Error(`landing build failed: mobile left rail missing in ${row.dataset.taskId}`);
          rail.remove();
        } else {
          const grip = row.querySelector('button[aria-label="drag"]');
          if (!grip) throw new Error(`landing build failed: desktop drag grip missing in ${row.dataset.taskId}`);
          grip.remove();
          const hideBtn = row.querySelector('button[aria-label^="hide"], button[aria-label^="show"]');
          if (!hideBtn) throw new Error(`landing build failed: desktop hide eye missing in ${row.dataset.taskId}`);
          (hideBtn.parentElement?.classList.contains("h-7") ? hideBtn.parentElement : hideBtn).remove();
        }
        // Unwrap shop deep-link buttons on faces/items and MaterialHoverCard buttons.
        for (const btn of Array.from(row.querySelectorAll('button[aria-label^="在商店查看"]'))) {
          unwrapOnlyChild(btn);
        }
        for (const btn of Array.from(row.querySelectorAll('button[aria-label^="查看"]'))) {
          unwrapToSpan(btn, ["underline", "decoration-dotted", "underline-offset-4", "cursor-pointer"]);
        }
      };

      const tileSlotOf = (row, name) => {
        const btn =
          row.querySelector('button[role="checkbox"]') ??
          row.querySelector('button[aria-label*="點一下加一"]');
        if (!btn) throw new Error(`landing build failed: tile control missing in ${name}`);
        // CounterTile wraps <button> in a <span>; checkbox puts <button> directly in TICKER_BOX.
        const parent = btn.parentElement;
        return parent.tagName === "SPAN" ? parent.parentElement : parent;
      };

      // Extract stylesheets (@property rules go to the host document because shadow trees ignore them).
      let rawCss = "";
      let rawProps = "";
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          for (const rule of Array.from(sheet.cssRules)) {
            const t = rule.cssText;
            if (t.includes("#boot-splash") || t.includes("drawer-in") || t.includes("drawer-out")) continue;
            if (t.startsWith("@property")) rawProps += t + "\n";
            else rawCss += t + "\n";
          }
        } catch {
          // ignore cross-origin stylesheets
        }
      }

      // 1. Capture character tabs (desktop) or trigger button (mobile) with dead controls removed.
      let tabsHtml = "";
      if (isWide) {
        // Start from players[1] so we match CharacterTabsDesktop, not the floating active-character pill.
        const secondTab = Array.from(document.querySelectorAll("button")).find(
          (b) => b.textContent?.trim() === players[1],
        );
        if (!secondTab) throw new Error(`landing build failed: character tab "${players[1]}" is missing`);
        let strip = secondTab.parentElement;
        while (strip && !(strip.textContent?.includes(players[0]) && strip.textContent?.includes(players[2]))) {
          strip = strip.parentElement;
        }
        const fullBar = strip?.parentElement;
        if (!strip || !fullBar || !fullBar.textContent?.includes("新增角色")) {
          throw new Error("landing build failed: CharacterTabs desktop bar is missing");
        }
        const tabButtons = Array.from(strip.querySelectorAll("button"));
        const activeBtn = tabButtons.find((b) => b.textContent?.trim() === players[0]);
        const inactiveBtn = tabButtons.find((b) => b.textContent?.trim() === players[1]);
        const thirdBtn = tabButtons.find((b) => b.textContent?.trim() === players[2]);
        if (!activeBtn || !inactiveBtn || !thirdBtn) {
          throw new Error("landing build failed: one or more desktop character tabs are missing");
        }
        const activePillSrc = activeBtn.parentElement;
        const inactivePillSrc = inactiveBtn.parentElement;
        const cleanPill = (pillEl, name) => {
          const clone = pillEl.cloneNode(true);
          clone.removeAttribute("style");
          for (const dead of clone.querySelectorAll('[aria-roledescription="sortable"], button[aria-label="rename"], button[aria-label="delete"]')) {
            dead.remove();
          }
          // Close the pl-4 gap reserved for the floating drag grip so the pill is symmetrical.
          clone.classList.remove("pl-4", "pr-2");
          clone.classList.add("px-1.5");
          const nameBtn = clone.querySelector("button");
          if (!nameBtn) throw new Error("landing build failed: character tab name button is missing");
          nameBtn.textContent = name;
          unwrapToSpan(nameBtn, ["cursor-pointer"]);
          return clone;
        };
        const bar = document.createElement("div");
        bar.className = "flex items-center gap-2";
        const wrap = document.createElement("div");
        wrap.className = strip.className;
        for (let ci = 0; ci < players.length; ci++) {
          const label = document.createElement("label");
          label.className = "tr-tab";
          label.setAttribute("data-tab", String(ci));
          const radio = document.createElement("input");
          radio.type = "radio";
          radio.name = `${pfx}-char`;
          radio.id = `${pfx}-c${ci}`;
          radio.className = "tr-sr tr-char-r";
          radio.setAttribute("data-c", String(ci));
          radio.setAttribute("aria-label", `切換角色：${players[ci]}`);
          if (ci === 0) radio.setAttribute("checked", "");
          const onPill = cleanPill(activePillSrc, players[ci]);
          onPill.classList.add("tr-tab-on");
          const offPill = cleanPill(inactivePillSrc, players[ci]);
          offPill.classList.add("tr-tab-off");
          label.append(radio, onPill, offPill);
          wrap.append(label);
        }
        bar.append(wrap);
        tabsHtml = bar.outerHTML;
      } else {
        const trigger = Array.from(document.querySelectorAll('main button[aria-haspopup="menu"]')).find(
          (b) => b.textContent?.trim() === players[0],
        );
        const bar = trigger?.parentElement;
        if (!trigger || !bar || !bar.textContent?.includes(`${players.length}/6`)) {
          throw new Error(`landing build failed: mobile CharacterTabs bar for "${players[0]}" is missing`);
        }
        const face = document.createElement("div");
        face.className = trigger.className + " tr-mob-face";
        face.setAttribute("aria-hidden", "true");
        const nameSpan = trigger.querySelector("span");
        const chevron = trigger.querySelector("svg");
        if (!nameSpan || !chevron) throw new Error("landing build failed: mobile CharacterTabs trigger text or chevron is missing");
        const nameSlot = document.createElement("span");
        nameSlot.className = nameSpan.className;
        for (let ci = 0; ci < players.length; ci++) {
          const s = document.createElement("span");
          s.className = "tr-mname";
          s.setAttribute("data-c", String(ci));
          s.textContent = players[ci];
          nameSlot.append(s);
        }
        face.append(nameSlot, chevron.cloneNode(true));

        const select = document.createElement("select");
        select.className = "tr-mob-select";
        select.setAttribute("aria-label", "切換角色");
        for (let ci = 0; ci < players.length; ci++) {
          const opt = document.createElement("option");
          opt.value = String(ci);
          opt.textContent = players[ci];
          if (ci === 0) opt.setAttribute("selected", "");
          select.append(opt);
        }
        const mobBar = document.createElement("div");
        mobBar.className = "tr-mob-bar";
        mobBar.append(face, select);
        tabsHtml = mobBar.outerHTML;
      }

      // 2. Capture and clean template DOM for all 3 rows + expanded children.
      const ddSrc = document.querySelector('[data-task-id="deep-dungeon"]');
      const bhSrc = document.querySelector('[data-task-id="black-hole"]');
      const grpSrc = document.querySelector("[data-pin-group]");
      if (!ddSrc || !bhSrc || !grpSrc) throw new Error("landing build failed: one or more tracker rows are missing");
      const grpHeadSrc = grpSrc.querySelector(":scope > div");
      const grpSheetSrc = grpHeadSrc?.nextElementSibling;
      const child1Src = grpSheetSrc?.querySelector(`[data-task-id="${pins[0]}"]`);
      const child2Src = grpSheetSrc?.querySelector(`[data-task-id="${pins[1]}"]`);
      if (!grpHeadSrc || !grpSheetSrc || !child1Src || !child2Src) {
        throw new Error("landing build failed: 伊文 group header, children sheet, or child rows are missing");
      }

      const ddTpl = ddSrc.cloneNode(true);
      stripTaskRow(ddTpl);
      const bhTpl = bhSrc.cloneNode(true);
      stripTaskRow(bhTpl);

      const grpHeadTpl = grpHeadSrc.cloneNode(true);
      grpHeadTpl.removeAttribute("style");
      grpHeadTpl.classList.remove("rounded-b-none");
      // Remove full-row overlay button (replaced with <label>), strip button (replaced with <label>s), grip, eye, and shop link.
      for (const el of Array.from(grpHeadTpl.querySelectorAll('button[aria-hidden="true"], button[aria-expanded]'))) {
        el.remove();
      }
      if (!isWide) {
        const rail = grpHeadTpl.querySelector(":scope > div > div.w-7.shrink-0");
        if (!rail) throw new Error("landing build failed: mobile left rail missing in 伊文 group");
        rail.remove();
      } else {
        for (const el of Array.from(grpHeadTpl.querySelectorAll('button[aria-label^="拖曳"], button[aria-label^="隱藏"], button[aria-label^="顯示"]'))) {
          el.remove();
        }
      }
      for (const btn of Array.from(grpHeadTpl.querySelectorAll('button[aria-label^="在商店查看"]'))) {
        unwrapOnlyChild(btn);
      }
      await dedupeImages(grpHeadTpl);

      const child1Tpl = child1Src.cloneNode(true);
      stripTaskRow(child1Tpl);
      await dedupeImages(child1Tpl);

      const child2Tpl = child2Src.cloneNode(true);
      stripTaskRow(child2Tpl);
      await dedupeImages(child2Tpl);

      const sheetClass = grpSheetSrc.className;

      // What a screen reader says comes from the tracker's own labels, and must fit the row it is on.
      const labelOf = (btnHtml, row) => {
        const tmp = document.createElement("div");
        tmp.innerHTML = btnHtml;
        // A trade is called "伊文 <what you get> ← <what you give>".
        const label = tmp.firstElementChild?.getAttribute("aria-label")?.replace(/^\S+ (.+) ← .+$/, "$1");
        if (!label || (row && !row.textContent?.includes(label))) {
          throw new Error(`landing build failed: a tracker box is called "${label}", its row "${row?.textContent?.trim().slice(0, 30)}"`);
        }
        return label;
      };
      const ddName = labelOf(ddOff, ddSrc);
      const tradeNames = [labelOf(child1Off, child1Src), labelOf(child2Off, child2Src)];
      const bhNames = Object.fromEntries(
        bhValues.map((v) => {
          const [name, rest] = labelOf(bhLooks[v].html).split("，點一下");
          if (!rest || !name.includes(`${v} / 14`)) throw new Error(`landing build failed: black-hole at ${v} is called "${name}"`);
          return [v, name];
        }),
      );
      const bhName = "每週黑色坑洞";
      const grpName = "伊文";
      if (!bhSrc.textContent?.includes(bhName) || !grpHeadSrc.textContent?.includes(grpName)) {
        throw new Error(`landing build failed: the row of ${bhName} or ${grpName} has another name`);
      }
      const tradeStates = {
        "00": "都未完成",
        "10": `已完成 ${tradeNames[0]}`,
        "01": `已完成 ${tradeNames[1]}`,
        "11": "全部完成",
      };

      // Convert all captured tile buttons into passive visual markup.
      const vDdOff = toTileVisual(ddOff);
      const vDdOn = toTileVisual(ddOn);
      const vBh = Object.fromEntries(bhValues.map((v) => [v, toTileVisual(bhLooks[v].html)]));
      const vGrpEmpty = toTileVisual(grpEmpty);
      const vGrpPartial = toTileVisual(grpPartial);
      const vGrpFull = toTileVisual(grpFull);
      const vC1Off = toTileVisual(child1Off);
      const vC1On = toTileVisual(child1On);
      const vC2Off = toTileVisual(child2Off);
      const vC2On = toTileVisual(child2On);

      // Build one complete interactive 3-row panel for character index `ci`.
      const buildPanel = (ci) => {
        const isAuto = ci === 0;
        const id = (s) => `${pfx}-c${ci}-${s}`;
        const panel = document.createElement("div");
        panel.className = "tr-panel space-y-2";
        panel.setAttribute("data-c", String(ci));

        // --- Row 1: deep-dungeon ---
        const ddRow = ddTpl.cloneNode(true);
        ddRow.classList.add("tr-row", "tr-dd");
        if (isAuto) {
          ddRow.classList.add("tr-auto-dd");
          ddRow.setAttribute("data-link-tick", "true");
          ddRow.style.setProperty("--at", "0.85s");
        }
        const ddSlot = tileSlotOf(ddRow, "deep-dungeon");
        ddSlot.innerHTML = "";
        const ddTile = document.createElement("div");
        ddTile.className = "tr-tile tr-dd-tile";
        ddTile.innerHTML =
          `<input type="checkbox" id="${id("dd")}" class="tr-sr tr-dd-chk"${isAuto ? " checked" : ""} aria-label="${ddName}">` +
          (isAuto ? `<input type="checkbox" id="${id("dd-e")}" class="tr-sr tr-dd-early" tabindex="-1" aria-hidden="true">` : "") +
          `<label for="${id("dd")}" class="tr-layer tr-dd-off">${vDdOff}</label>` +
          (isAuto
            ? `<div class="tr-layer tr-dd-on">` +
              `<label for="${id("dd-e")}" class="tr-anim-layer tr-anim-out" style="--out:0.85s">${vDdOff}</label>` +
              `<label for="${id("dd")}" class="tr-anim-layer tr-anim-in tr-anim-final" style="--in:0.85s">${vDdOn}</label>` +
              `</div>`
            : `<label for="${id("dd")}" class="tr-layer tr-dd-on">${vDdOn}</label>`);
        ddSlot.append(ddTile);
        panel.append(ddRow);

        // --- Row 2: black-hole ---
        const bhRow = bhTpl.cloneNode(true);
        bhRow.classList.add("tr-row", "tr-bh");
        if (isAuto) {
          bhRow.classList.add("tr-auto-bh");
          bhRow.setAttribute("data-link-tick", "true");
          bhRow.style.setProperty("--at", "1.65s");
        }
        const bhSlot = tileSlotOf(bhRow, "black-hole");
        bhSlot.innerHTML = "";
        const bhTile = document.createElement("div");
        bhTile.className = "tr-tile tr-bh-tile";
        bhTile.setAttribute("role", "radiogroup");
        bhTile.setAttribute("aria-label", bhName);
        const initBh = isAuto ? 6 : 2;
        let bhInner = "";
        for (const v of bhValues) {
          bhInner += `<input type="radio" name="${id("bh")}" id="${id(`bh-${v}`)}" value="${v}" class="tr-sr tr-bh-r" data-v="${v}"${v === initBh ? " checked" : ""} aria-label="${bhNames[v]}">`;
        }
        if (isAuto) {
          bhInner += `<input type="checkbox" id="${id("bh-e")}" class="tr-sr tr-bh-early" tabindex="-1" aria-hidden="true">`;
        }
        for (const v of bhValues) {
          if (isAuto && v === 6) {
            bhInner +=
              `<div class="tr-layer tr-bh-v" data-v="6">` +
              `<label for="${id("bh-e")}" class="tr-anim-layer tr-anim-out" style="--out:1.65s">${vBh[5]}</label>` +
              `<label for="${id("bh-7")}" class="tr-anim-layer tr-anim-in tr-anim-final" style="--in:1.65s">${vBh[6]}</label>` +
              `</div>`;
          } else if (v === 10) {
            bhInner += `<div class="tr-layer tr-bh-v tr-bh-max" data-v="10">${vBh[10]}</div>`;
          } else {
            bhInner += `<label for="${id(`bh-${v + 1}`)}" class="tr-layer tr-bh-v" data-v="${v}">${vBh[v]}</label>`;
          }
        }
        bhTile.innerHTML = bhInner;
        bhSlot.append(bhTile);
        panel.append(bhRow);

        // --- Row 3: 伊文 group + 2 children ---
        const grp = document.createElement("div");
        grp.className = isAuto ? "g tr-grp tr-auto-grp" : "g tr-grp";
        grp.setAttribute("data-pin-group", grpSrc.getAttribute("data-pin-group") || "伊文");

        const grpHead = grpHeadTpl.cloneNode(true);
        grpHead.classList.add("tr-grp-head");
        if (isAuto) {
          grpHead.setAttribute("data-link-tick", "true");
          grpHead.style.setProperty("--at", "2.45s");
        }
        const rowToggle = document.createElement("label");
        rowToggle.setAttribute("for", id("exp"));
        rowToggle.setAttribute("aria-hidden", "true");
        rowToggle.className = "tr-row-toggle absolute inset-0 z-10 rounded-lg";
        grpHead.prepend(rowToggle);

        const grpSlot = tileSlotOf(grpHead, "伊文 group");
        grpSlot.innerHTML = "";
        const grpTile = document.createElement("div");
        grpTile.className = "tr-tile tr-grp-tile";
        grpTile.setAttribute("role", "radiogroup");
        grpTile.setAttribute("aria-label", `${grpName} 的所有交易`);
        grpTile.innerHTML =
          trades
            .map(
              (s) =>
                `<input type="radio" name="${id("grp")}" id="${id(`g-${s}`)}" class="tr-sr tr-gr" data-s="${s}"${s === (isAuto ? "11" : "00") ? " checked" : ""} aria-label="${tradeStates[s]}">`,
            )
            .join("") +
          (isAuto ? `<input type="checkbox" id="${id("ge")}" class="tr-sr tr-g-early" tabindex="-1" aria-hidden="true">` : "") +
          `<label for="${id("g-11")}" class="tr-layer tr-gp tr-gp-00">${vGrpEmpty}</label>` +
          `<label for="${id("g-11")}" class="tr-layer tr-gp tr-gp-10">${vGrpPartial}</label>` +
          `<label for="${id("g-11")}" class="tr-layer tr-gp tr-gp-01">${vGrpPartial}</label>` +
          (isAuto
            ? `<div class="tr-layer tr-gp tr-gp-11">` +
              `<label for="${id("ge")}" class="tr-anim-layer tr-anim-out" style="--out:2.45s">${vGrpEmpty}</label>` +
              `<label for="${id("ge")}" class="tr-anim-layer tr-anim-in tr-anim-out" style="--in:2.45s;--out:3.25s">${vGrpPartial}</label>` +
              `<label for="${id("g-00")}" class="tr-anim-layer tr-anim-in tr-anim-final" style="--in:3.25s">${vGrpFull}</label>` +
              `</div>`
            : `<label for="${id("g-00")}" class="tr-layer tr-gp tr-gp-11">${vGrpFull}</label>`);
        grpSlot.append(grpTile);

        const expInput = document.createElement("input");
        expInput.type = "checkbox";
        expInput.id = id("exp");
        expInput.className = "tr-sr tr-exp";
        expInput.setAttribute("aria-label", "展開或收合 伊文 的 2 筆交易");

        const stripClosedEl = document.createElement("label");
        stripClosedEl.setAttribute("for", id("exp"));
        stripClosedEl.className = `${closedStrip.className} tr-strip tr-strip-closed`;
        stripClosedEl.innerHTML = closedStrip.innerHTML;

        const stripOpenEl = document.createElement("label");
        stripOpenEl.setAttribute("for", id("exp"));
        stripOpenEl.className = `${openStrip.className} tr-strip tr-strip-open`;
        stripOpenEl.innerHTML = openStrip.innerHTML;

        grpHead.append(expInput, stripClosedEl, stripOpenEl);
        grp.append(grpHead);

        // Children sheet
        const sheet = document.createElement("div");
        sheet.className = `${sheetClass} tr-grp-sheet`;

        // A trade's box has one label for each state, which leads to the state with this trade changed.
        const wireChild = (tpl, idx, vOff, vOn) => {
          const row = tpl.cloneNode(true);
          row.classList.add("tr-child-row", `tr-child-${idx}`);
          const slot = tileSlotOf(row, tradeNames[idx - 1]);
          slot.innerHTML = "";
          const tile = document.createElement("div");
          tile.className = `tr-tile tr-c${idx}-tile`;
          tile.innerHTML = trades
            .map((s) => {
              const on = s[idx - 1] === "1";
              const to = idx === 1 ? (on ? "0" : "1") + s[1] : s[0] + (on ? "0" : "1");
              return `<label for="${id(`g-${to}`)}" class="tr-layer tr-cs tr-c${idx}-${on ? "on" : "off"}" data-s="${s}">${on ? vOn : vOff}</label>`;
            })
            .join("");
          slot.append(tile);
          return row;
        };

        sheet.append(
          wireChild(child1Tpl, 1, vC1Off, vC1On),
          wireChild(child2Tpl, 2, vC2Off, vC2On),
        );
        grp.append(sheet);
        panel.append(grp);
        return panel;
      };

      const panels = document.createElement("div");
      panels.className = "tr-panels";
      for (let ci = 0; ci < players.length; ci++) panels.append(buildPanel(ci));

      const root = document.createElement("div");
      root.className = "dark tracker-root";
      const inner = document.createElement("div");
      inner.className = "p-3 sm:p-4 space-y-3";
      inner.innerHTML = tabsHtml;
      inner.append(panels);
      root.append(inner);

      // Verify zero dead buttons or un-deduplicated images slipped through.
      const deadEl = root.querySelector("button, [role='button'], [aria-roledescription='sortable']");
      if (deadEl) {
        const where = deadEl.closest("[data-task-id]")?.getAttribute("data-task-id") ?? deadEl.parentElement?.className ?? "root";
        throw new Error(`landing build failed: dead control in ${where}: aria-label="${deadEl.getAttribute("aria-label")}" text="${deadEl.textContent?.trim()}"`);
      }
      if (root.querySelector("img")) {
        throw new Error("landing build failed: un-deduplicated <img> remained in tracker markup");
      }

      const imgVars = [...imgMap.entries()].map(([k, v]) => `${k}:url("${v}")`).join(";");
      const imgCss = imgVars ? `:root{${imgVars}}\n` : "";
      return { rawCss, rawProps: rawProps + imgCss, html: root.outerHTML, imgCount: imgMap.size };
    },
    {
      players: PLAYERS,
      pins: PINS,
      trades: TRADES,
      isWide,
      pfx,
      bhValues: BH_VALUES,
      bhLooks,
      ddOff,
      ddOn,
      grpEmpty,
      grpPartial,
      grpFull,
      closedStrip,
      openStrip,
      child1Off,
      child1On,
      child2Off,
      child2On,
    },
  );

  if (extracted.imgCount < 3) {
    throw new Error(`landing build failed: expected at least 3 tracker images (portrait + 2 items), got ${extracted.imgCount}`);
  }

  await context.close();
  const css = isWide ? await scopeCss(extracted.rawCss, buildExtraCss(tokens)) : "";
  const propsCss =
    isWide && extracted.rawProps
      ? (await transform(extracted.rawProps, { loader: "css", minify: true })).code
      : "";
  return { css, propsCss, html: extracted.html };
}

/** Uses the tracker in the built page once: every kind of box, the group and another character. */
export async function tryTracker(page, wide) {
  const host = wide ? ".embed-wide" : ".embed-narrow";
  const at = (c, part) => page.locator(`${host} .tr-panel[data-c="${c}"] ${part}`);
  const shown = (c, tile) =>
    at(c, tile).evaluate((el) => {
      const boxes = [...el.querySelectorAll("label, .tr-bh-max")].filter((x) =>
        x.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      );
      return boxes.length === 1 ? boxes[0].textContent.replace(/\s+/g, "") : `${boxes.length} boxes`;
    });
  const expect = async (c, tile, want) => {
    const got = await shown(c, tile);
    if (!(want instanceof RegExp ? want.test(got) : got === want)) {
      throw new Error(`landing build failed: ${tile} of ${PLAYERS[c]} shows "${got}", not ${want} (${host})`);
    }
  };
  const tap = (c, part) => at(c, part).click({ timeout: 3000 });
  await expect(0, ".tr-dd-tile", "✓");
  await expect(0, ".tr-bh-tile", /^\D*4\D*6\/14$/);
  await expect(0, ".tr-grp-tile", "✓");
  await tap(0, ".tr-dd-tile");
  await expect(0, ".tr-dd-tile", "");
  await tap(0, ".tr-bh-tile");
  await expect(0, ".tr-bh-tile", /^\D*3\D*7\/14$/);
  await tap(0, ".tr-strip-closed");
  await expect(0, ".tr-c1-tile", "✓");
  await tap(0, ".tr-c1-tile");
  await expect(0, ".tr-c1-tile", "");
  await expect(0, ".tr-c2-tile", "✓");
  await expect(0, ".tr-grp-tile", "−");
  await tap(0, ".tr-grp-tile");
  await expect(0, ".tr-grp-tile", "✓");
  await tap(0, ".tr-c2-tile");
  await expect(0, ".tr-c2-tile", "");
  await expect(0, ".tr-c1-tile", "✓");
  await expect(0, ".tr-grp-tile", "−");
  await tap(0, ".tr-c1-tile");
  await expect(0, ".tr-grp-tile", "");
  await tap(0, ".tr-c1-tile");
  await expect(0, ".tr-c1-tile", "✓");
  await expect(0, ".tr-c2-tile", "");
  await tap(0, ".tr-c2-tile");
  await expect(0, ".tr-grp-tile", "✓");
  await tap(0, ".tr-strip-open");
  if (wide) await page.locator(`${host} .tr-tab[data-tab="1"]`).click({ timeout: 3000 });
  else await page.locator(`${host} .tr-mob-select`).selectOption("1");
  await expect(1, ".tr-dd-tile", "");
  await expect(1, ".tr-bh-tile", /^\D*8\D*2\/14$/);
  await tap(1, ".tr-grp-tile");
  await expect(1, ".tr-grp-tile", "✓");
}
