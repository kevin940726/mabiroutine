import { amount, buildPeopleLabels, clock, day, fightTitle, outcomeInfo, percent } from './format.ts'
import { centred, highest, tally } from './core.ts'
import type { Fight } from './format.ts'

export interface PictureOptions {
  fight: Fight
  who: number
  bossOnly: boolean
  range: [number, number] | null
  includeNames: boolean
}

// Designed for 400 px in chat: 1120 px canvas => nothing under 28 px (10 px at 400 px).
const W = 1120
const PAD = 48
const FACE =
  '"Familjen Grotesk","PingFang TC","Microsoft JhengHei UI","Noto Sans TC",sans-serif'
const C = {
  bg: '#0a0a0a',
  ink: '#fafafa',
  dim: '#b0b0b0',
  other: '#7a7a7a',
  line: '#404040',
  band: '#262626',
  gold: '#e0a020',
  goldInk: '#f0b73a',
  hp: '#8f3335',
  danger: '#e47173',
  row: '#1c1c1c',
}

export async function renderFightPicture({
  fight,
  who,
  bossOnly,
  range,
  includeNames,
}: PictureOptions): Promise<Blob> {
  await document.fonts.ready
  const { head, body, hits: all, broken } = fight
  const labels = buildPeopleLabels(body.people, !includeNames)
  const [from, to] = range ?? [0, head.seconds]
  const secs = Math.max(1, to - from)
  const scoped = bossOnly ? all.filter((h) => h.target === 0) : all
  const { rows, total, rest } = tally(
    range ? scoped.filter((h) => h.t >= from && h.t <= to) : scoped,
    body.people.length,
    secs,
    head.incomplete,
  )
  const order = rows
    .map((_, i) => i)
    .sort((x, y) => (rows[y].damage ?? -1) - (rows[x].damage ?? -1))
  const me = body.people.findIndex((p) => p.me)
  const several = rows.length > 1
  let list = order.length > 5 ? order.slice(0, 5) : order
  if (!list.includes(who)) list = [...list.slice(0, 4), who]
  const hidden = order.length - list.length
  const tint = who === me ? C.gold : C.ink

  const o = outcomeInfo(head)
  const metaItems: [string, string, number][] = [
    [o.label, o.tone === 'wipe' ? C.danger : C.ink, 700],
    [clock(head.seconds), C.dim, 400],
    [several ? `${rows.length} 人` : '單人', C.dim, 400],
    [day(head), C.dim, 400],
    [range ? `只看 ${clock(from)}–${clock(to)}` : '', C.ink, 700],
    [bossOnly ? '只看首領' : '', C.ink, 700],
  ].filter(([s]) => Boolean(s)) as [string, string, number][]

  // Pre-measure meta wrapping so long meta lines never clip at W - PAD
  const measureCv = document.createElement('canvas')
  const mg = measureCv.getContext('2d')!
  let metaLines = 1
  let mx = PAD
  for (const [s, , b] of metaItems) {
    mg.font = `${b} 32px ${FACE}`
    const tw = mg.measureText(s).width
    if (mx > PAD && mx + tw > W - PAD) {
      metaLines++
      mx = PAD
    }
    mx += tw + 28
  }
  const headH = 124 + (metaLines - 1) * 42

  const ROW = 66
  const max = body.targets[0]?.max ?? 0
  const hasHp = max > 0 && !head.target.pack && fight.hp.length > 1
  const chartH = several ? 250 : 360
  const hpBand = hasHp ? 44 : 16
  const H =
    48 +
    headH +
    226 +
    44 +
    chartH +
    hpBand +
    48 +
    (several ? 28 + list.length * ROW + (hidden ? 52 : 0) : 0) +
    62
  const cv = document.createElement('canvas')
  cv.width = W
  cv.height = H
  const g = cv.getContext('2d')!
  g.fillStyle = C.bg
  g.fillRect(0, 0, W, H)

  const put = (
    s: string,
    x: number,
    y: number,
    size: number,
    color = C.ink,
    weight = 400,
    align: CanvasTextAlign = 'left',
  ) => {
    g.font = `${weight} ${size}px ${FACE}`
    g.fillStyle = color
    g.textAlign = align
    g.fillText(s, x, y)
    return g.measureText(s).width
  }
  const fit = (
    s: string,
    x: number,
    y: number,
    size: number,
    room: number,
    color = C.ink,
    weight = 700,
  ) => {
    for (g.font = `${weight} ${size}px ${FACE}`; g.measureText(s).width > room && size > 28; ) {
      g.font = `${weight} ${--size}px ${FACE}`
    }
    let t = s
    while (g.measureText(t).width > room && t.length > 2) t = t.slice(0, -2) + '…'
    return put(t, x, y, size, color, weight)
  }
  const num = (
    v: number | null,
    x: number,
    y: number,
    size: number,
    color = C.ink,
    weight = 600,
  ) => {
    const [, d, u] = amount(v).match(/^([\d.,—]+)(.*)$/)!
    const slot = size * 0.7
    put(u, x - slot + 5, y, size * 0.62, C.dim)
    return slot + put(d, x - slot, y, size, color, weight, 'right')
  }

  // Title & meta
  let y = 48
  fit(fightTitle(head), PAD, y + 54, 64, W - 2 * PAD)
  let x = PAD
  let my = y + 104
  for (const [s, c, b] of metaItems) {
    g.font = `${b} 32px ${FACE}`
    const tw = g.measureText(s).width
    if (x > PAD && x + tw > W - PAD) {
      x = PAD
      my += 42
    }
    x += put(s, x, my, 32, c, b) + 28
  }
  y += headH

  // Verdict
  const r = rows[who]
  const [, digits, unit] = amount(r.dps).match(/^([\d.,—]+)(.*)$/)!
  const lw = fit(labels[who], PAD, y + 54, 40, 620, who === me ? C.goldInk : C.ink)
  put('每秒傷害', PAD + lw + 16, y + 54, 32, C.dim)
  const w = put(digits, PAD - 6, y + 184, 152, C.ink, 600)
  put(unit, PAD + w + 6, y + 184, 52, C.ink)
  const note = several
    ? [r.share != null && `佔 ${percent(r.share)}`, `第 ${order.indexOf(who) + 1} 名`]
        .filter(Boolean)
        .join('，')
    : ''
  if (note) put(note, 640, y + 134, 40, C.ink, 700)
  put(`累積 ${amount(r.damage)}`, 640, y + 184, 36, C.dim)
  y += 226 + 44

  // Curve over chosen time
  const pick = several ? order.filter((i) => i !== who && i !== me).slice(0, 7) : []
  const line = (i: number) => centred(scoped.filter((h) => h.who === i), head.seconds)
  const own = line(who)
  const meLine = who !== me && me >= 0 ? line(me) : null
  const restLines = pick.map(line)
  const allSeries = [own, ...(meLine ? [meLine] : []), ...restLines]
  const top = highest(allSeries.map((s) => highest(s)), 1) * 1.02
  const spanDur = Math.max(0.5, to - from)
  const X = (t: number) => PAD + ((W - 2 * PAD) * (t - from)) / spanDur
  const Y = (v: number) => y + chartH - (chartH * v) / top
  const clip = (t: number) => Math.min(to, Math.max(from, t))

  broken.forEach(([a, z], i) => {
    if (z <= from || a >= to) return
    g.fillStyle = C.band
    g.fillRect(X(clip(a)), y, Math.max(4, X(clip(z)) - X(clip(a))), chartH + 44)
    put(`破防 ${i + 1}`, Math.min(X(clip(a)), W - PAD - 92), y - 14, 28, C.dim)
  })

  const trace = (s: number[]) => {
    for (let i = Math.floor(from); i <= Math.min(s.length - 1, Math.ceil(to)); i++) {
      g.lineTo(X(clip(i)), Y(s[i]))
    }
  }
  g.lineJoin = 'round'
  if (pick.length > 5) {
    g.fillStyle = '#3a3a3a'
    g.beginPath()
    trace(own.map((_, i) => highest(restLines.map((s) => s[i]), 0)))
    const lo = own.map((_, i) => Math.min(...restLines.map((s) => s[i])))
    for (let i = Math.min(lo.length - 1, Math.ceil(to)); i >= Math.floor(from); i--) {
      g.lineTo(X(clip(i)), Y(lo[i]))
    }
    g.fill()
  } else {
    for (const s of restLines) {
      g.strokeStyle = C.other
      g.lineWidth = 3
      g.beginPath()
      trace(s)
      g.stroke()
    }
  }
  if (meLine) {
    g.strokeStyle = C.gold
    g.lineWidth = 3.5
    g.beginPath()
    trace(meLine)
    g.stroke()
  }
  g.strokeStyle = tint
  g.lineWidth = 7
  g.beginPath()
  trace(own)
  g.stroke()

  const base = y + chartH + hpBand
  if (hasHp) {
    const at = (t: number) => {
      let v = 1
      for (let i = 0; i < fight.hp.length && fight.hp[i].t <= t; i++) {
        v = fight.hp[i].hp / max
      }
      return v
    }
    g.fillStyle = C.hp
    g.beginPath()
    g.moveTo(X(from), base)
    for (let i = 0; i <= 200; i++) {
      const t = from + ((to - from) * i) / 200
      g.lineTo(X(t), base - 34 * Math.min(1, at(t)))
    }
    g.lineTo(X(to), base)
    g.fill()
  }

  const hasVisibleFalls = fight.falls.some((f) => f.t >= from && f.t <= to)
  fight.falls.forEach((f) => {
    if (f.t >= from && f.t <= to) {
      put(
        '✕',
        X(f.t),
        y + chartH - 6,
        34,
        f.who === me ? C.goldInk : C.ink,
        700,
        'center',
      )
    }
  })

  put(clock(from), PAD, base + 36, 28, C.dim)
  put(clock(to), W - PAD, base + 36, 28, C.dim, 400, 'right')
  if (hasHp || hasVisibleFalls) {
    g.font = `400 28px ${FACE}`
    const hpLabel = hasHp ? '首領血量' : ''
    const fallLabel = hasVisibleFalls ? '✕ 倒下' : ''
    const swatchW = hasHp ? 22 : 0
    const swatchGap = hasHp ? 10 : 0
    const hpW = hpLabel ? g.measureText(hpLabel).width : 0
    const sepW = hasHp && hasVisibleFalls ? 28 : 0
    const fallW = fallLabel ? g.measureText(fallLabel).width : 0
    const totalW = swatchW + swatchGap + hpW + sepW + fallW
    let lx = W / 2 - totalW / 2
    if (hasHp) {
      g.fillStyle = C.hp
      g.fillRect(lx, base + 17, swatchW, 16)
      lx += swatchW + swatchGap
      lx += put(hpLabel, lx, base + 36, 28, C.dim) + sepW
    }
    if (hasVisibleFalls) {
      put(fallLabel, lx, base + 36, 28, C.dim)
    }
  }
  y = base + 48

  if (several) {
    y += 28
    const best = rows[order[0]].damage || 1
    for (const i of list) {
      const p = rows[i]
      const mine = i === me
      if (i === who) {
        g.fillStyle = C.row
        g.fillRect(0, y, W, ROW)
      }
      put(String(order.indexOf(i) + 1), PAD, y + 45, 32, C.dim)
      fit(labels[i], PAD + 56, y + 45, 36, 340, mine ? C.goldInk : C.ink, 700)
      g.fillStyle = mine ? C.gold : '#6b6b6b'
      g.fillRect(470, y + 28, (300 * (p.damage || 0)) / best, 12)
      num(p.dps, 960, y + 46, 42)
      put(percent(p.share), W - PAD, y + 45, 34, C.ink, 400, 'right')
      y += ROW
    }
    if (hidden) {
      const restSum = order
        .filter((i) => !list.includes(i))
        .reduce((a, i) => a + (rows[i].damage || 0), 0)
      put(`其餘 ${hidden} 人`, PAD + 56, y + 40, 30, C.dim)
      num(restSum / secs, 960, y + 40, 32, C.dim, 400)
      if (!head.incomplete) {
        put(percent(restSum / (total + rest)), W - PAD, y + 40, 30, C.dim, 400, 'right')
      }
    }
  }

  put('MabiRoutine Link', PAD, H - 26, 28, C.dim)
  if (head.incomplete) put('部分傷害未收到', W - PAD, H - 26, 28, C.dim, 400, 'right')

  return new Promise((ok, no) =>
    cv.toBlob((b) => (b ? ok(b) : no(new Error('PNG export failed'))), 'image/png'),
  )
}
