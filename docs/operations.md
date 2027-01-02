# Operations — push lanes + purple schedule (LIVING DOC)

Status: everything below is LIVE in prod as of 2026-09-18. This is the one
file to update when operations change. Design rationale lives in
`docs/push-notifications.md`; day-by-day history lives in git history
(the `docs/ledger/` files were folded away 2026-09-18).

## 1. Services & URLs

- Worker: `https://mabiroutine-worker.kaihao.workers.dev` (`workers/mabiroutine-worker`, wrangler).
- App: `https://mabiroutine.vercel.app` (Vercel, deploys on push to `main`).
- MabiRoutine Link's pages: `https://mabiroutine-link-web.kaihao.workers.dev`
  (`workers/link-web`, `pnpm link:deploy`, R2 bucket `mabiroutine-link-records`),
  shown at `/link` and `/link/battle` of the app by the rewrites in
  `vercel.json`. Each page is one file, so a visit costs one Vercel request; the
  sample fight in `/link` comes from the Worker's address. A change to both the
  pages and `vercel.json` goes `link:deploy` first, then push.
  `SHARING` in its `wrangler.jsonc` turns uploads off. The Worker stops showing
  a share after 90 days; the bucket's own rule `expire-90-days` deletes it
  (`wrangler r2 bucket lifecycle list mabiroutine-link-records`), so a new bucket
  needs that rule too. To take the pages off the
  app's address, remove the two rewrites.

### Metered ceilings (the guard's memory: every cap the app can spend)

| Dependency | Ceiling today | Where it surfaces |
|---|---|---|
| Vercel edge requests (all 9 team projects share it) | 1M/month on Hobby, then the account pauses for ~30 days; Pro includes 10M then bills per million | Dashboard usage page; `vercel metrics` + Observability Plus are Pro-only |
| Vercel function invocations | 1M/month on Hobby (same pause) | Same |
| Cloudflare Worker requests (fanout, purple schedule, shared fights; static pages are free) | Workers Free stops at 100k requests/day | Cloudflare notifications + the Worker's metrics page |
| R2 storage (shared fights, Link downloads) | 10 GB free, then billed. One address may share 5 fights of at most 150 KB a minute; nothing caps the total | Cloudflare notifications; `SHARING` in `workers/link-web/wrangler.jsonc` turns uploads off |
| Turso rows read/written | 500M / 10M per month on free, then blocked (no overage) | Turso usage page |
| Push providers (one send per subscriber per fanout run) | provider rate limits | Worker logs; the hourly fanout is capped at 500 sends per run, the purple lane is paged per tick |

A cap that pauses is the backstop, not the fix: it converts a surprise into an
outage you were warned about. The fix for anything client-side is §7's device
budget, and for anything server-side it is a bounded loop in our own code.

### Capacity verdict: this app fits Hobby at its current scale

Measured over the eight clean days before the 2026-10-12 incident (Oct 3-10),
against Hobby's first-unit allowances:

| Cap | This app, measured | Hobby | Headroom |
|---|---|---|---|
| Edge requests | ~17.6k/day (14k-25k) | 1,000,000/month (~33k/day) | ~1.9x |
| Fast Data Transfer | ~139 MB/day | 100 GB/month | ~25x |
| Function invocations | ~4.8k/day | 1,000,000/month | ~7x |

Deploys are the other line item, and they are cheap since art moved to
content-addressed URLs: a deploy only fetches the changed art, and the one-time
first deploy with `/art/` adds about one day of art (~7-13k) across devices. The
last measured shell wave was ~150 requests across 24 online clients, where the
hour before the 1-day header was ~25,000. The other eight projects on the team
share the same budget and cost ~52k/month together.

So the app should run on Hobby comfortably, with the caveat that edge requests
are the cap that matters and the one to watch: the dashboard usage page shows the
same daily totals these numbers came from (`vercel metrics` is what produced them
here, and that endpoint is Pro-only). Two things would change the arithmetic
rather than fit inside it: traffic growing by a couple of times, or another
feature whose steady state is itself hundreds of thousands of requests a month. A
runaway client is no longer one of them, because §7's device budget bounds one
per device and §10 is the response if the daily total ramps anyway. Hobby also
carries a personal, non-commercial use policy, which is a separate question from
the cap and only matters if this app is ever monetized.

| Endpoint | Access | Contract |
|---|---|---|
| `GET /` | public | `{ok, worker}` health |
| `GET /purple-schedule` | public, CORS `*`, 60s cache | `{anchorMs, prevMs, nextMs, windows[], updatedAt, updatedBy, auto, confidence, sources[]}`; `nextMs` null = no correction, `prevMs` null = derive the row behind the anchor; `confidence: "hardcoded"` + `updatedAt: null` when KV is empty/corrupt |
| `GET /admin` | bearer (login form) | the editor page; `noindex`, `no-store` |
| `POST /admin/api/verify` | `{secret}` in body, once | `{ok}` / 401; 500 when `ADMIN_SECRET` unset |
| `GET /admin/api/state` | bearer | `{verified, candidates, overrides, history}` (`history` = the record log, oldest first; `null` when the stored value is unreadable, which is also when appends are skipped) |
| `POST /admin/api/publish` | bearer, `{anchorMs, prevMs?, nextMs?, windows[], discardPassed?}` | strict-gates the whole doc (400 on garbage; `prevMs` before and `nextMs` after `anchorMs`), 409 when it would drop a passed correction that the record does not cover (`discardPassed: true` is the explicit "it never happened" bypass), stamps `admin`, **locks auto**, and appends what it changed to `purple:history` (best-effort: a log fault is logged and skipped, the schedule write stands) |
| `POST /admin/api/promote` | bearer | resolves candidates through overrides, writes verified, keeps auto on |
| `POST /admin/api/auto` | bearer, `{auto: boolean}` | lock keeps values; resume re-resolves immediately |
| `POST /admin/api/overrides` | bearer, `{overrides[], tombstones[]}` full replacement | strict-gates both lists (400), re-resolves when unlocked |
| `GET /robots.txt` | public | disallows `/admin*` (belt-and-braces; the secret is the real gate) |
| `POST/DELETE /api/push/subscribe` | app origin (Vercel) | sub registry; lanes `hourly` / `purple`; idempotent delete, lane-scoped when `lane` given |

