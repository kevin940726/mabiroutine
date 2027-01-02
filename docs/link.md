# MabiRoutine Link: the app-side feed

The desktop producer (`MabiRoutine Link`) reads the game listener and serves
tracker observations on `127.0.0.1`. This app is the consumer and the
only durable writer: it applies a row to its own store, and the existing sync
persists it.

The producer is not shipped with the app. A user installs it separately, turns
the experimental 即時連結 switch on, and opens the app; it auto-links to the
loopback producer. While the switch is on and the device has never received a
`hello`, the menu shows one `MabiRoutine Link` · 介紹與下載 row that opens
`/link` in a new tab; the download there fetches the worker's `beta` channel
(`/link/beta.zip`, replaced on every publish). The row retires after the first
connection. A pairing code exists on the wire for
`--require-code`, but the beta has no UI for it.

## Transport

The app starts the socket when the switch is turned on, and again on load when
it is already on. The probe is silent about failures: it never reports a
connection error and never starts the 1 s poller. The one exception is a socket
Chrome is holding open with no answer, which is how a permission prompt shows
up (below). When nothing answers it retries on a 2 s, 4 s, 8 s, 16 s, 32 s,
60 s ladder for the life of the tab, so a Link started after the browser, or
restarted mid-session, is picked up on its own. There is no connect or
disconnect control: the experimental toggle is the switch, it applies without a
reload, and turning it off stops the feed. Only a producer that answers moves
the status to 已連線.

The feature is off by default and behind 實驗性功能 (footer). With it on, the
menu shows one row (`即時連結` · 未連線 / 連線中 / 已連線 / 連線失敗 / 請允許本機網路權限 /
本機網路權限被拒 / 已暫停 / 資料未同步 / 部分未同步 / 即時 / 未更新), plus the download row
while this device has never seen a producer; there is no Link panel. A producer
that paused capture says so on `/health`, so the row reads 已暫停 while the
socket stays connected. A producer that failed closed says 資料未同步
(quarantined) or 部分未同步 (degraded), so a stale row is never shown as current.
A snapshot poller that took over after a socket drop keeps reading frames, so
the freshness words still describe them. Support evidence lives on the desktop
(Link's log,
and the tray menu once the desktop build is packaged) plus two browser-console
lines the app prints itself: one on connect naming the producer's version and
id, one on a refusal the producer cannot see (an unmatched character, a stale
bucket).

| route | method | what |
|---|---|---|
| `/link/1/snapshot` | GET | one snapshot document |
| `/link/1/health` | GET | producer id, version, mode, paused, `trust`, `trustReason`, `quarantinedRows`, `opcodeSource`, `pendingConns`, `gaps`, `lastFrameAt`, uptime, counts |
| `/link/1/stream` | GET | server-sent events, same objects as the socket |
| `/link/1/socket` | GET | WebSocket, `hello` then `snapshot` then `delta` |

`/health` carries the listener's sync trust, read from its `health.json`:

- `trust` is `trusted`, `degraded` or `quarantined`; `unknown` before the
  listener has written health, and `trustReason` names the cause
  (`schema-drift:<n>`, `shape-mismatch[:<protocol>]`,
  `unknown-opcodes-on-bundled-map`, `metadata-unsupported`).
- `quarantinedRows` lists the protocol names whose decoder is quarantined.
- `opcodeSource` is `pc-metadata` or `bundled-map`, so a report shows whether
  the table came from the installed game or the shipped fallback.

- Bind is `127.0.0.1:6278` by default (`MBRT` on a phone keypad).
- **Auto-link is the default.** A browser request with an allowed `Origin` needs
  no token. A request with no `Origin` (curl, CLI) still needs
  `?token=<32 hex>` (or `X-Link-Token`, or `Authorization: Bearer`).
- `Origin` must be this app's origin or a localhost origin. Anything else is
  refused before the WebSocket handshake. The Origin check is the browser gate.
- For a shared PC the producer can run with `--require-code`; every request then
  needs the token. The beta has no app UI for entering it, so auto-link is the
  supported mode and a code-mode producer stays a developer setup.
- The socket URL is `ws://127.0.0.1:6278/link/1/socket`, with an optional
  `?token=…` only in code mode.
- The producer sends `hello`, then `snapshot`, then `delta`. The client sends
  `{"type":"ping"}` every 20 s when idle; three missed pongs means reconnect.
