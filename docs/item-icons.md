# Item icons

Item art lives in `public/items/`, one file per item named after its Traditional
Chinese item name: `public/items/鹽.webp`. The art is 128×128 WebP with
transparency kept.

`src/data/artManifest.generated.json` maps every art name to a content hash, and
`scripts/art-manifest.mjs` copies each file to `public/art/items/<name>.<hash>.webp`
for the immutable request path. Both are generated: never hand-edit the JSON or the
`public/art/` copies. The plain `public/items/<name>.webp` files stay as the compat
layer for already-open tabs.

## Resolving a name to a path

Two modules own this, and nothing else should build an `/items/` or `/art/` URL by hand:

- `src/lib/itemIcon.ts` — `itemIconPath(name)` → `/art/items/<name>.<hash>.webp`
  for a manifest hit, or `null` for an empty or unknown name. It also exports
  `itemArtUrl` and `stripQty`, because the tile and row strings carry the yield
  inline (`聖水 ×10`) and that suffix is in no filename.
- `src/components/shop/ItemIcon.tsx` — the component: a fixed frame, the art, a
  count on the frame's bottom-right, and a designed placeholder when art is absent.

### The trap: look up the RAW name

Use the name as the DATA spells it — half-width parens, `+` refinement kept — and
never a `displayName`-folded string.

`displayName` (`src/lib/materials.ts`) narrows full-width `（` to `(` for reading, and the files
keep the data's own spelling: `public/items/武器製作台設計圖(3級).webp`. The rule
holds for every distinct name the app looks up (`items[].name` with each row's
`icon` override substituted, plus the barter `give` and `get` lines):

| | result |
|---|---|
| match on the raw form only | every `(3級)` blueprint |
| match on the folded form only | none |

So folding before the lookup loses every blueprint match and gains nothing. This is the same rule
`materials.ts` already states for the route table — fold at the render expression,
never a string about to be looked up. `PinnedGroups.tsx` keeps `itemName` (folded,
for the eye) and `itemArtName` (raw, for the filesystem) side by side for exactly
this reason.

Two places had broken this and were fixed by carrying the raw spelling alongside the
display one, rather than by remembering not to fold:

- `ShopRow.rawName` — the tile's title is `getText(deal)`, already folded, and the
  icon was built from it. The `(3級)` blueprint rows (`皮革加工設備設計圖(3級)` and friends) asked for
  `…%EF%BC%883%E7%B4%9A%EF%BC%89.webp` against a half-width file on disk. `rawName` is
  `deal.name`, the data's spelling.
- `shopMeta.rawName` — the same trap for a pinned row, whose `Task.name` is also
  `getText`. `itemArtName` prefers `shopMeta.rawName` and falls back to `t.name` so a
  save written before the field existed still renders.

### The second trap: encode the `+`, fix the dev server instead

`itemIconPath` percent-encodes the name, and `encodeURIComponent` escapes `+` as
`%2B`. That is the form the URL must carry, and production is the authority: Vercel
resolves `%2B` to the file, and a literal `+` in the path does not resolve (404;
measured against the deployed preview, 2026-10-02, along with `%20`, which also
404s). The `+`-named items (14 today; the manifest is the authority) all go out as
`%2B`, at `/art/items/<name>.<hash>.webp`.

The parens are the opposite case. `(` and `)` are RFC 3986 sub-delims like `+`, but
unlike `+` the servers
`+` was measured against do resolve them: Vercel serves `…設計圖(3級).webp` to the
file (measured 2026-10-02), so the builder leaves them literal. Escaping them to
`%28`/`%29` would be a different, unverified path, and `pnpm test:icons` pins the
literal form rather than "tidying" it.

Vite's DEV static layer is the outlier, not the reference: it leaves `%2B` encoded,
so the path misses and the SPA fallback answers `index.html` at **200** with a
`text/html` content type. That is the trap `vite.config.ts` handles, with a dev-only
middleware that rewrites `%2B` back to `+` before the static middleware. App code
stays server-agnostic and the files keep their literal `+` on disk; only the URL
spelling is encoded.

Both traps share the failure mode worth remembering on this page: **the miss is
silent.** The manifest turns a current-data miss into a gate failure (`pnpm
test:icons` requires every shops/recipes art name to have an entry); a persisted
pin whose name the current data no longer carries still falls to the placeholder,
with no request. Vite's dev server and production still fail differently for a
URL that has gone stale: Vite answers the app's own HTML at 200, production 404s.

## Art coverage

