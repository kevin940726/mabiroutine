import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { centred, highest } from '../core.ts'
import { amount, axisAmount, buildFlushTicks, clock, percent } from '../format.ts'
import type { Hit } from '../core.ts'
import type { Fight } from '../format.ts'

const OTHER = '#6b6b6b'
const DIM = '#a1a1a1'
const GOLD = '#e0a020'
const INK = '#fafafa'

interface ChronogramPlotData {
  lines: Map<number, number[]>
  step: number
  top: number
  others: number[]
  crowd: boolean
  envelope: [number[], number[]] | null
}

function computeChronogramData(
  scopedHits: readonly Hit[],
  shownPlayers: readonly number[],
  who: number,
  meIdx: number,
  totalSec: number,
): ChronogramPlotData {
  const by = new Map<number, Hit[]>(shownPlayers.map((w) => [w, []]))
  for (let i = 0; i < scopedHits.length; i++) {
    const h = scopedHits[i]
    by.get(h.who)?.push(h)
  }
  const lines = new Map([...by].map(([w, hits]) => [w, centred(hits, totalSec)]))
  let most = 1
  for (const s of lines.values()) most = highest(s, most)
  let step = 10 ** Math.floor(Math.log10(most / 3))
  step *= [1, 2, 5, 10].find((k) => most / (step * k) <= 4) ?? 10

  const others = shownPlayers.filter((w) => w !== who && w !== meIdx)
  const crowd = others.length > 5
  let envelope: [number[], number[]] | null = null
  if (crowd) {
    const all = others.map((w) => lines.get(w)!)
    const hi = all[0].map((_, i) => highest(all.map((s) => s[i]), 0))
    const lo = all[0].map((_, i) => {
      let m = Infinity
      for (let k = 0; k < all.length; k++) if (all[k][i] < m) m = all[k][i]
      return m === Infinity ? 0 : m
    })
    envelope = [hi, lo]
  }
  return { lines, step, top: most * 1.04, others, crowd, envelope }
}

interface ChronogramSvgProps {
  fight: Fight
  plot: ChronogramPlotData
  who: number
  meIdx: number
  from: number
  to: number
  width: number
  compact?: boolean
  leftGutter?: number
  plotHeight?: number
  drag?: [number, number] | null
  at?: number | null
  svgRef?: React.RefObject<SVGSVGElement | null>
  className?: string
  ariaLabel?: string
  pointerHandlers?: React.SVGProps<SVGSVGElement>
}