- Chrome gates the socket with a Local Network Access prompt, which needs a user
  gesture. Enabling the switch is that gesture: the click starts the socket, so
  the prompt can appear. Once allowed, the permission is stored per origin and a
  later page load connects on its own. While the permission is unanswered or
  denied the socket stalls, so after 3 s the menu row says 請允許本機網路權限 (or
  本機網路權限被拒). Clicking the row retries, and a permission granted while the
  row is showing connects without another click. That row is the only control;
  the connection probe stays silent. A connected producer's `/health` is polled
  every 5 s for the pause state.

## Envelope

Every message is one JSON object:

```json
{
  "protocol": "mabiroutine.link/1",
  "type": "snapshot | delta | hello | pong | error",
  "seq": 42,
  "generated": "2026-11-09T12:04:00+08:00"
}
```

`seq` increases within one producer run. Ignore `seq <= last`; a gap
(`seq > last + 1`) forces a fresh snapshot. A snapshot reports the current
`seq` and does not advance it.

## Row

```json
{
  "task": "daily-dungeon",
  "character": { "gameId": 1001, "name": "角色A" },
  "value": 1,
  "kind": "done",
  "at": 1794209040.12,
  "op": 170497,
  "confidence": "proven",
  "finished": false,
  "changed": true
}
```

| field | meaning |
|---|---|
| `task` | an app task id, a shop/barter pin id, or an aux id |
| `character.gameId` | the in-game character id |
| `character.name` | the in-game name used for the local identity match |
| `value` | absolute value; the app clamps it to its own row |
| `kind` | `done`, `count`, or `remaining` |
| `at` | the frame's epoch seconds; the app buckets from this |
| `op` | opaque provenance id; never a lookup table in this repo |
| `confidence` | `proven` or `observed` |
| `finished` | `true` once the task is complete for good; the app hides that row. Optional, and a later message never unhides it |
| `changed` | `false` when the producer re-observed the same value; a new value or a turn-in reset is `true`. Optional on old producers, where the app treats it as `true` |

A row is addressed by `(task, character.gameId)`. Account tasks still carry the
observing character, but the app writes them to `accountValues` because its
task definition says so.

## First link

On the first snapshot the app learns the in-game character names:

- an exact name match binds silently;
- a character still named `角色 N` is renamed to the game name, progress or not,
  and the character being played takes it first;
- when every local name is still `角色 N`, missing game characters are created
  up to the six-character cap;
- a name the user typed is never overwritten, and an existing custom roster is
  not duplicated just because the names differ;
- one local and one game character bind even if the names differ, so a label
  like `Main` still receives the rows.

The binding is device-local (`match` in `mabiroutine:link`). A later in-game
rename does not rename the local character; the `gameId` keeps the binding.

## Active character

Snapshots and deltas carry `active: { gameId, at } | null`, the listener's last
appearing-character identity. When the `gameId` has a local match, the app makes
that character the active tab. An unmatched character does not switch the tab. A
character switch with no row change arrives as a delta with `rows: []`.

## Apply rules

1. **Identity is local.** Match `character.name` to exactly one app character.
   Persist `match[gameId] = cid` in device-local storage. No match or two
   matches leaves a character row unresolved; an account-scope row skips the
   match, because its character is provenance. Apply never creates a character;
   first-link adoption does.
2. **The app owns the bucket.** Compute the bucket from `at` with the app's own
   06:00 Taipei daily and Monday 06:00 weekly rule. A row from an older bucket
   is refused. A grouped parent's sub-counters carry over and are re-stamped.
3. **Monotonic per row.** Keep the last applied `at` per
   `(scope, owner, task, bucket)` and ignore anything not newer.
4. **A newer change beats a local edit; a repeat does not.** A tap records the
   device-local write time for that row and bucket. A row at or before that time
   is ignored. A row with `changed: false` whose value equals the last applied
   row is a repeat and does not overwrite the value; a new value, a turn-in that
   the producer marks `changed: true`, or a `finished` transition applies. A
   newer applying row clears the local write.
5. **Unknown is dropped.** An unresolved task or character is counted and
   printed to the browser console. Nothing is created from the feed.
6. **Market rows are offered.** A shop or barter id that is not pinned in the
   app is never written; it applies only once the user pins that deal from the
   merchant panel. With no Link panel there is no offer list to act on.
7. **Stale is explicit.** `lastFrameAt` older than 30 s shows 未更新 and a
   closed socket shows 連線失敗. Neither is rendered as current. Unmatched
   characters count into `unmatchedCount` in Link status, and `permission`,
   `quarantined`, or unmatched characters light the amber menu indicator.

### Special rows

- `barrier`: the wire value is **remaining**; the app stores **used**, so the
  tile can show `max - used`.
