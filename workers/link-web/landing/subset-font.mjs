// Cuts NotoSansTC-VF.ttf (OFL, notofonts/noto-cjk) down to the exact characters used by /link
// and writes workers/link-web/fonts/noto-sans-tc.woff2 (weights 400..700, Taiwan forms + palt).
// Usage: node workers/link-web/landing/subset-font.mjs <path-to-NotoSansTC-VF.ttf>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const here = import.meta.dirname;
const pagePath = path.join(here, "page.tsx");
const outPath = path.resolve(here, "../fonts/noto-sans-tc.woff2");
const charsPath = path.resolve(here, "../fonts/noto-sans-tc.txt");
const src = process.argv[2] ?? process.env.NOTO_TC_SRC;

if (!src) {
  console.error(
    "Usage: node workers/link-web/landing/subset-font.mjs <path-to-NotoSansTC-VF.ttf>\n" +
      "Official OFL source: https://github.com/notofonts/noto-cjk/raw/main/Sans/Variable/TTF/Subset/NotoSansTC-VF.ttf",
  );
  process.exit(1);
}

// Collect all non-ASCII characters appearing in landing/page.tsx (plus shared TW punctuation & summary markers).
const source = readFileSync(pagePath, "utf8");
const chars = new Set([..."「」『』《》（），。、：；！？—…·−+"]);
for (const ch of source) {
  const cp = ch.codePointAt(0);
  if (cp > 0x7f) chars.add(ch);
}

const sortedChars = [...chars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
const unicodes = sortedChars
  .map((c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`)
  .join(",");

const work = mkdtempSync(path.join(tmpdir(), "link-font-"));
try {
  const cut = path.join(work, "NotoSansTC-cut.ttf");
  execFileSync(
    "python",
    [
      "-m",
      "fontTools.subset",
      src,
      `--output-file=${cut}`,
      `--unicodes=${unicodes}`,
      "--layout-features=kern,halt,ccmp,locl",
      "--no-hinting",
      "--desubroutinize",
    ],
    { stdio: "inherit" },
  );
  const sliced = path.join(work, "NotoSansTC-400-700.ttf");
  execFileSync("python", ["-m", "fontTools.varLib.instancer", cut, "wght=400:700", "-o", sliced], {
    stdio: "inherit",
  });
  execFileSync(
    "python",
    ["-m", "fontTools.subset", sliced, `--output-file=${outPath}`, "--flavor=woff2", "--unicodes=*", "--layout-features=*"],
    { stdio: "inherit" },
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}

writeFileSync(charsPath, sortedChars.join(""), "utf8");
const bytes = statSync(outPath).size;
console.log(`wrote ${outPath} + noto-sans-tc.txt: ${sortedChars.length} characters, ${(bytes / 1024).toFixed(1)} KB`);