function ChronogramSvg({
  fight,
  plot,
  who,
  meIdx,
  from,
  to,
  width: W,
  compact = W < 600,
  leftGutter = 0,
  plotHeight,
  drag = null,
  at = null,
  svgRef,
  className = 'chrono-svg',
  ariaLabel,
  pointerHandlers,
}: ChronogramSvgProps) {
  const { head, body, broken } = fight
  const totalSec = head.seconds
  const L = leftGutter
  const R = 0
  const TOP = 22
  const PLOT_H = plotHeight ?? (compact ? 170 : 236)
  const BOTTOM = TOP + PLOT_H
  const hasFalls = fight.falls.length > 0
  const mainMax = body.targets[0]?.max ?? 0
  const hasHp = mainMax > 0 && !head.target.pack && fight.hp.length > 1
  const FALLS = BOTTOM + (hasFalls ? 20 : 0)
  const HP = FALLS + (hasHp ? 24 : 0)
  const H = HP + 22

  const spanDur = Math.max(0.5, to - from)
  const X = (s: number) => L + ((W - L - R) * (s - from)) / spanDur
  const Y = (v: number) => BOTTOM - (PLOT_H * v) / plot.top

  const a = Math.max(0, Math.floor(from))
  const z = Math.min(Math.ceil(totalSec), Math.ceil(to))
  const path = (s: number[]) => {
    let d = ''
    for (let i = a; i <= z; i++) {
      const clampedT = Math.max(from, Math.min(to, Math.min(i, totalSec)))
      d += (d ? 'L' : 'M') + X(clampedT).toFixed(1) + ' ' + Y(s[i] ?? 0).toFixed(1)
    }
    return d
  }
  const between = (hi: number[], lo: number[]) => {
    let d = path(hi)
    for (let i = z; i >= a; i--) {
      const clampedT = Math.max(from, Math.min(to, Math.min(i, totalSec)))
      d += 'L' + X(clampedT).toFixed(1) + ' ' + Y(lo[i] ?? 0).toFixed(1)
    }
    return d + 'Z'
  }

  const hpAt = (t: number) => {
    let v: number | null = null
    for (let i = 0; i < fight.hp.length && fight.hp[i].t <= t; i++) {
      v = fight.hp[i].hp / mainMax
    }
    return v
  }
  const hpPath = () => {
    let d = `M${X(from).toFixed(1)} ${HP}V${(HP - 18 * Math.min(1, hpAt(from) ?? 1)).toFixed(1)}`
    for (const { t, hp } of fight.hp) {
      if (t > from && t <= to) {
        d += `H${X(t).toFixed(1)}V${(HP - 18 * Math.min(1, hp / mainMax)).toFixed(1)}`
      }
    }
    return d + `H${X(to).toFixed(1)}V${HP}Z`
  }

  const ticks = buildFlushTicks(from, to, W, L, compact)
  const gridValues = Array.from(
    { length: Math.floor(plot.top / plot.step) + 1 },
    (_, i) => i * plot.step,
  )

  return (
    <svg
      ref={svgRef}
      className={className}
      viewBox={`0 0 ${W} ${H}`}
      height={svgRef ? H : undefined}
      role="img"
      aria-label={ariaLabel ?? `每秒傷害曲線，${clock(from)} 至 ${clock(to)}`}
      {...pointerHandlers}
    >
      {broken.map(([b, c], i) => {
        if (b >= to || c <= from) return null
        const x1 = X(Math.max(b, from))
        const x2 = X(Math.min(c, to))
        const labelX = Math.min(x1, W - 46)
        return (
          <g key={i}>
            <rect
              x={x1}
              y={TOP}
              width={Math.max(2, x2 - x1)}
              height={HP - TOP}
              fill="#1f1f1f"
            />
            <text x={labelX} y={TOP - 8}>
              破防 {i + 1}
            </text>
          </g>
        )
      })}

      {gridValues.map((v) => (
        <line
          key={`g-${v}`}
          x1={L}
          x2={W}
          y1={Y(v)}
          y2={Y(v)}
          stroke={v ? '#262626' : '#525252'}
        />
      ))}

      {plot.envelope && (
        <path d={between(plot.envelope[0], plot.envelope[1])} fill="#3a3a3a" opacity=".75" />
      )}
      {!plot.crowd &&
        plot.others.map((w) => (
          <path
            key={w}
            d={path(plot.lines.get(w)!)}
            fill="none"
            stroke={OTHER}
            strokeWidth={1.25}
            strokeLinejoin="round"
          />
        ))}
      {who !== meIdx && plot.lines.has(who) && (
        <path
          d={path(plot.lines.get(who)!)}
          fill="none"
          stroke={INK}
          strokeWidth={2.5}
          strokeLinejoin="round"
        />
      )}
      {meIdx >= 0 && plot.lines.has(meIdx) && (
        <path
          d={path(plot.lines.get(meIdx)!)}
          fill="none"
          stroke={GOLD}
          strokeWidth={who === meIdx ? 2.75 : 1.5}
          strokeLinejoin="round"
        />
      )}

      {/* Y-axis amounts: on their line at the left; an edge in the ground's colour keeps them apart from the curves */}
      {gridValues.map((v) => {
        if (v <= 0) return null
        const label = axisAmount(v)
        if (L > 0) {
          return (
            <text key={`y-${v}`} x={L - 10} y={Y(v) + 4} textAnchor="end">
              {label}
            </text>
          )
        }
        return (
          <text key={`y-${v}`} className="chrono-amount" x={0} y={Y(v) - 5}>
            {label}
          </text>
        )
      })}

      {hasFalls && L > 0 && (
        <text x={compact ? 0 : L - 10} textAnchor={compact ? 'start' : 'end'} y={FALLS - 5}>
          倒下
        </text>
      )}
      {fight.falls.map((f, i) => {
        if (f.t < from || f.t > to) return null
        return (
          <text
            key={i}
            x={X(f.t)}
            y={FALLS - 5}
            textAnchor="middle"
            style={{
              fontSize: 13,
              fill: f.who === meIdx ? GOLD : f.who === who ? INK : DIM,
            }}
          >
            ✕
          </text>
        )
      })}

      {hasHp && (
        <>
          <path d={hpPath()} fill="#8f3335" />
          {L > 0 && (
            <text x={compact ? 0 : L - 10} textAnchor={compact ? 'start' : 'end'} y={HP - 4}>
              血量
            </text>
          )}
        </>
      )}

      {ticks.map((t, idx) => {
        const tx = X(t)
        const isFirst = idx === 0
        const isLast = idx === ticks.length - 1
        return (
          <text
            key={`${t}-${idx}`}
            x={isFirst ? L : isLast ? W : tx}
            y={H - 4}
            textAnchor={isFirst ? 'start' : isLast ? 'end' : 'middle'}
          >
            {clock(t)}
          </text>
        )
      })}

      {drag && (
        <rect
          x={X(drag[0])}
          y={TOP}
          width={Math.max(1, X(drag[1]) - X(drag[0]))}
          height={HP - TOP}
          fill="#fafafa"
          opacity=".16"
        />
      )}
      {at != null && (
        <line
          x1={X(at)}
          x2={X(at)}
          y1={TOP}
          y2={HP}
          stroke={INK}
          opacity=".65"
          pointerEvents="none"
        />
      )}
    </svg>
  )
}

