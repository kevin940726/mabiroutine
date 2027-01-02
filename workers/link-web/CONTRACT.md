# Formats

Fights stay on people's disks and links stay in their chats, and both outlive any version of this page. So these formats only ever grow: a new field may be added and is ignored by who does not
know it; a field that changes its meaning, or goes, needs a new version number, and the page keeps reading every older one. `test/fixtures/` holds one of each version, never written again.

`battle/share.ts` is the only code that builds a shared fight or accepts any fight. `battle/core.ts` turns it into numbers.

## A fight

Two objects, a summary (`head`) and the data (`body`). Everything that is a list of events is stored as columns of equal length.

| `head` | |
|---|---|
| `v` | 1 |
| `seconds` | length, from the first hit to the last |
| `target` | `id`, `name`, `max` HP (0: unknown), `first` and `last`: the part of its HP seen first and last, *null* when never seen; `pack`: how many, when it was a group, else 0 |
| `class` | the player's own; *null* when unknown |
| `damage`, `dps`, `share` | the player's own; *null* when it would not be honest to say |
| `total` | of everybody |
| `incomplete` | true: some damage was never received |
| `party` | number of people; 0 or *null* without a party |
| `limit` | seconds of a timed test, else 0 |
| `complete` | the test ran to its limit, or the target was seen from full HP to none |

| `body` | |
|---|---|
| `people` | `class` (may be *null*), `me`, `name` (may be missing or *null*) |
| `targets` | `id`, `name`, `max`, `boss`, `object` (a dummy or a thing). The first is the one the fight is named after |
| `skills`, `monsters` | number to name |
| `kinds` | the different sets of flags that hits had, see `core.ts` |
| `hits` | `t`, `who` (-1: nobody can be named), `target`, `skill`, `kind` (into `kinds`), `pet` (0 or 1), `amount` (may be *null*) |
| `hp` | `t`, `hp` of the first target |
| `breaks` | `target`, `from`, `to` |
| `falls` | `t`, `who` |
| `hurt` | `t`, `who`, `change`, `by` (monster, 0: unknown or healed), `skill`; and `left`, the HP after it, on disk only |

Times in `body` are hundredths of a second from the first hit. `who` and `target` are places in their lists.

## On disk, version 1

Written by MabiRoutine Link, one file each: `fight("<id>", {head}, "<base64 of gzip of body as JSON>")`. The summary has more: `id`, `start` and `end` (Unix seconds), `utc` (minutes), `character`, `open`, `build`, `meter`;
in the index also `file`. The data has `holes` (`from`, `to`), stretches in which nothing was received.

- Fights from before the evening of 2026-12-29 hold each break several times, and only the last one has an end. `breaksOf` puts that right.
- The oldest have no `target.pack` and end in CRLF.

## Shared, version 1

Gzip of the JSON `[head, body]`, at most 150 KB. `head` also has `shared`, 1, the version of this format apart from `v`, and `day`, as in `"12/31"`.

It has only what the tables above name. Left out: `start`, `end`, `id`, `character`, `holes`, everyone's HP (`left`), and what hurt somebody, but for the ten seconds before that person's own fall.
`name` is there only if the sharer switched names on. Skill and monster numbers are the game's own, the same for everybody.

Nobody checks that a shared fight happened. `check` refuses what cannot be drawn safely: wrong types, columns of different length, places that are not in their list, more than the limits in `share.ts`, names that are long or hold
invisible characters that turn text around.

## Messages, version 1

On the player's own PC a small file beside the fights frames this page and hands them over with `postMessage`. That file stays on people's disks too, so the same rule holds. Either side ignores a message or a field it does not know.
`battle/source.ts` is this page's side.

| from | message | |
|---|---|---|
| page | `{v: 1, ready: true}` | it listens |
| file | `{v: 1, fights, wish, folder, replace, done}` | summaries, each with its `file`. `replace` starts a new list, `done` ends it. `wish`: the id of the fight to open, or *null*. `folder`: where they are, to show. Sent again when the player comes back to the window |
| page | `{v: 1, want: file}` | |
| file | `{v: 1, file, fight: [id, head, data]}` | the three things in the saved file |
| file | `{v: 1, missing: file}` or `{v: 1, bad: file}` | no such fight; or its file says nothing |
