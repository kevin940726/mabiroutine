// Captures live DOM from the tracker and fight page at build time, and verifies chart scale and layout bounds.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { open } from "./open.mjs";
import { captureTracker, tryTracker } from "./tracker.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
/** Maximum content width enforced by landing/style.css (--page-max). */
const PAGE_MAX_WIDTH = 1120;

/** The window widths from which each picture of the fight is shown (landing/style.css), and the width of its frame. */
const FIGHTS = { battleDesktopHtml: 1118, battleLgHtml: 966, battleMidHtml: 710, battleSmallHtml: 560, battleNarrowHtml: 348 };

/**
 * Renders the tracker and the sample fight in headless Chromium and returns scoped CSS and HTML for /link.
 * @param {{ address: string, headers: Record<string, string>, html: string }} sample
 */
export async function captureLive(sample) {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "link-photos-"));
  const server = await createServer({
    root,
    cacheDir,
    logLevel: "error",
    server: { port: 0, host: "127.0.0.1", strictPort: false, hmr: false, watch: null },
  });
  const browser = await chromium.launch();
  try {
    await server.listen();
    const { port } = server.httpServer.address();
    const trackerUrl = `http://127.0.0.1:${port}/`;
    const [trackerWide, trackerNarrow, ...pictures] = await Promise.all([
      captureTracker(browser, trackerUrl, 840),
      captureTracker(browser, trackerUrl, 390),
      ...Object.values(FIGHTS).map((width) => captureFight(browser, sample, width)),
    ]);
    return {
      trackerPropsCss: trackerWide.propsCss,
      trackerCss: trackerWide.css,
      trackerWideHtml: trackerWide.html,
      trackerNarrowHtml: trackerNarrow.html,
      ...Object.fromEntries(Object.keys(FIGHTS).map((name, i) => [name, pictures[i]])),
    };
  } finally {
    await browser.close();
    await server.close();
    await rm(cacheDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

const answerWith = (page, { address, headers, html }) =>
  page.route(address, (route) => route.fulfill({ contentType: "text/html; charset=utf-8", headers, body: html }));

/** How high the sample gets, whoever is chosen and whatever stretch: first as it opens, then at most. */
const heightsOf = (live) =>
  live.locator(".sheet").evaluate(async (sheet) => {
    const shown = (selector) => [...sheet.querySelectorAll(selector)].filter((el) => el.offsetParent);
    const heights = [sheet.offsetHeight];
    for (const stretch of shown(".jump")) {
      stretch.click();
      for (const person of shown(".ledger-row, .p-main")) {
        person.click();
        await new Promise(requestAnimationFrame);
        heights.push(sheet.offsetHeight);
      }
    }
    if (heights.length < 9) throw new Error(`landing build failed: only ${heights.length} states of the sample were found`);
    return [heights[0], Math.max(...heights)];
  });

/** The sample fight as it stands in a frame of this width, for the time until the frame is there. */
async function captureFight(browser, sample, width) {
  const context = await open(browser, width, 1400);
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await answerWith(page, sample);
  await page.goto(sample.address);
  await page.locator(".chrono-svg").waitFor({ timeout: 10000 }).catch((e) => {
    throw new Error(`the sample fight was not drawn\n${errors.join("\n")}`, { cause: e });
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350);
  if (errors.length) throw new Error(`the sample fight complained:\n${errors.join("\n")}`);
  const html = await page.locator(".app-shell").evaluate((shell) => {
    for (const part of [".fight-header", ".verdict", ".ledger-table"]) {
      if (!shell.querySelector(part)) throw new Error(`landing build failed: ${part} is missing in the sample fight`);
    }
    // The live chart keeps its height while its width follows the frame.
    const chart = shell.querySelector(".chrono-wrap");
    chart.style.height = `${chart.offsetHeight}px`;
    shell.setAttribute("inert", "");
    return shell.outerHTML;
  });
  const [first, most] = await heightsOf(page);
  await context.close();
  return html.replace("<div ", `<div style="padding-bottom:${most - first}px" `);
}

const CHART_WIDTHS = new Set([2560, 1920, 1440, 1280, 1024, 768, 390]);

async function verifyAt(browser, url, sample, width) {
  const context = await open(browser, width, width < 700 ? 844 : 1200);
  const page = await context.newPage();
  await answerWith(page, sample);
  await page.goto(url, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  const result = await page.evaluate((maxWidth) => {
    const vw = document.documentElement.clientWidth;
    const bounds = [];
    if (document.documentElement.scrollWidth > vw) {
      bounds.push(`document overflows viewport by ${document.documentElement.scrollWidth - vw}px`);
    }

    const describe = (el, prefix) =>
      prefix +
      el.tagName.toLowerCase() +
      (typeof el.className === "string" && el.className.trim()
        ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".")
        : "");

    const walk = (rootNode, prefix, container) => {
      for (const el of rootNode.querySelectorAll("*")) {
        const style = getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.clip === "rect(0px, 0px, 0px, 0px)" ||
          style.clipPath === "inset(50%)"
        ) {
          continue;
        }
        const closedDetails = el.closest?.("details:not([open])");
        if (closedDetails && !el.closest("summary")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width < 1 || rect.height < 1) continue;
        if (rect.right > vw + 1 || rect.left < -1) {
          bounds.push(`${describe(el, prefix)} reaches past viewport (${Math.round(rect.left)}..${Math.round(rect.right)} vs 0..${vw})`);
        }
        if (container && (rect.right > container.right + 1 || rect.left < container.left - 1)) {
          bounds.push(`${describe(el, prefix)} reaches past .wrap (${Math.round(rect.left)}..${Math.round(rect.right)} vs ${Math.round(container.left)}..${Math.round(container.right)})`);
        }
        if (el.shadowRoot) walk(el.shadowRoot, "~", container);
      }
    };

    walk(document, "", null);
    for (const wrap of document.querySelectorAll(".wrap")) {
      const wrapRect = wrap.getBoundingClientRect();
      if (wrapRect.width > maxWidth + 1) {
        bounds.push(`.wrap width ${Math.round(wrapRect.width)}px exceeds max ${maxWidth}px`);
      }
      walk(wrap, "", wrapRect);
    }

    const hosts = Array.from(document.querySelectorAll(".battle-frame > div"));
    const visible = [];
    for (const host of hosts) {
      if (getComputedStyle(host).display === "none") continue;
      const svg = host.shadowRoot?.querySelector(".chrono-svg");
      if (!svg) return { error: `visible battle embed "${host.className}" has no .chrono-svg`, bounds };
      const rect = svg.getBoundingClientRect();
      const vbWidth = svg.viewBox.baseVal.width;
      visible.push({ cls: host.className, rendered: rect.width, viewBox: vbWidth });
    }
    return { visible, bounds: [...new Set(bounds)].slice(0, 6) };
  }, PAGE_MAX_WIDTH);
  await page.locator(".battle-live").scrollIntoViewIfNeeded();
  const live = page.frameLocator(".battle-live");
  await live.locator(".chrono-svg").waitFor({ timeout: 10000 });
  const frame = await live.locator("html").evaluate(() => innerHeight);
  const [first, most] = await heightsOf(live);
  if (width === 1440 || width === 390) await tryTracker(page, width >= 720);
  await context.close();
  if (most > frame || frame - first > 64) {
    throw new Error(`landing build failed at ${width}px: the live sample is ${first} to ${most}px high, its frame ${frame}px`);
  }
  if (result.bounds?.length) {
    throw new Error(`landing build failed at ${width}px: ${result.bounds.join("; ")}`);
  }
  if (result.error) throw new Error(`landing build failed at ${width}px: ${result.error}`);
  if (result.visible.length !== 1) {
    throw new Error(`landing build failed at ${width}px: expected 1 visible chart, found ${result.visible.length}`);
  }
  if (CHART_WIDTHS.has(width)) {
    const { rendered, viewBox } = result.visible[0];
    if (!rendered || !viewBox) {
      throw new Error(`landing build failed at ${width}px: invalid chart dimensions (${rendered} / ${viewBox})`);
    }
    const drift = Math.abs(rendered - viewBox) / viewBox;
    if (drift > 0.03) {
      throw new Error(
        `landing build failed at ${width}px: chart width ${rendered.toFixed(1)}px differs from viewBox ${viewBox.toFixed(1)}px by ${(drift * 100).toFixed(1)}% (> 3%)`,
      );
    }
  }
}

/**
 * Opens the built link.html with a real scrollbar across layout widths and throws if any visible chart
 * drifts more than 3% from its SVG viewBox width, if any element reaches past the viewport or page max width,
 * if the live sample does not fit over its picture, or if the tracker does not do what it should when used.
 * @param {string} filePath
 * @param {{ address: string, headers: Record<string, string>, html: string }} sample
 */
export async function verifyPage(filePath, sample) {
  const url = `file:///${path.resolve(filePath).replaceAll("\\", "/")}`;
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const widths = [2560, 1920, 1440, 1280, 1100, 1024, 920, 768, 620, 390, 360];
    // Four windows at a time.
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let width = widths.shift(); width; width = widths.shift()) await verifyAt(browser, url, sample, width);
    }));
  } finally {
    await browser.close();
  }
}