## 2. Cron schedule (UTC == Taipei minute, +8 fixed, no DST)

| Cron (UTC) | Taipei | Job | Healthy log line |
|---|---|---|---|
| `* * * * *` | every minute | barrier page inside :00-:02:30, then the purple ticket → fanout when a spawn is within 15 min | `barrier fanout … paged` / `fanned-out` / `past-cutoff` / `maintenance` / `no-subs`; `purple fanout … fanned-out` / `retry-pending` / `no-spawn` / `maintenance` / `fired-already` |
| `17 3,15 * * *` | 11:17 / 23:17 daily | Bahamut watcher → candidates → auto-apply | `purple watch … {"windows": N, "applied": bool}` |
| `*/30 * * * *` | :00 and :30 | mmd-tw public schedule → forward correction / record | `mmd sync … {"written": bool, "reason": …}` |

The hourly fanout sends one bounded page (`BARRIER_FANOUT_BATCH`, 40) per
invocation, driven from the **per-minute** cron: the account is on the Workers
free plan where the subrequest limit is **50 per invocation** (paid is 10,000),
so a 56-subscriber lane cannot fit in one run. The card is only useful before
`:02:30` (the confirmed :03:00 start minus 30 s), which gives **three usable
per-minute ticks** (`:00`, `:01`, `:02`; a tick at `:03:00` sits on the cutoff
and any delay makes it a clean miss), so one window covers `40 × 3 = 120`
subscribers. A 56-subscriber lane finishes in two ticks (44 then 19
subrequests). A slot-scoped `hourly:cursor` holds the last endpoint already
listed, so the next page is `endpoint > cursor` (keyset) rather than a row
offset: this page deletes dead rows, and an offset would point past the rows
that shifted down — the 2026-12-03 21:00 run skipped 12 of 43 live subscribers
exactly that way. The cursor resets each hour, and a done cursor makes later
ticks a no-op.

Both lanes share that tick's budget, so at most one pages: a barrier page owns
`:00` through `:02` while it still has pages, and the purple lane resumes after
it. Purple loses at most three of its ~15 lead ticks and its cursor is
untouched, so a card is delayed, never skipped.

The 2026-12-03 11:00 and 20:00 failures were the old single-run fanout sending
all 56 at once (~61 subrequests) and throwing before it could write its report,
so nobody got a card either hour. The old hourly cron (`0 * * * *`) is gone: one
tick per hour could not page the lane.

mmd's `GET /api/v1/abyss/schedule` (CORS `*`, `no-store`, no key, no query
parameters) is the only pre-spawn source. A `isPrediction:false` entry is an open
their probe confirmed: while it is still ahead it is written as `nextMs`; once it
has opened it becomes the record with the old one as `prevMs`. Predictions fill
`nextMs` only when no confirmed window is ahead. A locked doc (`auto:false`) is
never touched, a payload that fails the contract publishes nothing, and the last
good fetch is kept in `purple:mmd` for diagnosis. A rate limit answers 429 with
`Retry-After`; the next tick simply tries again.

**The correction expires.** The app steps a non-null `nextMs` by 36h15m forever
and never consults the record while it is set, so a correction that stopped being
refreshed would keep predicting from a day maintenance may have re-phased. The
worker stamps `confirmedAt` whenever mmd still confirms the value the feed
carries, and `expireMmdCorrection` clears `nextMs` once that stamp is older than
one cycle plus four hours (40h15m), handing the app back to the record lattice —
the answer it would have given with no source at all. The expiry runs in a
`finally`, so a failed fetch still ages the value. A correction written by hand
has no `confirmedAt` and is never aged by the worker.

Cron edits take ~15 min to propagate (CF-documented). Tail with
`pnpm wrangler tail --config workers/mabiroutine-worker/wrangler.jsonc`.

Both fanouts stand down inside a game-maintenance window (`isInMaintenance`
over the `purple:schedule` windows, the same half-open `[start, end)` list):
the purple tick and the `:00` barrier tick both return `maintenance` and send
nothing, and the first tick at or after `end` sends normally. The windows come
from the purple feed because maintenance is the game's, not one lane's — a card
sent while the servers are down names an event that cannot happen.

### Experiment 2026-10-02: barrier tick at :59 (worker only, reverted 2026-10-03)

Platform delivers the `:00` tick at :00:58 (`at` stamps `20:00:58Z` hourly and
`19:59:58Z` on the per-minute tick; fanout wall 2.5s for 20 subs), so server
cards land :01 on every device. Hypothesis: the ~58s phase is constant across
minutes → firing at :59 lands completion ≈:00:00 and arrival ≈:00:0x. Scope is
worker cron + dispatch only; the local open-app timer still fires :00:00.x.
Costs accepted for the experiment: the roster snapshot reads ~60s earlier (a
completion at :59:30 still nags) and the fire precedes the :00 soft ping
(arrival still pairs with it). The staleness guard is carved out for the last
minute before the hour — without it every `:59` tick would skip as
past-cutoff and send nothing.
Verify: next ticks' `barrier fanout <at>` stamps + `reason` fields + device
arrival times.
Decide after 2–3 ticks: arrival :00:0x → keep; :59:xx → revert.
Revert: `59 * * * *` → `0 * * * *` in `wrangler.jsonc` + `src/index.ts`
dispatch, one `worker:deploy` (cron propagation ~15 min).