interface ChronogramProps {
  fight: Fight
  scopedHits: Hit[]
  shownPlayers: number[]
  who: number
  meIdx: number
  labels: string[]
  range: [number, number] | null
  onRangeChange: (next: [number, number] | null) => void
}

interface PointerStart {
  t: number
  x: number
  y: number
  mode: 'pending' | 'drag' | 'scroll'
}

export function Chronogram({
  fight,
  scopedHits,
  shownPlayers,
  who,
  meIdx,
  labels,
  range,
  onRangeChange,
}: ChronogramProps) {
  const { head, body, broken } = fight
  const totalSec = head.seconds
  const svgRef = useRef<SVGSVGElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [W, setW] = useState(960)

  useLayoutEffect(() => {
    const el = wrapRef.current!
    const check = () => el.clientWidth && setW(el.clientWidth)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const compact = W < 600
  const hasFalls = fight.falls.length > 0
  const mainMax = body.targets[0]?.max ?? 0
  const hasHp = mainMax > 0 && !head.target.pack && fight.hp.length > 1

  const [from, to] = range ?? [0, totalSec]
  const [drag, setDragState] = useState<[number, number] | null>(null)
  const dragRef = useRef<[number, number] | null>(null)
  const setDrag = (next: [number, number] | null) => {
    dragRef.current = next
    setDragState(next)
  }
  const [at, setAt] = useState<number | null>(null)
  const startRef = useRef<PointerStart | null>(null)
  const kbAnchorRef = useRef<number | null>(null)

  const plot = useMemo(
    () => computeChronogramData(scopedHits, shownPlayers, who, meIdx, totalSec),
    [scopedHits, shownPlayers, who, meIdx, totalSec],
  )

  const hpAt = (t: number) => {
    let v: number | null = null
    for (let i = 0; i < fight.hp.length && fight.hp[i].t <= t; i++) {
      v = fight.hp[i].hp / mainMax
    }
    return v
  }

  const timeFromClientX = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect()
    const spanDur = Math.max(0.5, to - from)
    return Math.min(to, Math.max(from, from + ((clientX - r.left) / Math.max(1, r.width)) * spanDur))
  }

  const now =
    at == null
      ? null
      : [...new Set([who, ...(meIdx >= 0 ? [meIdx] : []), ...shownPlayers])].map((w) => ({
          w,
          v: plot.lines.get(w)?.[Math.round(at)] ?? 0,
        }))

  const breakButtons = broken.slice(0, 7)
  const matchesBreak =
    range != null &&
    breakButtons.some(([b, c]) => Math.abs(range[0] - b) < 0.6 && Math.abs(range[1] - c) < 0.6)

  const commitDrag = (next: [number, number] | null) => {
    if (next && next[1] - next[0] >= 2) {
      onRangeChange([next[0], next[1]])
      setAt(null)
    }
    setDrag(null)
    kbAnchorRef.current = null
  }

  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      setDrag(null)
      setAt(null)
      kbAnchorRef.current = null
      if (range) onRangeChange(null)
      return
    }
    if (e.key === 'Enter' && drag) {
      e.preventDefault()
      commitDrag(drag)
      return
    }
    if (
      e.key !== 'ArrowLeft' &&
      e.key !== 'ArrowRight' &&
      e.key !== 'PageUp' &&
      e.key !== 'PageDown' &&
      e.key !== 'Home' &&
      e.key !== 'End'
    ) {
      return
    }
    e.preventDefault()
    const spanDur = Math.max(2, to - from)
    const baseStep = Math.max(2, Math.round(spanDur / 25))
    const bigStep = Math.max(5, Math.round(spanDur / 8))
    const cur = at ?? from
    let next = cur
    if (e.key === 'ArrowRight') next = Math.min(to, cur + baseStep)
    else if (e.key === 'ArrowLeft') next = Math.max(from, cur - baseStep)
    else if (e.key === 'PageUp') next = Math.min(to, cur + bigStep)
    else if (e.key === 'PageDown') next = Math.max(from, cur - bigStep)
    else if (e.key === 'Home') next = from
    else if (e.key === 'End') next = to

    if (e.shiftKey) {
      if (kbAnchorRef.current == null) kbAnchorRef.current = cur
      const anchor = kbAnchorRef.current
      setAt(next)
      setDrag([Math.min(anchor, next), Math.max(anchor, next)])
    } else {
      kbAnchorRef.current = null
      setDrag(null)
      setAt(next)
    }
  }

  const handleKeyUp = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'Shift' && drag) {
      commitDrag(drag)
    }
  }

  return (
    <section className="band" aria-label="每秒傷害時間軸">
      <div className="band-head">
        <h2 className="band-title">每秒傷害</h2>
        <div className="band-meta key num">
          {drag ? (
            <>
              <b>
                {clock(drag[0])}–{clock(drag[1])}
              </b>
              <span>放開以放大區間</span>
            </>
          ) : at == null || !now ? (
            <>
              <span data-c={who === meIdx ? 'me' : 'who'}>{labels[who]}</span>
              {who !== meIdx && meIdx >= 0 && <span data-c="me">{labels[meIdx]}</span>}
              {plot.others.length > 0 && (
                <span data-c={plot.crowd ? 'many' : 'other'}>
                  {plot.crowd ? '高傷害玩家範圍' : '其他人'}
                </span>
              )}
              {hasFalls && <span data-c="fall">✕ 倒下</span>}
              {hasHp && <span data-c="hp">首領血量</span>}
            </>
          ) : (
            <>
              <b>{clock(at)}</b>
              {hasHp && <span>首領血量 {percent(hpAt(at))}</span>}
              {now.slice(0, compact ? 2 : 4).map(({ w, v }) => (
                <span key={w} data-c={w === meIdx ? 'me' : w === who ? 'who' : 'other'}>
                  {labels[w]} {amount(v)}
                </span>
              ))}
            </>
          )}
        </div>
      </div>

      <div className="chrono-wrap" ref={wrapRef}>
        <ChronogramSvg
          fight={fight}
          plot={plot}
          who={who}
          meIdx={meIdx}
          from={from}
          to={to}
          width={W}
          compact={compact}
          leftGutter={0}
          drag={drag}
          at={at}
          svgRef={svgRef}
          ariaLabel={`每秒傷害曲線，${clock(from)} 至 ${clock(to)}。左右方向鍵移動讀數，Shift 加方向鍵選取區間，Escape 回到整場。`}
          pointerHandlers={{
            tabIndex: 0,
            onKeyDown: handleKeyDown,
            onKeyUp: handleKeyUp,
            onBlur: () => {
              if (drag && kbAnchorRef.current != null) commitDrag(drag)
            },
            onPointerDown: (e) => {
              const t = timeFromClientX(e.clientX)
              if (e.pointerType === 'touch') {
                startRef.current = { t, x: e.clientX, y: e.clientY, mode: 'pending' }
                return
              }
              startRef.current = { t, x: e.clientX, y: e.clientY, mode: 'drag' }
              e.currentTarget.setPointerCapture(e.pointerId)
            },
            onPointerMove: (e) => {
              const st = startRef.current
              const t = timeFromClientX(e.clientX)
              if (e.pointerType === 'touch') {
                if (!st || st.mode === 'scroll') return
                const dx = Math.abs(e.clientX - st.x)
                const dy = Math.abs(e.clientY - st.y)
                if (st.mode === 'pending') {
                  if (dy > 8 && dy > dx) {
                    st.mode = 'scroll'
                    setDrag(null)
                    return
                  }
                  if (dx > 10 && dx > dy) {
                    st.mode = 'drag'
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId)
                    } catch {
                      // ignore capture errors on synthetic touch events
                    }
                  } else {
                    return
                  }
                }
                setAt(t)
                setDrag([Math.min(st.t, t), Math.max(st.t, t)])
                return
              }
              setAt(t)
              if (st && Math.abs(e.clientX - st.x) > 4) {
                setDrag([Math.min(st.t, t), Math.max(st.t, t)])
              }
            },
            onPointerUp: (e) => {
              const st = startRef.current
              const curDrag = dragRef.current
              startRef.current = null
              if (curDrag && curDrag[1] - curDrag[0] >= 2) {
                commitDrag(curDrag)
                return
              }
              setDrag(null)
              if (e.pointerType === 'touch' && st && st.mode === 'pending') {
                setAt(st.t)
              }
            },
            onPointerCancel: () => {
              startRef.current = null
              setDrag(null)
            },
            onPointerLeave: (e) => {
              if (e.pointerType !== 'touch' && !startRef.current) setAt(null)
            },
          }}
        />
      </div>

      <div className="jumps num">
        <button
          type="button"
          className="jump"
          aria-pressed={!range}
          onClick={() => {
            setDrag(null)
            onRangeChange(null)
          }}
        >
          <b>整場</b> {clock(0)}–{clock(totalSec)}
        </button>
        {breakButtons.map(([b, c], i) => (
          <button
            key={i}
            type="button"
            className="jump"
            aria-pressed={
              range != null && Math.abs(range[0] - b) < 0.6 && Math.abs(range[1] - c) < 0.6
            }
            onClick={() => onRangeChange([b, c])}
          >
            <b>破防 {i + 1}</b> {clock(b)}–{clock(c)}
          </button>
        ))}
        {range && !matchesBreak && (
          <button
            type="button"
            className="jump"
            aria-pressed="true"
            onClick={() => onRangeChange(range)}
          >
            <b>
              {clock(range[0])}–{clock(range[1])}
            </b>
          </button>
        )}
      </div>
    </section>
  )
}
