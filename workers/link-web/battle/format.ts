// Words and figures as the page writes them.
import {
  aliases, breaksOf, hitsOf, stepsOf,
  type Body, type Head, type Hit, type OwnHead, type Person, type SharedHead, type Span,
} from './core.ts'

export type AnyHead = Head & Partial<OwnHead> & Partial<SharedHead>
export type Fight = { head: AnyHead; body: Body; hits: Hit[]; broken: Span[]; falls: Fall[]; hp: { t: number; hp: number }[] }
export type FallStep = { at: number; to: number; from: string; change: number; left: number | null; n: number }
export type Fall = { index: number; t: number; who: number; killer: string | null; steps: FallStep[] }

export const fightOf = ({ head, body }: { head: AnyHead; body: Body }): Fight => ({
  head,
  body,
  hits: hitsOf(body),
  broken: breaksOf(body, head.seconds),
  // Both are recorded for some seconds after the last hit. What came then is shown at the end.
  falls: buildFalls(body).map((f) => ({ ...f, t: Math.min(f.t, head.seconds) })),
  hp: body.hp.t.map((t, i) => ({ t: Math.min(t / 100, head.seconds), hp: body.hp.hp[i] })),
})

export const LINES = 8
export const SKILLS_TOP = 12
export const HEALERS = new Set(['治癒師', '祭司', '見習治癒師'])

const SPECIAL = new Map<number, string>([
  [0, '其他傷害'],
  [-1, '寵物'],
  [-2, '持續傷害'],
])

export function amount(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—'
  if (n >= 1e8 * 0.9995) {
    const v = n / 1e8
    return v.toFixed(v < 9.995 ? 2 : v < 99.95 ? 1 : 0) + '億'
  }
  if (n >= 1e4 * 0.9995) {
    const v = n / 1e4
    return v.toFixed(v < 9.995 ? 2 : v < 99.95 ? 1 : 0) + '萬'
  }
  return Math.round(n).toLocaleString('en-US')
}

export function axisAmount(n: number): string {
  if (!n) return '0'
  return amount(n)
    .replace(/\.0+(?=\D)/, '')
    .replace(/(\.\d*?)0+(?=\D)/, '$1')
}

export function exactText(n: number | null | undefined): string | undefined {
  if (n == null || !Number.isFinite(n)) return undefined
  return Math.round(n).toLocaleString('en-US')
}

export function clock(s: number): string {
  const safe = Math.max(0, s)
  return Math.floor(safe / 60) + ':' + String(Math.floor(safe % 60)).padStart(2, '0')
}

export function percent(x: number | null | undefined, digits = 0): string {
  if (x == null || !Number.isFinite(x)) return '—'
  return (x * 100).toFixed(digits) + '%'
}

function isoAtLocal(f: AnyHead): string | null {
  if (f.start == null) return null
  const utc = f.utc ?? 480
  return new Date((f.start + utc * 60) * 1000).toISOString()
}

export function day(f: AnyHead): string {
  if (f.day) return f.day
  const iso = isoAtLocal(f)
  if (!iso) return ''
  return `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`
}

export function hour(f: AnyHead): string {
  const iso = isoAtLocal(f)
  return iso ? iso.slice(11, 16) : ''
}

export function fightTitle(f: AnyHead): string {
  return f.target.name + (f.target.pack ? ` 等 ${f.target.pack} 隻` : '')
}

export type OutcomeTone = 'clear' | 'wipe' | 'timed' | 'neutral'

export function outcomeInfo(f: AnyHead): { label: string; tone: OutcomeTone } {
  if (f.limit) {
    return {
      label: `計時 ${f.limit / 60} 分${f.complete ? '' : '（未完成）'}`,
      tone: 'timed',
    }
  }
  if (f.target.pack || f.target.last == null) {
    return { label: '', tone: 'neutral' }
  }
  if (f.target.last > 0) {
    return { label: `剩 ${percent(f.target.last)}`, tone: 'wipe' }
  }
  return {
    label: f.complete ? '擊敗' : '擊敗（紀錄不完整）',
    tone: 'clear',
  }
}

export function skillName(body: Body, id: number): string {
  const special = SPECIAL.get(id)
  if (special) return special
  if (Object.hasOwn(body.skills, String(id))) return body.skills[String(id)]
  return `技能 ${id}`
}

export function monsterName(body: Body, id: number): string | null {
  if (!id) return null
  if (Object.hasOwn(body.monsters, String(id))) return body.monsters[String(id)]
  return null
}

export function buildPeopleLabels(people: readonly Person[], masked: boolean): string[] {
  const aliasList = aliases(people)
  return people.map((p, i) => (masked || !p.name ? aliasList[i] : p.name))
}

function buildFalls(body: Body): Fall[] {
  return body.falls.t.map((t, index) => {
    const steps = stepsOf(body, index).map((s): FallStep => {
      const source = [monsterName(body, s.by), s.skill ? skillName(body, s.skill) : null].filter(Boolean).join(' ')
      return { at: s.at, to: s.to, from: s.change > 0 ? '回復' : source || '無來源紀錄', change: s.change, left: s.left, n: s.times }
    })
    return { index, t: t / 100, who: body.falls.who[index], steps, killer: steps.findLast((s) => s.change < 0)?.from ?? null }
  })
}

/** Times along an axis, the first and the last always among them. */
export function buildFlushTicks(from: number, to: number, W: number, L: number, compact: boolean): number[] {
  const spanDur = Math.max(0.5, to - from)
  const plotW = Math.max(1, W - L)
  const xOf = (t: number) => L + (plotW * (t - from)) / spanDur
  const minGapPx = compact ? 42 : 52
  const gap =
    [1, 2, 5, 10, 30, 60, 120, 300, 600].find((s) => spanDur / s <= (compact ? 5 : 9)) ?? 1200

  const out: number[] = [from]
  for (let t = Math.ceil(from / gap) * gap; t < to; t += gap) {
    if (xOf(t) - xOf(from) >= minGapPx && xOf(to) - xOf(t) >= minGapPx) {
      out.push(t)
    }
  }
  if (to > from) out.push(to)
  return out
}