- `black-hole`: the app stores the weekly bank (0..7) and today's daily check.
  The wire sends the weekly **7-bank remaining** (2026-11-25 onward), today's
  remaining, and `black-hole-daily`. Compose the bank from the weekly value:
  `bank = clamp(7 - weeklyRemaining, 0, 7)`.
  A weekly value above 7 is a retired 14-scale total; the app ignores it, and
  the next 7-bank snapshot is read normally. A pre-update row can also carry
  0..7; the app does not decode `op`, so it cannot tell the two scales apart by
  value, and a stale producer keeps the row wrong until it sends the 7-bank
  scale.
  A zero weekly count stores bank 7 cleanly; the weekly balance only needs to
  reflect an observed weekly frame (`changed: true` or first reading).
  The today/daily inputs do not enter the bank; `black-hole-daily` drives the
  tile's `8 - bank - today` and `resolved / 14`. `black-hole-today` is aux
  telemetry, not a stored row.
  The composite is stamped from the weekly input alone, so a daily-only frame
  cannot carry last week's bank into a new week or block a newer weekly frame.
  The weekly input is stored even when `changed: false`, so its stamp advances.
  A frame that yields the same bank and is marked `changed: false` does not
  overwrite it; otherwise the guard on the composite key decides whether the
  bank is written.
- `parttime-active` is aux telemetry; the app's row is `parttime`.
- `tower`: the value is the attempts **used**. `finished` turns true at the
  150-floor cap and the app hides the row; nothing in the feed clears it.

## Device-local state

The token, `match`, local write times, watermarks, the black-hole weekly
input and `lastFrameAt` live in `localStorage` under `mabiroutine:link`. They
are **not** in the synced store: the token is private to the install, and
`cid` is a local random id. A separate `mabiroutine:link:seen` flag records
that this device received a producer's `hello`, which retires the download
row. It proves a connection, never a download. A blocked write keeps the flag
in memory for the session, so the row can return on the next load. Local write
entries are pruned to the live daily, weekly and weekend buckets on load, so a
daily entry ends at the next 06:00 and a weekly at Monday 06:00.

Local-write key: `account:{task}@{bucket}` or `{cid}:{task}@{bucket}`.
Watermark key: the same shape.

## Running it locally

The app reads the feed at `127.0.0.1:6278`, so the desktop service that serves
the listener's state has to run first. Start in this order:

1. the game, logged in
2. the capture listener that writes the tracker state file
3. the desktop service on port 6278
4. `pnpm dev` in this repo, then enable 即時連結 in 實驗性功能 at the footer

The menu row shows the phase: 即時 while frames are fresh, 未更新 after 30 s
without one (quiet is not disconnected), 未連線 when nothing is listening, and
請允許本機網路權限 / 本機網路權限被拒 when Chrome has not been allowed to reach the
local network (click the row to retry). Auto-link needs no code for a page
served from a localhost origin. The service's `--require-code` is out of scope
for this beta: the app has no pairing UI, so auto-link is the only supported
mode. Restarting the service is safe: the app reconnects and takes a fresh
snapshot.

## Ownership

The wire belongs to the producer: a row's meaning, value or cadence changes
there first, with a protocol version bump when an older app would read it wrong.
This file is the app-side contract. Apply, buckets, identity and the menu row are
ours. A producer change that needs new app behaviour arrives as a note naming
the commit, never as a silent change to the snapshot.

## The pages under /link

`/link` and `/link/battle` are another app, `workers/link-web`, forwarded by
`vercel.json`. To a browser they are this origin, so the tracker locks them:

- Everything below `/link/` gets `Content-Security-Policy: sandbox …` without
  `allow-same-origin`. Such a page has no origin: it cannot read the sync
  session in `localStorage`, and Link refuses its requests.
- `/link` gets a policy without any script. Its tracker sample works by CSS
  alone. Its sample fight is a page of its own, `/link/demo`, in a sandboxed
  frame: `frame-src` allows that one address. The frame loads from the Worker's
  address, because this origin refuses to be framed.
- The service worker never keeps them (`NetworkOnly`, `vite.config.ts`), and
  `public/sw-push.js` does not count their windows as the tracker.

`test:seo` checks the locks and the service worker rule, `test:reminders` the
windows. Measured on a preview: Vercel sends these headers on forwarded answers,
in place of the page's own policy, which the page therefore also carries as a tag.

## What the app must not do

- Write to the producer. The feed is read-only at this side.
- Create a tracker row or custom task from a wire id. Character creation is
  limited to first-link adoption, which renames a placeholder or fills an empty
  roster; apply itself creates nothing.
- Put the token, local writes or watermarks into the synced key space.
- Publish a producer opcode table. `op` is displayed as provenance, not decoded.
