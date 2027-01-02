// Builds dist/: one file for each page, with its script, style, font and live real-component embeds inside, and the headers they are sent with.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { build, transform } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { fights } from "./landing/fights.mjs";
import { captureLive, verifyPage } from "./landing/photos.mjs";

/** Where the Worker and its /api are, and where the pages are seen. Set for a build that is tried out on this PC. */
const APP = process.env.LINK_APP ?? "https://mabiroutine-link-web.kaihao.workers.dev";
const PAGE = process.env.LINK_PAGE ?? "https://mabiroutine.vercel.app/link/battle";
/** Such a build goes to its own folder: what is in dist/ may be deployed. */
const OUT = process.env.LINK_OUT;
if (!OUT && (process.env.LINK_APP || process.env.LINK_PAGE)) throw new Error("LINK_APP and LINK_PAGE need LINK_OUT");
/** Byte budgets. */
const BATTLE_LIMIT = 250 * 1024;
const LANDING_RAW_LIMIT = Math.round(1.3 * 1024 * 1024);
const LANDING_GZIP_LIMIT = 600 * 1024;

const here = import.meta.dirname;
const at = (...parts) => path.join(here, ...parts);
const out = (...parts) => path.join(OUT ?? at("dist"), ...parts);
const text = (...parts) => readFile(at(...parts), "utf8");

const face = async () =>
  `@font-face{font-family:"Familjen Grotesk";font-weight:400 700;font-display:block;unicode-range:U+0000-024F,U+2000-206F;src:url(data:font/woff2;base64,${(await readFile(at("fonts/familjen-grotesk-latin.woff2"))).toString("base64")}) format("woff2")}`;
const cjkFace = async () =>
  `@font-face{font-family:"Noto Sans TC";font-weight:400 700;font-display:block;size-adjust:95%;src:url(data:font/woff2;base64,${(await readFile(at("fonts/noto-sans-tc.woff2"))).toString("base64")}) format("woff2")}`;
const small = async (css) => (await transform(css, { loader: "css", minify: true })).code;

const page = ({ title, policy, more = "", css, body }) => `<!doctype html>
<html lang="zh-Hant-TW">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="color-scheme" content="dark">
<title>${title}</title>
${more}<style>${css}</style>
${body}
`;

const DEMO = `${APP}/link/demo`;
const LANDING_POLICY =
  `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src 'self' data:; frame-src ${DEMO}; base-uri 'none'; form-action 'none'`;

/** A page of battle/, with its script inside. `policy` is what it may do besides drawing itself. */
async function app({ entry, title, define, css, policy: more }) {
  const built = await build({
    entryPoints: [at("battle", entry)],
    bundle: true,
    minify: true,
    write: false,
    format: "iife",
    target: ["chrome115", "firefox115", "safari16.4"],
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"', __APP__: JSON.stringify(APP), ...define },
  });
  const script = built.outputFiles[0].text.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "\\x3c!--");
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    ...more,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  const layer = await readFile(fileURLToPath(import.meta.resolve("@ui-sdk/core/layer.css")), "utf8");
  const html = page({
    title,
    policy,
    css: (await face()) + (await small(layer + css)),
    body: `<div id="root"></div>\n<script>${script}</script>`,
  });
  const size = gzipSync(html).length;
  if (size > BATTLE_LIMIT) throw new Error(`${entry} has ${size} bytes gzipped, more than ${BATTLE_LIMIT}`);
  return { html, policy, size };
}

/** The sample's own sizes. Its frame is narrower than the window, so the steps of battle/style.css come earlier. */
function demoCss(css) {
  const steps = [["(max-width: 1199px)", "(max-width: 1100px)"], ["(max-width: 759px)", "(max-width: 699px)"]];
  for (const [from, to] of steps) {
    if (!css.includes(from)) throw new Error(`battle/style.css has no step at ${from} any more`);
    css = css.replaceAll(from, to);
  }
  return `${css}
[data-mode="demo"] { background: #0d0d0f; }
[data-mode="demo"] .main-scroll { overflow: visible; }
[data-mode="demo"] .sheet { max-width: none; padding: 28px 32px 32px; }
[data-mode="demo"] .verdict { margin-top: 28px; }
[data-mode="demo"] .band { margin-top: 40px; }
@media (max-width: 1100px) {
  [data-mode="demo"] .sheet { padding: 24px 24px 28px; }
}
@media (max-width: 699px) {
  [data-mode="demo"] .sheet { padding: 20px 16px 24px; }
  [data-mode="demo"] .verdict { margin-top: 20px; }
  [data-mode="demo"] .band { margin-top: 32px; }
}
`;
}

/** The same rules for the sample's picture in /link: there the steps follow the frame, not the window. */
function pictureCss(css) {
  const scoped = css
    .replace(/@layer ui-sdk;/g, "")
    .replace(/@media \((max|min)-width/g, "@container ($1-width")
    .replace(/:root\b/g, ":host")
    .replace(/\bhtml\b/g, ":host")
    .replace(/\bbody\b/g, ":host");
  return small(`${scoped}
:host { display: block; padding-bottom: 1px; container-type: inline-size; color-scheme: dark; background: #0d0d0f; font-size: var(--t-base); }
.app-shell { min-height: 0; }
`);
}

/** Stops the build if any non-ASCII landing character is absent from fonts/noto-sans-tc.txt. */
async function checkCjkChars(bodyHtml) {
  const covered = new Set(await text("fonts/noto-sans-tc.txt"));
  const visible = bodyHtml
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/g, "")
    .replace(/<code\b[^>]*>[\s\S]*?<\/code>/g, "")
    .replace(/<[^>]+>/g, "");
  const missing = [...new Set([...visible].filter((ch) => ch.codePointAt(0) > 0x7f && !covered.has(ch)))];
  if (missing.length) {
    throw new Error(`landing build failed: missing CJK character(s) ${missing.join("")} — re-run landing/subset-font.mjs`);
  }
}