Outcome 2026-10-03: FALSIFIED — the ~58s phase is per-cron, not constant.
The `:59` tick stamped `scheduledTime 1791032351` (20:59:11 Taipei, not
:59:00) and fired 20:59:17 Taipei (+6s, wall 2.5s), so cards land ≈:59:20,
~40s early and no longer paired with the :00 soft ping. Reverted at the time to
`0 * * * *` (cron + dispatch + guard carve-out all back); server cards land
:01 again until a better approach turns up. That hourly cron was itself removed
on 2026-12-03, when the fanout moved to the per-minute paging tick.

## 2a. Stale subscriptions

A row leaves `push_subscriptions` in four ways: bell-off (`DELETE
/api/push/subscribe`), a push that answers **404/410**, key material that cannot
decode (a leftover from an old key pair — pruned on sight, since no send can
ever succeed), and the stale prune below.

**`last_sent_at` is current:** any 2xx from a push service stamps it. The hourly
lane counted only `201` until 2026-12-03; that is fixed (200/201/202 all count),
but it was **not** the cause of the stale rows below.

**Open, unexplained (2026-12-03):** 12 rows (all `web.push.apple.com`) read
2026-10-21 or NULL for six weeks, and the obvious suspect — the 201-only count
hiding a 200 — was disproved by the 22:00 run: the worker live at that moment
still used `status === 201`, and all 15 Apple rows stamped, so Apple answers
201. What the data does say: the 7 oldest share the exact timestamp
2026-10-21 05:00, i.e. the last fanout that completed for them, and the lane held
only ~17 rows then, so a subrequest overflow cannot explain it either. Every row
in the lane is stamped as of 2026-12-03 22:00. If it recurs, the `push status
<lane>: <code>x<count>` log line is the first thing to read; do not assume the
201-only history caused it.

**The prune (2026-12-03, `pruneStaleSubscriptions`).** A row is deleted when
both hold: nothing has been sent to it for **30 days** (`COALESCE(last_sent_at,
created_at)`), and it cannot act on a card any more. The second half is the
part that matters, and it differs by row type:

| row | liveness signal | why |
|---|---|---|
| linked (`link_session` set) | the session's `updated_at` | game state is bucketed by week, so an active player rewrites it weekly. Months of silence means they stopped playing |
| unlinked | our own last delivery, else `created_at` | there is no game state to read, so our send history is the only evidence |

`last_sent_at` **alone is not a staleness signal**, because two healthy states
freeze it:

| state | what happens | `last_sent_at` |
|---|---|---|
| silenced | every character's `barrier` is done, so no card is sent | never moves |
| page tail | the lane outran its window (past 120) | never moves that hour |

A linked row that is silenced but on a recently-updated session is therefore
kept: that subscriber is caught up, not gone. Measured 2026-12-03: a plain
`last_sent_at < 30d` cutoff would have deleted 8 rows, two of them users who had
opened the app that same day. The session-aware rule keeps those and prunes 5.

The prune runs only on a finished lane (the last page of the hourly window, or
the end of a purple spawn) and only after the cursor is written, so it can never
shift the keyset under an in-flight page or re-send one.

## 3. KV inventory (`PURPLE`, id `2c35b0732c9a4ebd8d3088824fdc9401`)| Key | Shape | Writer |
|---|---|---|
| `purple:schedule` | `{anchorMs, prevMs, nextMs, windows[{startMs,endMs}], updatedAt, updatedBy, auto}` | watcher (auto, `updatedBy: "watcher"`), admin publish/promote/resume (`"admin"`), dashboard hand-edit |
| `purple:candidates` | `{windows[], observedAt, sources[]}` | watcher only, every run |
| `purple:overrides` | `{overrides[], tombstones[], updatedAt, updatedBy}` | `/admin` overrides save only |
| `purple:last-fire` | `{spawnMs}` | purple fanout (stamped when a run finishes the lane) |
| `purple:history` | `{entries: [{kind: "anchor" \| "next" \| "forget", at, prev?, logged}]}`, each time Taipei ISO with seconds (`2026-10-20T15:10:09+08:00`) | `/admin/api/publish` only, append-only, last 500 kept. `at` is the spawn/correction the entry is about, `logged` when the publish landed (a late record is visible). Appends only when the previous doc was readable (no baseline, no entry), a stored value that is not a log is never overwritten (append skipped; `state` shows `history: null`), and unreadable entries are dropped on read. The record log: the schedule doc keeps two points and overwrites them, this keeps the sequence. Nothing in the app or the feed reads it; `GET /admin/api/state` serves it and the skill's `history [n]` prints it (oldest first) |
| `purple:fanout` | `{spawnMs, after, done}` | purple fanout paging cursor, also its fire-once guard. `after` is the last endpoint listed, so the next page is keyset and a prune cannot skip the tail. The free plan caps subrequests at 50, so one page (~30 sends) goes per tick; a page that throws on read, or whose every send fails transiently (zero delivered, zero dead), is retried the next tick; a page that made progress advances and is never resent |

Resolve rule (one path, three triggers): candidates base → same-`startMs`
override replaces → unmatched overrides append → tombstoned starts vanish →
normalize. Anchor, `prevMs` and `nextMs` are always manual (the watcher carries
them through untouched). Empty candidates never wipe verified;
past-and-unobserved override records expire on resolve. Absent `auto` reads
as auto-on.

Seed shape (values change; build numbers with `taipeiWall`, never by hand):

```json
{
  "anchorMs": 1789538880000,
  "prevMs": null,
  "nextMs": null,
  "windows": [{ "startMs": 1790114400000, "endMs": 1790123400000 }],
  "updatedAt": 1758240000000,
  "updatedBy": "seed",
  "auto": true
}
```

## 4. Secrets (all `wrangler secret put`, never committed, never in Vercel)

