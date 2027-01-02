// Where fights come from and go to: the file on the player's disk that frames this page, and /api/f. See CONTRACT.md.
import type { Body, OwnHead, SharedHead } from "./core.ts";
import { BadFight, SHARE_BYTES, check, checkHead, openOwn, openShare, pack, stripped } from "./share.ts";

/** Under the tracker's address this page must be locked into no origin at all. Without the lock it draws nothing. */
export const mayDraw = (origin: string, app: string) => origin === "null" || origin === app;

export const idIn = (hash: string) => /^#([A-Za-z0-9_-]{12})$/.exec(hash)?.[1] ?? null;

// ---- the shell, a small file beside the fights

export type Listed = OwnHead & { file: string };
export type List = {
  fights: Listed[];
  /** Summaries that cannot be shown, and whether a newer page could. */
  unreadable: number;
  newer: boolean;
  /** The id of the fight the player asked for, once. */
  wish: string | null;
  folder: string;
};
export type Shell = { fight(file: string): Promise<{ head: OwnHead; body: Body }>; close(): void };

type Frame = Pick<Window, "addEventListener" | "removeEventListener"> & { parent: Pick<Window, "postMessage"> };
type Waiting = { resolve(fight: unknown): void; reject(reason: Error): void };

/** The fight's file is gone: deleted, or never there. */
export class Missing extends Error {}

export function openShell(frame: Frame, onList: (list: List) => void): Shell {
  const waiting = new Map<string, { promise: Promise<unknown> } & Waiting>();
  let coming: unknown[] = [];
  // A file has no origin that could be named here. Nothing private is in what this page says.
  const say = (message: object) => frame.parent.postMessage({ v: 1, ...message }, "*");

  const hear = (e: MessageEvent) => {
    const m = e.data as Record<string, unknown> | null;
    if (e.source !== frame.parent || typeof m !== "object" || m === null || m.v !== 1) return;
    if (Array.isArray(m.fights)) {
      if (m.replace === true) coming = [];
      for (const f of m.fights) coming.push(f);
      if (m.done === true) onList(listOf(coming, m.wish, m.folder));
    }
    const answer = (file: unknown, then: (w: Waiting) => void) => {
      const w = typeof file === "string" && waiting.get(file);
      if (!w) return;
      waiting.delete(file as string);
      then(w);
    };
    answer(m.file, (w) => w.resolve(m.fight));
    answer(m.missing, (w) => w.reject(new Missing()));
    answer(m.bad, (w) => w.reject(new BadFight("damaged", "the file says nothing")));
  };
  frame.addEventListener("message", hear);
  say({ ready: true });

  return {
    async fight(file) {
      let w = waiting.get(file);
      if (!w) {
        let settle!: Waiting;
        const promise = new Promise<unknown>((resolve, reject) => (settle = { resolve, reject }));
        waiting.set(file, (w = { promise, ...settle }));
        say({ want: file });
      }
      const fight = await w.promise;
      if (!Array.isArray(fight)) throw new BadFight("damaged", "no fight");
      return openOwn(fight[1], fight[2]);
    },
    close: () => frame.removeEventListener("message", hear),
  };
}

function listOf(all: unknown[], wish: unknown, folder: unknown): List {
  const list: List = {
    fights: [],
    unreadable: 0,
    newer: false,
    wish: typeof wish === "string" ? wish : null,
    folder: typeof folder === "string" ? folder : "",
  };
  for (const f of all) {
    try {
      checkHead(f, false);
      if (typeof (f as Listed).file !== "string") throw new BadFight("damaged", "no file");
      list.fights.push(f as Listed);
    } catch (e) {
      if (!(e instanceof BadFight)) throw e;
      list.unreadable++;
      if (e.reason === "newer") list.newer = true;
    }
  }
  return list;
}

// ---- shared fights

/** `gone`: expired, deleted or never there. `busy`: try again in a minute. `off`: sharing is switched off. */
export type Why = "gone" | "offline" | "busy" | "size" | "off" | "unfit" | "failed";
export class Refused extends Error {
  readonly why: Why;
  constructor(why: Why) {
    super(why);
    this.name = "Refused";
    this.why = why;
  }
}

async function ask(address: string, init?: RequestInit): Promise<Response> {
  let answer: Response;
  try {
    answer = await fetch(address, { credentials: "omit", ...init });
  } catch {
    throw new Refused("offline");
  }
  if (answer.ok) return answer;
  const word = await answer.json().then((a) => a?.error, () => null);
  if (word === "off") throw new Refused("off");
  const why: Partial<Record<number, Why>> = { 404: "gone", 413: "size", 429: "busy", 503: "busy" };
  throw new Refused(why[answer.status] ?? "failed");
}

export async function openShared(app: string, id: string): Promise<{ head: SharedHead; body: Body }> {
  const answer = await ask(`${app}/api/f/${id}`);
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await answer.arrayBuffer());
  } catch {
    throw new Refused("offline");
  }
  return openShare(bytes);
}

export type Share = { id: string; key: string };

/** Uploads the stripped copy. Nothing else in the page sends anything. */
export async function share(app: string, fight: { head: OwnHead; body: Body }, named: boolean): Promise<Share> {
  const copy = stripped(fight.head, fight.body, named);
  try {
    check(copy.head, copy.body, true);
  } catch {
    throw new Refused("unfit"); // Nobody could open it.
  }
  const body = await pack(copy);
  if (body.length > SHARE_BYTES) throw new Refused("size");
  const answer = await ask(`${app}/api/f`, { method: "POST", body });
  const made = await answer.json().catch(() => null);
  if (idIn(`#${made?.id}`) === null || typeof made.key !== "string") throw new Refused("failed");
  return { id: made.id, key: made.key };
}

/** Already gone is as good as deleted. */
export async function unshare(app: string, { id, key }: Share): Promise<void> {
  try {
    await ask(`${app}/api/f/${id}`, { method: "DELETE", headers: { "X-Share-Key": key } });
  } catch (e) {
    if (!(e instanceof Refused && e.why === "gone")) throw e;
  }
}