The set can still lag the data for a persisted or custom name, so `ItemIcon`
ALWAYS renders a frame and swaps only the contents: the art, or a quiet dashed
placeholder box. A tile with art and one
without must keep the same height, or the grid's row alignment breaks — the same
invariant that made a conditional verdict row pull two tiles up 23px once. The grid
does not hide a violation: it lays its tiles out with `items-start`, so a tile is its
own content height and a conditional frame would simply make that tile shorter instead
of being stretched to look right. The fixed frame is what keeps the heights equal.

**Every name the app looks up has art.** 蜂蠟 and 砂紙 joined `shops.json` on
2026-10-21 and their files landed the same day, straight from the catalog source.
The 2026-11-25 艾明馬夏 import and the six refreshed merchants with new stock
added 94 names; their files landed from the same client extraction (128×128 WebP,
quality 85, method 6). The coverage gate now keeps that true: a data update that
adds a name without art fails `test:icons`, and the placeholder is only for a
persisted or custom name the current data no longer carries.

Counted over the names themselves: `items[].name` is fewer names than rows once an
option's `icon` override collapses rows onto a shared file (the quest-board scrolls
all use `任務卷軸`), the barter legs add the give/get names the loader composes from
cost and yield, and the breakdown adds every recipe result and component, with the
` ×N` suffix stripped as `parseItemQty` does. The coverage gate in `test:icons`
applies the same rule (`item.icon ?? item.name`, `CURRENCY_ART[currency]` for the
four art currencies, recipe keys and components) and reports 339 distinct art names
today; the directory's 348 files also hold spare art and overrides, so the two
counts are not the same set.

One lookup is not an item name at all: `public/items/金幣.webp` is the
coin a gold PRICE is drawn with (`Cost` in `src/components/shop/Cost.tsx`). It lives
here because that is where the currency art does — 喵幣 and 愛心幣 are looked up by
their own names, while gold's currency token is `gold`, so its file is the single
lookup `Cost` maps by hand. Named after the coin (金幣) rather than the token so the
currency files read as one set.

Two coverage facts matter: only names in `shops.json` reach a tile, and
a name inside barter deal text renders as plain text, so a gap there has no visible
placeholder until a trade line gains art.

The three `(3級)` blueprints were the leftover end of the raw-name trap above: the
data spells them with half-width parens like the nine that DO have files, so they
were simply absent rather than mismatched. They have files now.

The manifest is the build-time existence check: a name with no entry has no URL
and renders the CSS placeholder without a request. `onError` remains for a URL that
was valid when the map was built but no longer resolves (an old tab against a newer
deploy); `ArtImg` makes that failure terminal, so it cannot loop.

## The fallback rule

An art load that fails must be TERMINAL: render the designed fallback from
component state, never assign `src`. `ArtImg` (`src/components/ArtImg.tsx`) is
the shared shape (a failure latch keyed by `src`, and the fallback render
carries no handler at all); `NpcFace` and `ItemIcon` are the same idea
specialised to their own frames.

This is not a style preference. An `onError` that assigns `src` re-runs the
load when the fallback target is missing too, and that second failure re-enters
the same handler, so the pair loops for as long as the tab is open and the
network answers. Measured in Chromium on 2026-10-12 with the edge's RTT
simulated: 161 loads in 10s at 50ms and 64 in 10s at 150ms, from ONE `<img>`,
with no cap and nothing louder than the 404s in the console.

It cost the team its whole quota once. The WebP rename above deleted
`/npc/placeholder.png`, the exact URL `TaskRow`'s desktop portraits assigned
from `onError`; one image across the 13.5 hours between that deploy and the
pause is 300k-800k requests, and the Hobby plan's Edge Requests cap is 1M/month,
after which every project on the team is paused. `MaterialBreakdown` survived
only because it happened to guard the assignment. `TaskRow` did not, and the
guard is the kind of detail that drifts when the URL either side of it changes.

Two consequences for anything that touches art:

- **The fallback target must ship in the same deploy as the code that names
  it.** `public/npc/placeholder.png` stays as a compat shim for pre-rename
  clients; `/npc/placeholder.webp` is the one current code uses.
- **Renaming an art path poisons clients that are already rendered.** Keep the
  old path resolvable (a shim, or a redirect) instead of assuming every client
  reloads: the Service Worker hands an open tab new caches WITHOUT reloading
  it, so old code keeps running against the new tree.

Two more, about how the path itself is built:

- **One builder, one placeholder.** `src/lib/npcIcon.ts` owns `npcIconPath()`
  and `NPC_PLACEHOLDER_SRC`, the way `lib/itemIcon.ts` owns the item side and
  for the same reason. The mobile `TaskRow` portraits and `PinnedGroups`'s parent
  face hand-built `/npc/<name>.webp` until the content-hash change; both call the
  builder now. `test:fallbacks` R5 fails on any `/npc/`, `/items/` or `/art/`
  template literal outside the two builders, so the drift cannot come back.