`VAPID_JWK` (fanout sender) · `VAPID_SUBJECT` (push contact) ·
`TURSO_DB_URL` / `TURSO_AUTH_TOKEN` (fanout reads; full-access, Turso issues
no read-only tokens) · `ADMIN_SECRET` (admin login; browser keeps it in
`sessionStorage`) · `VERCEL_ACCOUNT_WEBHOOK_SECRET` + `VERCEL_ALERTS_WEBHOOK_SECRET`
+ `DISCORD_WEBHOOK_URL` (§11 relay: the two Vercel webhook secrets, which differ
per webhook type, and the Discord channel URL) · `EMAIL_FORWARD_TO` (optional,
§11: an address that also receives a copy of routed mail; must be verified in
Email Routing). Rotate by re-put + re-login (VAPID rotation needs all devices to
resubscribe); the relay trio rotates platform-side first, see §11.

## 5. Deploy & verify runbook

Worker (code + worker behavior ship here, independent of app pushes):

```powershell
pnpm worker:deploy
curl.exe https://mabiroutine-worker.kaihao.workers.dev/purple-schedule   # confidence?
curl.exe https://mabiroutine-worker.kaihao.workers.dev/admin -o NUL -w "%{http_code}"  # 200 = HTML shell
curl.exe -X POST https://mabiroutine-worker.kaihao.workers.dev/admin/api/verify -H "Content-Type: application/json" -d '{"secret":"wrong"}'  # 401 = armed (500 = secret unset)
pnpm wrangler kv key list --config workers/mabiroutine-worker/wrangler.jsonc --namespace-id 2c35b0732c9a4ebd8d3088824fdc9401
```

App ships on push to `main` (Vercel). After a client deploy: hard-reload any
stale tab (else the old bundle POSTs `lane: "hourly"`), re-tap the bell, and
confirm the row in Turso (`push_subscriptions` — query via dashboard or the
`/v2/pipeline` API with `TURSO_DB_URL`/`TOKEN` from `.env.local`).

Bell re-tap signature (server lane): the soft-ask names App-closed delivery
plus server-data deletion (hourly adds the linkage disclosure; purple states
no linkage). First purple card lands in the first 1-min tick inside the
lead window, so 14–15 min before spawn — e.g. under the old 15-min tick,
spawn 14:38 → card 14:30 reading 預計 8 分鐘後出現.

### 5.1 Link distribution (`LINK`, private R2)

MabiRoutine Link is link-distributed from this worker, not from the app repo and
not from a public release asset. The packs carry decoded game tables, so the
bucket is private and the worker is the only door.

| item | value |
|---|---|
| bucket | `mabiroutine-link` (private; no public URL, no custom domain) |
| binding | `LINK` in `workers/mabiroutine-worker/wrangler.jsonc` |
| manifest | `/link/manifest.json`, `Cache-Control: no-store` |
| packs | `/link/packs/<sha256>.zip`, `Cache-Control: public, max-age=31536000, immutable` |
| seed | `/link/seed/<sha256>.zip`, same immutable headers; the first install, link-only |
| unknown | anything else under `/link` is 404; `/robots.txt` disallows `/link` |
| auth | none: the link is the gate. The Ed25519 signature, not a token, is what stops a compromised bucket becoming code execution |
| signing key | `%USERPROFILE%\.mabiroutine\link-signing.pem`, outside both repos, backed up offline by the owner |
| public key | `43yuOsyYm2fxlhiL+B8mOHzK28gDETZ+wCiG16IxoL8=` (base64 raw Ed25519, pinned in the client) |

Publish from the private repo after `packaging/build.py` has produced
`dist/packs/latest.json`:

```powershell
python packaging/publish.py --revision 1 --notes "First beta with the overlay." `
  --seed ..\mabiroutine-private\dist\MabiRoutineLink-0.1.0-<commit>.zip
