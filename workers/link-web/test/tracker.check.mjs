// Verifies the interactive tracker on /link across Chromium, Firefox and WebKit (1440, 390, 360).
// node tracker.check.mjs [folder of the build, else dist] [folder for pictures]
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { chromium, firefox, webkit } from "playwright";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DIST_HTML = path.resolve(process.argv[2] ?? path.join(ROOT, "workers/link-web/dist"), "link.html");
const DIST_URL = `file:///${DIST_HTML.replaceAll("\\", "/")}`;
const SHOTS_DIR = process.argv[3];

const ENGINES = [
  ["chromium", chromium],
  ["firefox", firefox],
  ["webkit", webkit],
];

async function newTrackerPage(browser, width, height, reducedMotion = "reduce") {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 2,
    colorScheme: "dark",
    timezoneId: "Asia/Taipei",
    locale: "zh-TW",
    reducedMotion,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  // Keep the tracker check offline: fulfill any external embed (battle iframe) cleanly.
  await page.route("**", (route) => {
    const url = route.request().url();
    if (url.startsWith("file:")) return route.continue();
    return route.fulfill({ status: 200, contentType: "text/html", body: "" });
  });
  await page.goto(DIST_URL, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  return { context, page, errors };
}

/** Reads the live visible state of the active tracker embed (wide or narrow). */
async function readState(page, isWide) {
  return page.evaluate((wide) => {
    const host = document.querySelector(wide ? ".embed-wide" : ".embed-narrow");
    const sr = host?.shadowRoot;
    if (!sr) throw new Error("missing tracker shadowRoot");
    const root = sr.querySelector(".tracker-root");
    const isVis = (el) => {
      if (!el) return false;
      const s = getComputedStyle(el);
      return s.display !== "none" && s.visibility !== "hidden" && parseFloat(s.opacity) > 0.5;
    };
    const panels = Array.from(sr.querySelectorAll(".tr-panel"));
    const activePanel = panels.find((p) => isVis(p));
    if (!activePanel) throw new Error("no visible character panel");
    const charIdx = Number(activePanel.dataset.c);

    // Visible deep-dungeon tile
    const ddRow = activePanel.querySelector(".tr-dd");
    const ddOnLayer = ddRow.querySelector(".tr-dd-on");
    const ddOffLayer = ddRow.querySelector(".tr-dd-off");
    let ddState = "unknown";
    if (isVis(ddOnLayer)) {
      const animOut = ddOnLayer.querySelector(".tr-anim-out");
      const animIn = ddOnLayer.querySelector(".tr-anim-final");
      if (animOut && isVis(animOut)) ddState = "off";
      else if (!animIn || isVis(animIn)) ddState = "on";
    } else if (isVis(ddOffLayer)) {
      ddState = "off";
    }

    // Visible black-hole tile
    const bhRow = activePanel.querySelector(".tr-bh");
    const bhVisible = Array.from(bhRow.querySelectorAll(".tr-bh-v")).find((el) => isVis(el));
    let bhText = "";
    let bhCursor = "";
    if (bhVisible) {
      const animOut = bhVisible.querySelector(".tr-anim-out");
      const animIn = bhVisible.querySelector(".tr-anim-final");
      const shown = animOut && isVis(animOut) ? animOut : animIn && isVis(animIn) ? animIn : bhVisible;
      bhText = shown.textContent?.replace(/\s+/g, " ").trim() ?? "";
      bhCursor = getComputedStyle(shown).cursor;
    }

    // Visible 伊文 group state + open + children
    const grp = activePanel.querySelector(".tr-grp");
    const sheet = grp.querySelector(".tr-grp-sheet");
    const isOpen = isVis(sheet);
    const stripText = isVis(grp.querySelector(".tr-strip-open"))
      ? grp.querySelector(".tr-strip-open").textContent?.trim()
      : grp.querySelector(".tr-strip-closed").textContent?.trim();

    let grpState = "unknown";
    if (isVis(grp.querySelector(".tr-gp-00"))) grpState = "empty";
    else if (isVis(grp.querySelector(".tr-gp-10")) || isVis(grp.querySelector(".tr-gp-01"))) grpState = "partial";
    else if (isVis(grp.querySelector(".tr-gp-11"))) {
      const gp11 = grp.querySelector(".tr-gp-11");
      const layers = Array.from(gp11.querySelectorAll(".tr-anim-layer"));
      if (layers.length === 3) {
        if (isVis(layers[2])) grpState = "full";
        else if (isVis(layers[1])) grpState = "partial";
        else if (isVis(layers[0])) grpState = "empty";
      } else {
        grpState = "full";
      }
    }

    const c1 = [...grp.querySelectorAll(".tr-c1-tile .tr-cs")].filter(isVis).map((el) => (el.matches(".tr-c1-on") ? "on" : "off")).join() || "unknown";
    const c2 = [...grp.querySelectorAll(".tr-c2-tile .tr-cs")].filter(isVis).map((el) => (el.matches(".tr-c2-on") ? "on" : "off")).join() || "unknown";

    const activeTabName = wide
      ? Array.from(sr.querySelectorAll(".tr-tab")).find((t) => isVis(t.querySelector(".tr-tab-on")))?.querySelector(".tr-tab-on")?.textContent?.trim()
      : Array.from(sr.querySelectorAll(".tr-mname")).find((m) => isVis(m))?.textContent?.trim();

    // What a screen reader hears must be what is drawn.
    const said = grp.querySelector(".tr-gr:checked").dataset.s;

    return {
      said,
      inert: root.hasAttribute("inert"),
      charIdx,
      activeTabName,
      ddState,
      ddBg: getComputedStyle(ddRow).backgroundColor,
      bhText,
      bhCursor,
      grpState,
      grpBg: getComputedStyle(grp.querySelector(".tr-grp-head")).backgroundColor,
      isOpen,
      stripText,
      c1,
      c2,
      c1Bg: getComputedStyle(grp.querySelector(".tr-child-1")).backgroundColor,
      c2Bg: getComputedStyle(grp.querySelector(".tr-child-2")).backgroundColor,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  }, isWide);
}

/** Clicks the center of a locator inside the active tracker embed's shadow root via real mouse click. */
async function clickInShadow(page, isWide, selectorFn, arg) {
  const pt = await page.evaluate(
    ({ wide, fnStr, argVal }) => {
      const sr = document.querySelector(wide ? ".embed-wide" : ".embed-narrow").shadowRoot;
      const el = new Function("sr", "arg", `return (${fnStr})(sr, arg)`)(sr, argVal);
      if (!el) throw new Error(`click target missing: ${fnStr}`);
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); // The page scrolls smoothly; a click must not aim at a moving box.
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) throw new Error(`click target has zero size: ${fnStr}`);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    { wide: isWide, fnStr: selectorFn.toString(), argVal: arg },
  );
  await page.mouse.click(pt.x, pt.y);
}

async function selectCharMouse(page, isWide, idx) {
  if (isWide) {
    await clickInShadow(page, true, (sr, i) => sr.querySelector(`.tr-tab[data-tab="${i}"]`), idx);
  } else {
    const sel = page.locator(".embed-narrow select.tr-mob-select");
    await sel.selectOption(String(idx));
  }
}

async function checkMouseFlow(browser, engineName, width) {
  const isWide = width >= 720;
  const { context, page, errors } = await newTrackerPage(browser, width, isWide ? 1000 : 844, "reduce");
  try {
    // Verify structural invariants: no inert, no dead buttons, images resolve, touch targets >= 44px, cursors & touch-action.
    const audit = await page.evaluate((wide) => {
      const sr = document.querySelector(wide ? ".embed-wide" : ".embed-narrow").shadowRoot;
      const root = sr.querySelector(".tracker-root");
      const deadButtons = sr.querySelectorAll("button, [role='button'], [aria-roledescription='sortable']").length;
      const rawImgs = sr.querySelectorAll("img").length;
      const imgSpans = Array.from(sr.querySelectorAll(".tr-img"));
      const brokenImgs = imgSpans.filter((el) => !getComputedStyle(el).backgroundImage.includes("data:image/")).length;
      const activePanel = sr.querySelector('.tr-panel[data-c="0"]');
      const smallTargets = [];
      const checkBox = (el, name) => {
        const r = el.getBoundingClientRect();
        if (r.width < 43.5 || r.height < 43.5) smallTargets.push(`${name}:${r.width.toFixed(1)}x${r.height.toFixed(1)}`);
      };
      for (const tile of activePanel.querySelectorAll(".tr-tile")) {
        if (getComputedStyle(tile.closest(".tr-grp-sheet") ?? tile).display === "none") continue;
        checkBox(tile, tile.className);
      }
      if (wide) {
        for (const tab of sr.querySelectorAll(".tr-tab")) checkBox(tab, `tab-${tab.dataset.tab}`);
      } else {
        checkBox(sr.querySelector(".tr-mob-select"), "mob-select");
      }
      checkBox(activePanel.querySelector(".tr-row-toggle"), "row-toggle");
      const rootStyle = getComputedStyle(root);
      const ddBodyCursor = getComputedStyle(activePanel.querySelector(".tr-dd p")).cursor;
      const grpToggleCursor = getComputedStyle(activePanel.querySelector(".tr-row-toggle")).cursor;
      return {
        deadButtons,
        rawImgs,
        imgCount: imgSpans.length,
        brokenImgs,
        smallTargets,
        touchAction: rootStyle.touchAction,
        userSelect: rootStyle.userSelect || rootStyle.webkitUserSelect,
        ddBodyCursor,
        grpToggleCursor,
      };
    }, isWide);
    assert.equal(audit.deadButtons, 0, `${engineName}@${width}: dead buttons found`);
    assert.equal(audit.rawImgs, 0, `${engineName}@${width}: raw <img> found`);
    assert.ok(audit.imgCount >= 9, `${engineName}@${width}: expected >=9 image spans across 3 chars, got ${audit.imgCount}`);
    assert.equal(audit.brokenImgs, 0, `${engineName}@${width}: broken CSS var images`);
    assert.deepEqual(audit.smallTargets, [], `${engineName}@${width}: touch targets < 44px`);
    assert.equal(audit.touchAction, "manipulation", `${engineName}@${width}: touch-action`);
    assert.equal(audit.userSelect, "none", `${engineName}@${width}: user-select`);
    assert.equal(audit.ddBodyCursor, "default", `${engineName}@${width}: non-interactive row body cursor`);
    assert.equal(audit.grpToggleCursor, "pointer", `${engineName}@${width}: expandable group row cursor`);

    // --- Character 0 (茉莉): reduced-motion end state at once ---
    let st = await readState(page, isWide);
    assert.equal(st.inert, false);
    assert.equal(st.charIdx, 0);
    assert.equal(st.activeTabName, "茉莉");
    assert.equal(st.ddState, "on");
    assert.match(st.bhText, /6\/14/);
    assert.equal(st.grpState, "full");
    assert.equal(st.isOpen, false);
    assert.equal(st.stripText, "展開 2 筆");
    const doneBg = st.ddBg;

    // deep-dungeon untick -> tick
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-dd-tile'));
    st = await readState(page, isWide);
    assert.equal(st.ddState, "off");
    assert.notEqual(st.ddBg, doneBg, `${engineName}@${width}: unticked row should drop done background`);
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-dd-tile'));
    st = await readState(page, isWide);
    assert.equal(st.ddState, "on");
    assert.equal(st.ddBg, doneBg);

    // black-hole taps: 6 -> 7 -> 8 -> 9 -> 10, then stays at 10 (no wrap on Wed, cursor default)
    for (const next of ["7/14", "8/14", "9/14", "10/14"]) {
      await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-bh-tile'));
      st = await readState(page, isWide);
      assert.ok(st.bhText.includes(next), `${engineName}@${width}: expected ${next}, got ${st.bhText}`);
    }
    assert.equal(st.bhCursor, "default", `${engineName}@${width}: maxed black-hole cursor must be default`);
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-bh-tile'));
    st = await readState(page, isWide);
    assert.ok(st.bhText.includes("10/14"), `${engineName}@${width}: maxed black-hole should stay at 10/14 on Wed`);

    // 伊文 closed parent toggle: full -> empty -> full
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-tile'));
    st = await readState(page, isWide);
    assert.equal(st.grpState, "empty");
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-tile'));
    st = await readState(page, isWide);
    assert.equal(st.grpState, "full");

    // Expand by strip
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-strip-closed'));
    st = await readState(page, isWide);
    assert.equal(st.isOpen, true);
    assert.equal(st.stripText, "收合");
    assert.equal(st.c1, "on");
    assert.equal(st.c2, "on");
    assert.ok(st.overflow <= 0, `${engineName}@${width}: sideways overflow when opened (${st.overflow}px)`);

    // Child 1 untick -> partial (−); parent click from partial -> full (useGroupToggle)
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-c1-tile'));
    st = await readState(page, isWide);
    assert.equal(st.c1, "off");
    assert.equal(st.c2, "on");
    assert.equal(st.grpState, "partial");
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-tile'));
    st = await readState(page, isWide);
    assert.equal(st.c1, "on");
    assert.equal(st.c2, "on");
    assert.equal(st.grpState, "full");

    // Child 2 untick -> partial (−); Child 1 untick -> empty
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-c2-tile'));
    st = await readState(page, isWide);
    assert.equal(st.c1, "on");
    assert.equal(st.c2, "off");
    assert.equal(st.grpState, "partial");
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-c1-tile'));
    st = await readState(page, isWide);
    assert.equal(st.c1, "off");
    assert.equal(st.c2, "off");
    assert.equal(st.grpState, "empty");

    // Collapse by row body, re-open by row body, collapse by strip
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-head > .pointer-events-none, .tr-panel[data-c="0"] .tr-grp-head .pointer-events-none'));
    st = await readState(page, isWide);
    assert.equal(st.isOpen, false);
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-head .pointer-events-none'));
    st = await readState(page, isWide);
    assert.equal(st.isOpen, true);
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-strip-open'));
    st = await readState(page, isWide);
    assert.equal(st.isOpen, false);

    // --- Character 1 (伊文): independent fresh state ---
    await selectCharMouse(page, isWide, 1);
    st = await readState(page, isWide);
    assert.equal(st.charIdx, 1);
    assert.equal(st.activeTabName, "伊文");
    assert.equal(st.ddState, "off");
    assert.ok(st.bhText.includes("2/14"));
    assert.equal(st.grpState, "empty");
    assert.equal(st.isOpen, false);

    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-dd-tile'));
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-bh-tile'));
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-grp-tile'));
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-strip-closed'));
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-c2-tile'));
    st = await readState(page, isWide);
    assert.equal(st.ddState, "on");
    assert.ok(st.bhText.includes("3/14"));
    assert.equal(st.grpState, "partial");
    assert.equal(st.c1, "on");
    assert.equal(st.c2, "off");

    // --- Character 2 (娜歐): independent fresh state ---
    await selectCharMouse(page, isWide, 2);
    st = await readState(page, isWide);
    assert.equal(st.charIdx, 2);
    assert.equal(st.activeTabName, "娜歐");
    assert.equal(st.ddState, "off");
    assert.ok(st.bhText.includes("2/14"));
    assert.equal(st.grpState, "empty");
    await clickInShadow(page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="2"] .tr-dd-tile'));
    st = await readState(page, isWide);
    assert.equal(st.ddState, "on");

    // Switch back to 茉莉 and 伊文: every character kept its own state!
    await selectCharMouse(page, isWide, 0);
    st = await readState(page, isWide);
    assert.equal(st.ddState, "on");
    assert.ok(st.bhText.includes("10/14"));
    assert.equal(st.grpState, "empty");
    assert.equal(st.isOpen, false);

    await selectCharMouse(page, isWide, 1);
    st = await readState(page, isWide);
    assert.equal(st.ddState, "on");
    assert.ok(st.bhText.includes("3/14"));
    assert.equal(st.grpState, "partial");
    assert.equal(st.isOpen, true);

    assert.deepEqual(errors, [], `${engineName}@${width} mouse errors`);
  } finally {
    await context.close();
  }
}

async function checkKeyboardFlow(browser, engineName, width) {
  const isWide = width >= 720;
  const { context, page, errors } = await newTrackerPage(browser, width, isWide ? 1000 : 844, "reduce");
  try {
    const rootSel = isWide ? ".embed-wide" : ".embed-narrow";

    // Keyboard character switching
    if (isWide) {
      await page.locator(`${rootSel} input.tr-char-r[data-c="0"]`).focus();
      await page.keyboard.press("ArrowRight");
      let st = await readState(page, true);
      assert.equal(st.charIdx, 1, `${engineName}: desktop keyboard ArrowRight to char 1`);
      await page.keyboard.press("ArrowRight");
      st = await readState(page, true);
      assert.equal(st.charIdx, 2, `${engineName}: desktop keyboard ArrowRight to char 2`);
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      st = await readState(page, true);
      assert.equal(st.charIdx, 0, `${engineName}: desktop keyboard ArrowLeft back to char 0`);
    } else {
      const sel = page.locator(`${rootSel} select.tr-mob-select`);
      await sel.focus();
      await sel.selectOption("1");
      let st = await readState(page, false);
      assert.equal(st.charIdx, 1, `${engineName}: mobile select to char 1`);
      await sel.selectOption("0");
      st = await readState(page, false);
      assert.equal(st.charIdx, 0, `${engineName}: mobile select back to char 0`);
    }

    // Keyboard per-row checks on char 0 (茉莉) and char 1 (伊文)
    for (const ci of [0, 1]) {
      if (ci === 1) {
        if (isWide) {
          await page.locator(`${rootSel} input.tr-char-r[data-c="0"]`).focus();
          await page.keyboard.press("ArrowRight");
        } else {
          await page.locator(`${rootSel} select.tr-mob-select`).selectOption("1");
        }
      }
      const panel = `${rootSel} .tr-panel[data-c="${ci}"]`;

      // deep-dungeon Space
      await page.locator(`${panel} input.tr-dd-chk`).focus();
      const beforeDd = (await readState(page, isWide)).ddState;
      await page.keyboard.press("Space");
      const afterDd = (await readState(page, isWide)).ddState;
      assert.notEqual(afterDd, beforeDd, `${engineName}@${width} c${ci}: keyboard Space on deep-dungeon`);

      // black-hole ArrowRight (+1) and ArrowLeft (-1)
      const checkedBh = page.locator(`${panel} input.tr-bh-r:checked`);
      await checkedBh.focus();
      const beforeBh = (await readState(page, isWide)).bhText;
      await page.keyboard.press("ArrowRight");
      const incBh = (await readState(page, isWide)).bhText;
      assert.notEqual(incBh, beforeBh, `${engineName}@${width} c${ci}: keyboard ArrowRight on black-hole`);
      await page.keyboard.press("ArrowLeft");
      const decBh = (await readState(page, isWide)).bhText;
      assert.equal(decBh, beforeBh, `${engineName}@${width} c${ci}: keyboard ArrowLeft back on black-hole`);

      // 伊文: the arrow keys go through the four states, and the focus stays
      await page.locator(`${panel} input.tr-exp`).focus();
      await page.keyboard.press("Space");
      assert.equal((await readState(page, isWide)).isOpen, true, `${engineName}@${width} c${ci}: keyboard Space expand`);
      await page.locator(`${panel} input.tr-gr:checked`).focus();
      const seen = new Set();
      // Safari stops at either end, so there and back.
      for (const key of ["ArrowLeft", "ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight", "ArrowRight"]) {
        await page.keyboard.press(key);
        const st = await readState(page, isWide);
        seen.add(st.said);
        const drawn = `${st.c1 === "on" ? 1 : 0}${st.c2 === "on" ? 1 : 0}`;
        assert.equal(drawn, st.said, `${engineName}@${width} c${ci}: trades drawn as ${drawn}, said as ${st.said}`);
        assert.equal(st.grpState, { "00": "empty", "11": "full" }[st.said] ?? "partial");
        assert.equal(await page.evaluate((h) => document.querySelector(h).shadowRoot.activeElement?.dataset.s, rootSel), st.said, "focus stays");
      }
      assert.equal(seen.size, 4, `${engineName}@${width} c${ci}: every state by keyboard`);

      // Collapse by Space
      await page.locator(`${panel} input.tr-exp`).focus();
      await page.keyboard.press("Space");
      assert.equal((await readState(page, isWide)).isOpen, false);
    }

    assert.deepEqual(errors, [], `${engineName}@${width} keyboard errors`);
  } finally {
    await context.close();
  }
}

async function checkAnimationAndEarlyTap(browser, engineName) {
  // 1. Auto-tick runs from start -> ticked end state
  const { context: c1, page: p1, errors: e1 } = await newTrackerPage(browser, 1440, 1000, "no-preference");
  try {
    const startSt = await readState(p1, true);
    assert.equal(startSt.ddState, "off", `${engineName}: start deep-dungeon should look off`);
    assert.ok(startSt.bhText.includes("5/14"), `${engineName}: start black-hole should look 5/14, got ${startSt.bhText}`);
    assert.equal(startSt.grpState, "empty", `${engineName}: start 伊文 should look empty`);

    await p1.waitForTimeout(3900);
    const endSt = await readState(p1, true);
    assert.equal(endSt.ddState, "on", `${engineName}: post-round deep-dungeon should look on`);
    assert.ok(endSt.bhText.includes("6/14"), `${engineName}: post-round black-hole should look 6/14, got ${endSt.bhText}`);
    assert.equal(endSt.grpState, "full", `${engineName}: post-round 伊文 should look full`);
    assert.deepEqual(e1, []);
  } finally {
    await c1.close();
  }

  // 2. Early taps during first round win immediately and never jump back later
  const { context: c2, page: p2, errors: e2 } = await newTrackerPage(browser, 1440, 1000, "no-preference");
  try {
    // Tap all three tiles before 0.85s while all look unticked/pre-step
    await clickInShadow(p2, true, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-dd-tile'));
    await clickInShadow(p2, true, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-bh-tile'));
    await clickInShadow(p2, true, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-tile'));

    const rightAfter = await readState(p2, true);
    assert.equal(rightAfter.ddState, "on", `${engineName}: early tap on dd wins immediately`);
    assert.ok(rightAfter.bhText.includes("6/14"), `${engineName}: early tap on bh advances to 6/14 immediately`);
    assert.equal(rightAfter.grpState, "full", `${engineName}: early tap on 伊文 wins immediately`);

    // Tap them a second time immediately to prove they stay interactive and don't revert after 3.7s
    await clickInShadow(p2, true, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-dd-tile'));
    await clickInShadow(p2, true, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-bh-tile'));
    await clickInShadow(p2, true, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-grp-tile'));

    await p2.waitForTimeout(3900);
    const later = await readState(p2, true);
    assert.equal(later.ddState, "off", `${engineName}: dd stayed unticked after auto-round window`);
    assert.ok(later.bhText.includes("7/14"), `${engineName}: bh stayed at 7/14 after auto-round window`);
    assert.equal(later.grpState, "empty", `${engineName}: 伊文 stayed empty after auto-round window`);
    assert.deepEqual(e2, []);
  } finally {
    await c2.close();
  }
}

async function check360Overflow(browser, engineName) {
  const { context, page, errors } = await newTrackerPage(browser, 360, 800, "reduce");
  try {
    await clickInShadow(page, false, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-strip-closed'));
    const st = await readState(page, false);
    assert.equal(st.isOpen, true);
    assert.ok(st.overflow <= 0, `${engineName}@360: sideways overflow when opened (${st.overflow}px)`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function checkNoHasFallback(browser) {
  // Simulate a browser without :has() by replacing `@supports selector(:has(*))` with `@supports (not-a-prop: 1)`.
  const rawHtml = await readFile(DIST_HTML, "utf8");
  const fallbackHtml = rawHtml.replaceAll("@supports selector(:has(*))", "@supports (not-a-prop:1)");
  assert.notEqual(fallbackHtml, rawHtml, "expected @supports selector(:has(*)) in dist/link.html");
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  try {
    await page.setContent(fallbackHtml, { waitUntil: "load" });
    const st = await readState(page, true);
    assert.equal(st.charIdx, 0);
    assert.equal(st.ddState, "on");
    assert.ok(st.bhText.includes("6/14"));
    assert.equal(st.grpState, "full");
    assert.equal(st.isOpen, false);
  } finally {
    await context.close();
  }
}

async function takeScreenshots(browser) {
  await mkdir(SHOTS_DIR, { recursive: true });
  const shot = async (page, name) => {
    await page.mouse.move(0, 0);
    const frame = page.locator(".tracker-frame");
    await frame.scrollIntoViewIfNeeded();
    await frame.screenshot({ path: path.join(SHOTS_DIR, name) });
  };

  for (const [label, width, height] of [
    ["desktop", 1440, 1100],
    ["phone", 390, 844],
  ]) {
    const isWide = width >= 720;
    // Start of round (before 0.85s)
    const s1 = await newTrackerPage(browser, width, height, "no-preference");
    await shot(s1.page, `t-${label}-start.png`);
    // After the round
    await s1.page.waitForTimeout(3900);
    await shot(s1.page, `t-${label}-after.png`);
    // Opened 伊文
    await clickInShadow(s1.page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="0"] .tr-strip-closed'));
    await shot(s1.page, `t-${label}-open.png`);
    // Second character (伊文) with one tick on deep-dungeon and one child ticked to show − state
    await selectCharMouse(s1.page, isWide, 1);
    await clickInShadow(s1.page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-dd-tile'));
    await clickInShadow(s1.page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-strip-closed'));
    await clickInShadow(s1.page, isWide, (sr) => sr.querySelector('.tr-panel[data-c="1"] .tr-c1-tile'));
    await shot(s1.page, `t-${label}-char2.png`);
    await s1.context.close();
  }
}

// One after the other: an early tap has 0.85 s, which a busy computer misses.
for (const [name, engine] of ENGINES) {
  const browser = await engine.launch();
  try {
    await checkMouseFlow(browser, name, 1440);
    await checkMouseFlow(browser, name, 390);
    await checkKeyboardFlow(browser, name, 1440);
    await checkKeyboardFlow(browser, name, 390);
    await checkAnimationAndEarlyTap(browser, name);
    await check360Overflow(browser, name);
    if (name === "chromium") {
      await checkNoHasFallback(browser);
      if (SHOTS_DIR) await takeScreenshots(browser);
    }
    console.log(`PASS ${name} (1440, 390, 360: mouse, keyboard, auto-round, early-tap)`);
  } finally {
    await browser.close();
  }
}