- **A latched failure belongs to the URL, not the component.** `ArtImg` keys
  its latch by `src` so a reused element (the breakdown hover card renders one
  per trigger) still tries a healthy portrait, while the URL that failed is
  never retried.

`pnpm test:fallbacks` is the gate: it fails on ANY `src` assignment under
`src/`, `api/` or `workers/`, on an NPC `shops.json` names without a portrait,
on a hardcoded `/npc/` or `/items/` filename with no file, and on a missing (or
untracked) `placeholder.png` shim. The operational half of that incident, how it
was diagnosed from the provider's own metrics and the order to respond in, is
`docs/operations.md` §10.

### Caching: content-addressed art

Vercel's default for a non-hashed static file is `public, max-age=0,
must-revalidate`, so the BROWSER revalidates every render at the edge, and an
edge request is counted whether it answers 200 or 304. With this app's traffic
(roughly 10k pageviews a month, a few dozen art files per view) that default
alone walks the account toward the 1M cap. The plain `/items/` and `/npc/` paths
keep `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` for
already-open tabs; `/art/` carries `public, max-age=31536000, immutable`.

A `/art/` URL contains the content hash, so a changed file is a new URL: a
correction lands immediately, and a repeat render spends no request. The Service
Worker adds `CacheFirst` for `/art/` (and the exact `/npc/placeholder.webp`) with
`cacheableResponse: { statuses: [0, 200] }`, so a 404 or 5xx is not stored under a
permanent URL. `/npc/` keeps its `StaleWhileRevalidate` route for plain compat
pages. Art is still not in the precache (`webp` is outside `globPatterns`):
precaching would refetch the whole set on every deploy.

A stale hash (an open tab from an older deploy) is a filesystem miss. The
`vercel.json` rewrite serves the matching plain `/items/` or `/npc/` file, so the
tab gets the current art instead of a 404 under an immutable header. Vercel checks
the filesystem before rewrites, so a current hashed file is never shadowed.

## Adding an icon

Drop `<TW name>.webp` into `public/items/`, run `node scripts/art-manifest.mjs
--write` (or `pnpm dev`/`pnpm build`, which run it), and commit both the image and
`src/data/artManifest.generated.json`. `pnpm test:icons` fails if the manifest is
stale or a current data name has no art. Do not hand-edit the JSON or
`public/art/`.

When a name has no clean source at all, capture it in-game and turn that capture
into the file: `python scripts/clean-item-icon.py <capture.png>` writes
`public/items/<capture name>.webp`, stripping the rarity glow/backdrop behind the
item and the stack count printed over its corner, then feathering and scaling to
128. Name the capture after the item, since its filename is the lookup. It is
optional dev tooling like `scripts/crop-npc.py` — not part of the build or any
gate — and needs Pillow, numpy, scipy and opencv-python. `--out` overrides the
destination, and `--number-x/--number-y` move the count's search box if a capture
places it elsewhere: the gold coin's capture prints its amount (`476.5萬`) across
the bottom CENTRE, not the lower right, so it needed `--number-x 0.05` — the
default `0.34` left the leading digits behind.

A count that covers the item's whole lower arc also needs the script's ROUND path
(see its docstring). The default repair closes the bite the count left with the
item's convex hull; that hull is a straight chord when the count spans the item, so
a coin came out flat and ragged. If the outline the count did not touch is a circle
to sub-pixel accuracy, the script uses that circle as the silhouette and paints the
count's area from the item's own colours. The guard is strict — a tight fit AND the
circle must enclose the item — so the hexagonal token captures (喵幣, 愛心幣,
魔物討伐證明) stay on the hull path, and `--no-round` opts out.

An image model can also be used to repair a capture instead of masking it: hand it
the capture plus an edit instruction ("erase the amount, rebuild the coin's hidden
bottom edge"), and it returns a clean coin with the count gone. Two conditions make
that output drop straight into the script — the background must be TRANSPARENT or a
flat dark one (the script's backdrop rule strips exactly those; a mid-grey or
coloured backdrop would survive as part of the item), and the coin must not be
cropped at the edges. The script then does the flatten, crop, feather and 128px
WebP as usual. `金幣.webp` came this way.

Shared art is a data fact, not a lookup rule: an option whose art lives under
another name carries `"icon": "<that name>"` (resolved through `itemIconPath`,
so encoding stays centralized). Every 卷軸 row points at 任務卷軸 rather than
duplicating the paper file per name, and `pnpm test:shops` fails a scroll
without one plus an `icon` whose file is missing.

## Licensing

These are third-party game artwork (© NEXON Korea) used under fan-content
convention. If the rights holder objects, they will be removed — do not
redistribute them outside this project. The designed placeholder is what every
surface degrades to, which is why it is a real state rather than an afterthought.