```

It builds unless `--skip-build`, signs, uploads the two content-addressed packs
and the seed first and `manifest.json` last, then reads every URL back. An
interrupted upload leaves the old manifest in place, so no client can see a pack
that is not there. The seed is uploaded only when `--seed` is given; its URL is
the one a new tester opens:

Rollback is a **new revision** whose `packs` point at the previous good hashes;
lowering `revision` does nothing because clients only move forward. `yanked: true`
in the manifest stops clients that have not updated yet; a client already on the
bad build restores its `.old` folder.

R2 must be enabled on the Cloudflare account before the first upload. If
`wrangler r2 bucket list` says `Please enable R2 through the Cloudflare Dashboard
(10042)`, enable it in the dashboard, then:

```powershell
node node_modules/wrangler/bin/wrangler.js r2 bucket create mabiroutine-link
pnpm worker:deploy
curl.exe -sI https://mabiroutine-worker.kaihao.workers.dev/link/manifest.json
```

The deploy is required **before** the first publish so a propagated manifest has
a route to answer it.

## 6. Admin workflows (`/admin`, helpers welcome — the page teaches itself)

1. **Verify**: open each candidate against the Bahamut search page (date,
   AM/PM, minutes) + newest replies for 延長; routine is Wednesday ~06:00.
2. **Fix one window / add / ignore**: candidate 修正/忽略 stages into
   手動覆寫 → 儲存覆寫. Routine case, no freeze.
3. **Accept all**: 採用候選 (keeps auto on).
4. **Rewrite everything**: the flap under 已發佈 (locks auto; resume to undo).
5. **Correct the next spawn**: 下次出沒 in the flap, or the skill's `next <t>`.
   The record (錨點) must not move for this: a correction swaps only the next
   spawn and everything after it, and the timetable's 過去 rows stay exactly
   as they were (2026-10-14 rule). A correction that already passed and is not
   yet in the record is refused (409), naming the spawn to record first; record
   it, then retry. If the passed correction never happened, drop it explicitly
   with the skill's `forget <stored time>` (or the flap's 放棄 checkbox) instead
   of recording a false spawn. A correction needs the matching deploys
   (`nextMs`/`prevMs` are new): a pre-field client ignores them, and the
   pre-field worker parses them away on publish and on every resolve, so an
   early publish is erased while the CLI reports success. Publish corrections
   only once both deploys are live.
6. **Record an observed spawn**: 錨點 = the last spawn you actually saw.
   前一筆 fills itself from the latest known spawn before the new anchor; set
   it explicitly when the current doc's phase is already known wrong (it is the
   slot that keeps the row behind the anchor exact across a seam). Publish — no
   code push, all devices follow. This is the only input that moves the past
   (the past is the record's backward ray, so a doc whose record is stale shows
   that stale past until you record the newer one).
7. **Maintenance windows** are suppression-only, and a window re-phases the
   cycle (2026-12-03): the grid holds only between windows, so the first spawn
   after one will not match the previous `+ 36h15m` and must be corrected
   (`next`) or recorded from a witnessed spawn (錨點 + 發佈, then 回復自動更新).
   The window is not an amount to shift by. While the game is inside one they
   stand cards down. Use 忽略 to drop a window from suppression, 修正 to change
   its bounds.

Rules of thumb on the page: unsure → don't publish. A window that is too wide
suppresses a card that would have landed; one too narrow sends a card while the
game is down, so err short and exclude a window you are unsure of. The anchor
(record) and the 下次 correction are the only inputs that move spawns, and the
anchor is the only one that moves the past.

Scriptable: the same edits are wrapped for agents in the `purple-schedule`
skill (`skills/purple-schedule/`, invoked as `/purple-fix`): `state`, `history`
and `predict` are read-only, `no-shift` / `shift-amount` / `anchor` / `next` write. It reads
`MABI_ADMIN_SECRET` from the process environment and prints the new state and
predictions. Supply it by exporting it, or keep the conventional local copy at
`.env.admin.local` (repo root, gitignored via `.env*`) and load it with
`node --env-file=.env.admin.local …`. Never pass it as an argument (shell
history) and never commit it. Do not use the root `.env.local`: `vercel env
pull` regenerates that file and would wipe the value.

## 7. Client behavior contracts (for debugging reports)

- Feed chain: live fetch > localStorage cache > hardcoded; `__mabiPurpleFeed()`
  reports `{source, updatedAt, fetchedAtMs}` in DevTools,
  `__mabiPurpleRefresh()` forces one round.
- Feed refresh: `refreshPurpleFeedThrottled` (one in flight, 60s minimum gap)
  runs at boot, every 30 min, on foreground return, on reconnect, and when the
  timetable popover opens (an open table is corrected once if the feed
  changed, then stays frozen). A no-change response notifies nobody.
- Visibility split (both lanes): visible tab → local card (SW suppresses
  server); hidden/closed → server card (page skips). Same collapse tag per
  lane, `renotify`, no stacking by design.
- Bell state (both lanes) reports what will actually fire: on = (endpoint
  claim present, or a local-only lane on a device that cannot push) AND
  `Notification.permission === "granted"`. The endpoint map
  (`mabiroutine:push-subs`) is a device-local claim, reconciled against the
  live `PushSubscription` on bell mount — a dead sub clears the claim and the
  bell turns off (the local lane is armed on every subscribe, so it must not
  mask a broken server lane). The bell re-reads on a Permissions API change; a
  revoked permission reads off, and tapping opens guidance that also offers
  取消訂閱 (the only remaining way to delete the row while permission is
  denied). A sync pull or an old backup that lacks the lane cannot clear it,
  and on load `healClaimedReminderLanes` re-arms a claimed lane whose local
  entry is missing (the 2026-10-07 wipe). Residual: a stale pre-lane tab's
  lane-less DELETE drops the server row while the claim lives — the local lane
  is re-armed but closed-app delivery needs a re-tap (no client-side row
  lookup).
- Flag-off disarms both halves on both flags (server row DELETE + device
  unsubscribe + local entry clear); re-enabling starts clean, one bell tap.
- Subscribe writes one row per `(endpoint, lane)` (Turso migration v4) —
  two lanes on one device coexist; lane-less DELETE clears every row for the
  endpoint (legacy full-unsubscribe; a stale pre-lane tab can do this, and it
  self-heals via reconcile + re-tap).
- Deep-link: server cards carry top-level `task` (`barrier` / `purple-hole`)
  + `chars`; tap focuses/flashes via URL params or the postMessage channel.
- Device request budget (`public/sw-budget.js`, `scripts/inline-sw.mjs`,
  `pnpm test:budget`): the Service Worker is the only place that sees every
  same-origin request the page makes, so it counts them per device and, past a
  tier, stops spending requests instead of the user's patience. The build
  inlines the guard at the top of the generated worker, ahead of the workbox
  runtime and the first `registerRoute`, and fails if that order breaks. Tiers: 400 requests/minute, 4,000 per 30 minutes,
  6,000 per 6 hours. Past a tier, and for 5 minutes after the last trip, every
  same-origin class gets a real or a retryable answer instead of a request:
  `/api/` as 429 (the state the sync layer already renders), navigations from
  the navigation preload or the `pages` cache and only then the network, images
  from cache else a transparent pixel, and everything else (scripted fetches,
  which have no `destination`, plus fonts, chunks and any future class) from
  cache else a 503 with `Retry-After`. The one class allowed to reach the
  network while over budget is an uncached navigation, because a blank first
  load is worse than a request and the pages cache makes that case
  self-limiting. Cross-origin is never touched, and until a tier is crossed the
  script never intercepts anything, so the Workbox routes behave exactly as they
  do without it. Read a device: `__mabiBudget()` (its trips, including the path
  that crossed) and `__mabiBudgetAsk()` (live counters and the tiers). Trips are
  local-only and silent to the user: a tripped device still works, though an
  uncached chunk refused with 503 can break a load until the trip clears.
- The prevention claim is Chromium-specific, and worth keeping honest: a fetch
  event answered by one listener is not handed to later listeners at all, which
  is why the Workbox routes neither fetch nor throw on a claimed request
  (measured: 8 requests past a tier of 5 cost exactly 5 network hits, and a
  cached portrait was served at 0). The spec instead dispatches later listeners
  and throws `InvalidStateError` on a second `respondWith`, so on an engine that
  follows the spec a matching route's strategy could still spend one backfill per
  blocked request. Owning those caches in the guard instead of in Workbox routes
  is the fix if that ever shows up.
- The tiers are generous on purpose, about 10x a heavy real session, and they
  exist to catch a loop at the incident's rate (16 req/s trips the 1-minute tier
  in ~25 seconds), not to throttle browsing. Tighten them only after a week of
  `__mabiBudgetAsk()` readings; they are calibratable at runtime through the
  worker's `mabi-budget-config` message, which is also how the browser proof
  drives them. The 1-minute tier is exact (raw timestamps, bounded by the tier
  itself); the 30-minute and 6-hour tiers are per-minute buckets, so a
  multi-hour storm cannot grow the worker's memory the way one timestamp per
  request would, at the cost of up to a minute of over-count at their edge.
- Counted network funnel and the four sanctioned request sites: every network
  call under `src/` goes through one of four places, and `pnpm test:budget`
  fails a call made anywhere else. `sync/api.ts` owns `/api/session` (per-kind
  counters, read with `__mabiSyncStats()`); `src/lib/net.ts` owns the push
  registry (per-day counters, read with `__mabiNet()`); `purpleHole.ts` keeps
  its own `/purple-schedule` fetch, because that module is shared with the
  Cloudflare Worker (the fanout imports its pure schedule math by relative path)
  and must therefore stay free of ALIASED runtime imports, and its request is
  bounded anyway (60s minimum gap, one in flight); and `src/link/client.ts`
  polls the desktop producer at `127.0.0.1:6278`, which the Worker budget never
  sees (a cross-origin request is not intercepted by the SW) and which must not
  read as server demand. That poll starts only after a socket that once
  connected drops, runs at 1 s while the tab is visible, and exists only while
  the experimental switch is on. The funnel is a passthrough by contract: it
  counts, and it must not add retries, timeouts or cache policy, because its
  callers are best-effort and their failure semantics are their own. Bounding
  demand is the device budget; this makes demand legible.
- Shared modules the Worker imports must stay resolvable in wrangler: relative
  imports only for runtime values (`@/...` fails to resolve there; `import type`
  is fine because it is stripped first), and no DOM-only dependency.
  `pnpm test:worker` bundles the Worker so that mistake fails in the gate rather
  than at deploy time; it was learned the hard way on 2026-10-12.

## 8. Known gaps & todos (the only open items)

- [ ] First server purple card — confirm body + closed-app delivery (first
  window after launch; check `purple:last-fire` + `last_sent_at`).
- [ ] Freshness label (`預測更新於 …`) in the purple popover — `updatedAt`
  already travels on the feed; UI not built.
- [ ] Feed-refresh edge (accepted low-priority 2026-09-30, kept as-is):
  `refreshPurpleFeedThrottled` stamps the attempt at its start, including
  failures, so an `online` recovery (or a popover open) within 60s of a failed
  fetch is skipped and the timetable stays stale until the next 30-min tick.
  Fix if it ever bites: call `refreshPurpleFeedThrottled(0)` on connectivity
  transitions + popover open, or don't count failures toward the gap. Same
  call never rejects, so `__mabiPurpleRefresh()` cannot distinguish
  "unchanged" from "failed".
- [ ] Phase-3C crowd reports — needs frequent drift AND an active reporter
  base plus a privacy review. Not this year on current information.
- [ ] Device-budget coverage gaps, accepted with the guard (2026-10-12): a
  first-ever visit (no worker installed yet) and cross-origin requests are
  ungoverned; the rolling windows live in memory, so a loop that paces itself
  under every tier AND survives worker restarts is not caught; an uncached
  navigation is deliberately allowed through, which self-limits after one load
  once the `pages` cache holds the shell; and the zero-cost claim for a blocked
  request is Chromium-measured (see §7). Calibrate from `__mabiBudgetAsk()`
  after a week. If a ceiling ever matters again, the next step is a Cloudflare
  Worker in front of the domain, where every request (assets included, attacker
  traffic included) passes our own code.
- [ ] Barrier fanout cap has no rotation (2026-10-12, only reachable above 500
  hourly subscribers): `MAX_BARRIER_SENDS_PER_RUN` slices the first 500 rows of a
  query with no `ORDER BY`, so if the cap ever engages, the same prefix is served
  every run and the remainder never receives a card. Add rotation (or select by
  least-recently-sent) before that lane reaches the cap; `capped` in the cron log
  line is what would say it happened.
- [ ] Deliberately NOT built (2026-10-12), revisit only on evidence: a GLOBAL
  server-side budget on `/api/*`. The per-IP fixed-window limiter already bounds
  one client (10 creates/min, 60 reads/min) and the device budget bounds a
  runaway client before it ever reaches the API, so a global tier would mostly
  add a self-inflicted outage: one noisy fleet could trip it and lock out
  everybody for the window. Build it if a multi-IP flood ever appears, which is
  an edge problem (a Worker in front) rather than an API-code one.

## 9. History & rationale (read when revisiting a decision)

- Decisions and constraints: `docs/push-notifications.md` (push lanes, fanout,
  flags, matrix) + `docs/purple-hole.md` (feature decisions plus folded
  purple history: sources, cadence, gotchas, dropped options).
- Day-by-day work logs (2026-09-17/18 spikes, proofs, review rounds) lived in
  `docs/ledger/` until the 2026-09-18 fold deleted those files — full text
  recoverable from git history (e.g. `git log -- docs/ledger/server-push.md`).
  Nothing in code referenced them, so deletion changed no behavior.
- Incidents: §10 is the 2026-10-12 usage-drain write-up (recognition, the
  diagnosis commands, the response order, and the two facts that cost time).
  Its mechanism lives in `docs/item-icons.md` § The fallback rule; the guard it
  produced is §7.
- Notifications: §11 is how Vercel events reach Discord (the Worker relay) and
  why Vercel's own notification settings could not carry them.

## 10. When usage drains (the 2026-10-12 incident, and the runbook it left)

The mechanism is documented where the bug was (`docs/item-icons.md` § The
fallback rule: an `onError` that assigned `img.src` to a URL a deploy had
deleted). This section is the operational half: how it looked, how to diagnose a
repeat on either plan, and the order to respond in.

### What it looked like

From the provider's own numbers:

| Time (UTC) | Edge requests | What was happening |
|---|---|---|
| Oct 11 baseline | 12-25k/day (400-1,000/hour) | normal traffic |
| Oct 11 17:00 | 25,018 in the hour | a deploy: clients refetch the shell |
| Oct 11 21:00 | 3,847 | a loop ignites as overnight tabs wake |
| Oct 11 22:00 - Oct 12 06:00 | 265k-332k per HOUR, flat | nine hours of drain |
| Oct 12 06:58:29 | paused | Hobby's 1M/month cap: `softBlock: FAIR_USE_LIMITS_EXCEEDED`, `blockedDueToOverageType: "edgeRequest"` |
| Oct 12 07:00-12:30 | 28-50k/hour | the same tabs hammering 402s while the deployment was disabled |
| Oct 12 12:33 | fix deployed | the shim's 200 ended it: the next 5-minute bucket read 51, against 3,200-4,400 before |

2.81M requests against a 1M cap. One path named the culprit: `/npc/placeholder.png`
took 11,099 requests in a single 15-minute bucket. It was **not an attack**: Web
Analytics was flat and organic (171-527 visitors/day, TW/HK, no spike) and
pageviews stopped exactly at the block.

### Diagnosing a spike

- **On Pro**: `vercel metrics vercel.request.count --project mabiroutine --since 6h -g 5m --group-by request_path --json` is the fastest read, and is what named the path above. Add `--all` for the whole team. `vercel alerts` and `vercel firewall overview` exist but answer nothing until rules are configured.
- **On Hobby**: `vercel metrics` is `payment_required` (Observability Plus), `vercel usage` 404s, `vercel firewall overview` 402s, and runtime logs keep 1 hour instead of 1 day. Only the dashboard usage page and Web Analytics remain, which is why the incident took hours to reconstruct.
- Either way, compare against the yardstick: this app's normal is 400-1,000 requests/hour. 200k+/hour is a loop, not traffic. The team shares one budget across nine projects, but the other eight are dormant (~52k/month), so a spike is always `mabiroutine`. §1 carries the plan arithmetic behind that yardstick.

### Responding, in order

1. Name the path (`--group-by request_path`). One asset taking thousands of requests is a client loop.
2. **Ship the shim before the fix** when a deploy renamed or deleted a URL that live clients still reference: restoring the old path (e.g. `public/npc/placeholder.png`) ends a loop in tabs you cannot reload. The code fix alone never reaches an already-open tab.
3. Ship the fix and its gate in the same push (`test:fallbacks`, `test:budget`), changelog entry included, saying what the meter cost.
4. Only then decide the plan: upgrading lifts the block, waiting ~30 days lets the window roll off. Upgrading does NOT deploy work a blocked push parked (ours produced no deployment at all until the upgrade landed).
5. After the block lifts, deploy and verify by observation: the shim returns 200, `/art/` carries `max-age=31536000, immutable` (the plain `/items/` and `/npc/` compat paths still carry `max-age=86400`), a stale `/art/` hash still returns 200 through the rewrite, and the served `/sw.js` contains the budget guard ahead of its first route.
6. Watch the daily total, not hourly noise, and expect a deploy wave (25k requests in the hour before the art cache headers existed, far less now).

Two facts that cost time: the metrics pipeline lags a few minutes, so the newest
bucket can read 0 while the window is merely young; and a paused deployment
answers 402 to everything, including the shim, so a "still broken" check taken
during the pause proves nothing.

## 11. Notifications (what pings where)

Vercel's own notification settings reach the dashboard, email, push, and (spend
alerts only) SMS. Slack is its only chat integration, so Discord and Telegram
cannot be selected in the UI. The way around that is generic: Vercel will POST
any of its events to a URL we own, so `POST /hooks/vercel` on the Worker is a
short relay (Vercel → Worker → Discord).

- **Signature**: Vercel signs the raw body in `x-vercel-signature` (SHA1 HMAC
  with the webhook's secret). The route verifies it before anything else and
  answers 401 otherwise, so the public URL is useless without the secret.
- **Two streams, both configured in the Vercel dashboard**: Settings →
  **Webhooks** (account webhook; `deployment.succeeded`, `deployment.error`,
  `deployment.rollback`, …) and Settings → **Alerts** → Add Webhook (alert
  events; `alerts.triggered` carries usage anomalies, including the
  `edge_requests` metric that drained §10). The alert webhook is team-level;
  the account webhook caps at 20 per team.
- **Messages**: one short message per event (emoji, project, state or severity,
  commit or metric numbers, inspection link). Types with no formatter are
  skipped rather than guessed at, and the post disables mentions because commit
  messages are user content.
- **Failures**: a Discord error answers 502 on purpose. Vercel retries a
  non-2xx delivery, so a blip costs a retry instead of the event.
- **The email half, which works on any plan**: Vercel also emails its account
  address, and a Cloudflare zone with Email Routing already enabled can hand a
  copy to the same Discord channel with no Vercel feature involved. The zone,
  the alert address and the Worker URL are kept outside the repository (the
  Discord URL and the Worker URL already live in the local
  `.env.worker.local`), not in this document. Two switches, in this order: (1) Cloudflare, one Email
  Routing rule for the alert address → action **Send to a Worker** → this
  Worker (the `email()` handler posts the subject plus the links it finds in
  the body: no MIME library, RFC 2047 encoded subjects decoded, mentions
  disabled); (2) Gmail, a filter for `from:vercel.com` that forwards to the
  same address. Do them in that order: Gmail requires verifying the forwarding
  address once, and that verification mail reaches Discord (link and all) only
  if the rule and the deployed handler already exist. A literal address rule
  wins over the zone's catch-all, so the rest of the zone's mail is untouched.
  `EMAIL_FORWARD_TO` (optional, a verified Email Routing destination)
  additionally keeps a mailbox copy.

Secrets: `VERCEL_ACCOUNT_WEBHOOK_SECRET` and `VERCEL_ALERTS_WEBHOOK_SECRET` (each
shown once when its own Vercel-side webhook is created; they are different
secrets and the route accepts either, so one webhook can be wired before the
other) plus `DISCORD_WEBHOOK_URL` (Discord channel → Integrations → New
Webhook). Keep all three in the local, gitignored `.env.worker.local` and
install with
`pnpm wrangler secret put NAME --config workers/mabiroutine-worker/wrangler.jsonc`,
piping each value from that file; never as an argument. The same file also
carries `WORKER_URL` and the alert address used by the smoke test below, which
is what keeps this document free of the deployment's own names. Rotation is
platform-side first (Vercel regenerates the secret, or Discord a fresh URL),
then a re-put. Nothing in the repo changes.

**Plan requirement (read before the Hobby downgrade)**: the relay is ours and
plan-agnostic, but both webhook feeds are Pro features — account webhooks are
"available on Enterprise and Pro plans", and alert rules with their webhooks
are "available on Enterprise and Pro plans with Observability Plus". On Hobby
the webhook feeds sit idle, and the email half above is the replacement: deploy
failures and usage warnings reach Discord through Gmail + Email Routing
instead. A second, narrower fallback for deploy failures is a cron on this
Worker polling `GET /v6/deployments` with a token (the deployments endpoints are
not among the gated ones). What Hobby still cannot replace is the pre-pause
warning: `vercel metrics` (the §10 diagnosis command) is `payment_required`
there, so the §7 device budget and the dashboard are what bound a runaway.

To prove the wiring end to end without waiting for a real event, sign a sample
body and post it (the secret is read from the local file, never printed):

```powershell
node --env-file=.env.worker.local -e "const c=require('crypto');const b=JSON.stringify({type:'deployment.succeeded',payload:{target:'production',deployment:{name:'smoke-test',meta:{githubCommitSha:'0000000',githubCommitMessage:'relay smoke test'}}}});fetch(process.env.WORKER_URL.replace(/\/+$/,'')+'/hooks/vercel',{method:'POST',headers:{'content-type':'application/json','x-vercel-signature':c.createHmac('sha1',process.env.VERCEL_ACCOUNT_WEBHOOK_SECRET).update(b).digest('hex')},body:b}).then(r=>console.log(r.status))"
```

A 200 means Discord accepted it and the channel shows the message; 401 means the
secret differs; 503 means a secret is unset. Either webhook secret is accepted
(the command above signs with the account one). `pnpm test:worker` covers the
same contract offline, including the rejections.

## 12. Anonymous telemetry & cohort insights (`TELEMETRY` Analytics Engine + Turso)

Usage insights run entirely within the free tier without adding Vercel Edge Requests or KV writes:

- **Worker ingestion (`POST /telemetry`, `mabiroutine_telemetry` dataset):** Accepts strictly validated, <= 4 KB anonymous JSON summaries (`app: "web" | "link"`, version, boolean/integer feature flags, overlay OCR/icon counter totals, and the bag card diagnosis below — zero character names, account IDs, or tokens). Returns `204` with CORS.
- **Web beacon ([src/lib/telemetry.ts](file:///C:/Users/User/work/mabiroutine/src/lib/telemetry.ts)):** Sends via `navigator.sendBeacon` on `visibilitychange === "hidden"`, throttled to once every 6 hours, opt-out via `localStorage["mabiroutine:telemetry"] = "off"`.
- **Desktop Link & passive `/link/*` counters:** Link batches overlay `metrics.json` counters every 6 hours and on shutdown (toggleable in the tray via `匿名使用統計`), and public `/link/manifest.json?rev=<n>` checks passively record a WAE data point.
- **Bag card diagnosis (`ev: "overlay_diag"`, Link 0.2.5+):** Says why the card does or does not work, so a tester need not copy a log. Codes and counts only: overlay state, OCR tag, capture route (`window` / `screen`), last capture error and Windows' code for it (`pwErr` 5 is access denied, a game run as administrator), last refused panel, client size, and panels / reads / cards seen. Link 0.2.8 adds how the last login's bag went (`bag`: `ok`, `no-anchor:<bytes>`, `no-layout:<bytes>`, `error-<type>`, `held` for a login from before Link started), how many characters have one (`bags`), and whether packets are being captured (`engine`: `ok`, `partial:<reason>`, `down:<reason>`). The worker refuses any value with a space, slash or CJK character, so a path or an item name cannot pass. Sent when the answer changes, at most once in 5 minutes and 40 times a day, under the same opt-out. `id` is a random 8-digit install id, also printed in 複製問題報告.
- **Read-only reporting CLI:** `node --env-file=.env.telemetry.local scripts/telemetry-report.mjs [days] [install id]` queries WAE SQL (`CF_ACCOUNT_ID`, `CF_API_TOKEN`), and with an install id prints only that install's bag card history; `TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... node scripts/db-insights.mjs` runs `SELECT`-only recency/cohort queries against Turso.