async function landing(assets) {
  const file = at("landing/.page.mjs");
  await build({
    entryPoints: [at("landing/page.tsx")],
    outfile: file,
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    packages: "external",
  });
  const { LandingPage } = await import(new URL(`file:///${file.replaceAll("\\", "/")}?${Date.now()}`));
  await rm(file);
  const body = renderToStaticMarkup(createElement(LandingPage, { assets }));
  await checkCjkChars(body);
  const description = "讀取遊戲封包，自動更新 MabiRoutine 任務進度的 Windows 程式。支援台灣版《瑪奇 Mobile》。";
  const html = page({
    title: "MabiRoutine Link",
    policy: LANDING_POLICY,
    more: `<meta name="description" content="${description}">
<link rel="canonical" href="https://mabiroutine.vercel.app/link">
<meta property="og:title" content="MabiRoutine Link">
<meta property="og:description" content="${description}">
<meta property="og:url" content="https://mabiroutine.vercel.app/link">
<meta property="og:image" content="https://mabiroutine.vercel.app/og-image.png">
`,
    css: (await face()) + (await cjkFace()) + assets.trackerPropsCss + (await small(await text("landing/style.css"))),
    body,
  });
  const rawBytes = Buffer.byteLength(html, "utf8");
  const gzBytes = gzipSync(html).length;
  if (rawBytes > LANDING_RAW_LIMIT) throw new Error(`landing raw ${rawBytes} > ${LANDING_RAW_LIMIT}`);
  if (gzBytes > LANDING_GZIP_LIMIT) throw new Error(`landing gzip ${gzBytes} > ${LANDING_GZIP_LIMIT}`);
  return { html, rawBytes, gzBytes };
}

/** One of Link's own cards, drawn by its own code for each kind of screen (packaging/pictures.py there). */
async function card(name) {
  const [one, ...larger] = await Promise.all([1, 1.5, 2, 3].map((times) => readFile(at("landing/cards", `${name}@${times}.webp`))));
  const uri = (webp) => `data:image/webp;base64,${webp.toString("base64")}`;
  const size = one.readUInt32LE(21); // lossless WebP: 14 bits each, less one
  const [half, two, three] = larger.map(uri);
  return { src: uri(one), half, two, three, width: (size & 0x3fff) + 1, height: ((size >>> 14) & 0x3fff) + 1 };
}

/** Data URI helper for local PNG/WebP assets. */
const dataUri = async (mime, ...parts) => `data:${mime};base64,${(await readFile(at(...parts))).toString("base64")}`;

/** For Cloudflare. mabiroutine's vercel.json adds the lock that makes the fight page a stranger to the tracker. */
const headers = (fight, demo) => `/*
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cache-Control: no-cache
  CDN-Cache-Control: no-store
/link
  Content-Security-Policy: ${LANDING_POLICY}; frame-ancestors 'none'
  X-Frame-Options: DENY
/link/battle
  Content-Security-Policy: ${fight.policy}
  X-Robots-Tag: noindex
/link/demo
  Content-Security-Policy: ${demo.policy}; sandbox allow-scripts
  X-Robots-Tag: noindex
`;

await rm(out(), { recursive: true, force: true });
await mkdir(out("link"), { recursive: true });
const fightCss = await text("battle/style.css");
const fight = await app({
  entry: "main.tsx",
  title: "戰鬥紀錄",
  define: { __PAGE__: JSON.stringify(PAGE) },
  css: fightCss,
  policy: ["img-src data: blob:", `connect-src ${APP}`],
});
const sampleCss = demoCss(fightCss);
const demo = await app({
  entry: "demo.tsx",
  title: "戰鬥紀錄範例",
  define: { __FIGHT__: JSON.stringify(fights[0]) },
  css: `${sampleCss}\n/* See-through until the fight is drawn: the picture under the frame shows. */\nhtml, body { background: transparent; }\nhtml { scrollbar-width: none; }`,
  policy: [],
});
await writeFile(out("link/battle.html"), fight.html);
await writeFile(out("link/demo.html"), demo.html);
await writeFile(out("_headers"), headers(fight, demo));

const sample = { address: DEMO, headers: { "Content-Security-Policy": demo.policy }, html: demo.html };
const assets = {
  logo: await dataUri("image/png", "../../public/logo-96.png"),
  ...(await captureLive(sample)),
  demo: DEMO,
  battleCss: await pictureCss(sampleCss),
  bag: await card("bag"),
  bag2: await card("bag-2"),
  bagPhone: await card("bag-phone"),
  dps: await card("dps"),
};

const land = await landing(assets);
const landPath = out("link.html");
await writeFile(landPath, land.html);
await verifyPage(landPath, sample);
const kb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
console.log(
  `fight page ${kb(fight.size)} gzipped | sample ${kb(demo.size)} gzipped | landing ${kb(land.rawBytes)} raw / ${kb(land.gzBytes)} gzipped`,
);
