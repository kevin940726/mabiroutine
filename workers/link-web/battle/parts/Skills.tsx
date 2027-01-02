import { useLayoutEffect, useRef, useState } from 'react'
import { PROCS, sum } from '../core.ts'
import { buildFlushTicks, amount as amountText, clock, exactText, percent, SKILLS_TOP } from '../format.ts'
import type { SkillRow } from '../core.ts'
import { Amt } from './Amt.tsx'

interface SkillBreakdownProps {
  playerLabel: string
  me: boolean
  skills: SkillRow[]
  seconds: number
  span: [number, number]
  broken: [number, number][]
}

export function SkillBreakdown({
  playerLabel,
  me,
  skills,
  seconds,
  span,
  broken,
}: SkillBreakdownProps) {
  const [showAll, setShowAll] = useState(false)
  const [openSkill, setOpenSkill] = useState<string | null>(null)
  const lanesRef = useRef<HTMLDivElement | null>(null)
  const [W, setW] = useState(960)

  useLayoutEffect(() => {
    const el = lanesRef.current
    if (!el) return
    const check = () => el.clientWidth && setW(el.clientWidth)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const compact = W < 600

  const totalDamage = sum(skills, (s) => s.damage) || 1
  const topDamage = skills[0].damage || 1
  const visible = showAll ? skills : skills.slice(0, SKILLS_TOP)
  const more = showAll ? [] : skills.slice(SKILLS_TOP)
  const moreDamage = sum(more, (s) => s.damage)

  const timelineSkills = skills.filter((s) => !s.other).slice(0, 8)
  const spanLen = Math.max(0.5, span[1] - span[0])

  const rowH = 34
  const lanesH = timelineSkills.length * rowH
  const laneX = (t: number) => (W * (t - span[0])) / spanLen
  const xTicks = buildFlushTicks(span[0], span[1], W, 0, compact)

  return (
    <section className="band" id="skills" aria-label={`${playerLabel}的技能傷害`}>
      <div className="band-head">
        <h2 className="band-title">{playerLabel}的技能</h2>
        <span className="band-meta num">{skills.length} 項</span>
      </div>

      {/* Desktop clean table */}
      <table className="ledger-table skills">
        <colgroup>
          <col className="c-name" />
          <col />
          <col className="c-n" />
          <col className="c-n" />
          <col className="c-p" />
          <col className="c-g" />
          <col className="c-r" />
          <col className="c-r" />
          <col className="c-r" />
          <col className="c-x1" />
          <col className="c-x2" />
          <col className="c-x2" />
        </colgroup>
        <thead>
          <tr>
            <th className="col-left">技能</th>
            <th className="col-bar" aria-label="傷害比例" />
            <th>每秒</th>
            <th>累積</th>
            <th>佔比</th>
            {PROCS.map((label, i) => (
              <th key={label} className={i ? '' : 'gap'}>
                {label}
              </th>
            ))}
            <th className="gap">命中</th>
            <th>平均</th>
            <th>最高</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((s) => (
            <tr key={s.name}>
              <td className="col-left val-strong" title={s.name}>
                {s.name}
              </td>
              <td className="col-bar">
                <div className="dmg-bar-track">
                  <div
                    className="dmg-bar-fill"
                    data-accent={me ? 'gold' : undefined}
                    style={{ width: `${((s.damage / topDamage) * 100).toFixed(1)}%` }}
                  />
                </div>
              </td>
              <td className="val-strong num" title={exactText(s.damage / seconds)}>
                <Amt n={s.damage / seconds} />
              </td>
              <td className="num" title={exactText(s.damage)}>
                <Amt n={s.damage} />
              </td>
              <td className="num">{percent(s.damage / totalDamage)}</td>
              {s.rates.map((r, i) => (
                <td key={i} className={'val-dim num' + (i ? '' : ' gap')}>
                  {percent(r)}
                </td>
              ))}
              <td className="val-dim num gap">{s.hits.length}</td>
              <td className="val-dim num">
                <Amt n={s.damage / s.hits.length} />
              </td>
              <td className="val-dim num">
                <Amt n={s.high} />
              </td>
            </tr>
          ))}

          {more.length > 0 && (
            <tr className="ledger-sum">
              <td className="col-left">其餘 {more.length} 項</td>
              <td />
              <td className="num" title={exactText(moreDamage / seconds)}>
                <Amt n={moreDamage / seconds} />
              </td>
              <td className="num" title={exactText(moreDamage)}>
                <Amt n={moreDamage} />
              </td>
              <td className="num">{percent(moreDamage / totalDamage)}</td>
              <td colSpan={7} />
            </tr>
          )}
        </tbody>
      </table>

      {/* Mobile expandable skill ledger: tap a skill row to open 累積 and 強擊/連擊/追擊 */}
      <div className="mobile-ledger">
        {visible.map((s) => {
          const isOpen = openSkill === s.name
          return (
            <div className="m-row" key={s.name} data-on={isOpen || undefined}>
              <button
                type="button"
                className="m-skill-btn"
                aria-expanded={isOpen}
                onClick={() => setOpenSkill(isOpen ? null : s.name)}
              >
                <div className="m-row-top">
                  <span className="m-row-name">{s.name}</span>
                  <div className="m-row-nums num">
                    <span className="m-row-primary">
                      <Amt n={s.damage / seconds} />
                    </span>
                    <span className="m-row-share">{percent(s.damage / totalDamage)}</span>
                  </div>
                </div>
                <div className="m-row-bar">
                  <div
                    className="dmg-bar-fill"
                    data-accent={me ? 'gold' : undefined}
                    style={{ width: `${((s.damage / topDamage) * 100).toFixed(1)}%` }}
                  />
                </div>
                <div className="m-row-meta num">
                  <span>{s.hits.length} 次</span>
                  <span>平均 {amountText(s.damage / s.hits.length)}</span>
                  <span>最高 {amountText(s.high)}</span>
                  {s.rates[0] != null && <span>暴擊 {percent(s.rates[0])}</span>}
                </div>
              </button>
              {isOpen && (
                <div className="m-skill-more num">
                  <dl className="p-more-grid">
                    <div>
                      <dt>累積</dt>
                      <dd>
                        <Amt n={s.damage} />
                      </dd>
                    </div>
                    {PROCS.map((k, i) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{percent(s.rates[i])}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}
            </div>
          )
        })}

        {more.length > 0 && (
          <div className="m-row m-row-static">
            <div className="m-row-top">
              <span className="val-dim">其餘 {more.length} 項</span>
              <div className="m-row-nums num val-dim">
                <span>
                  <Amt n={moreDamage / seconds} />
                </span>
                <span className="m-row-share">{percent(moreDamage / totalDamage)}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {skills.length > SKILLS_TOP && (
        <button
          type="button"
          className="expand-row-btn"
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? `只看前 ${SKILLS_TOP} 項` : `顯示全部 ${skills.length} 項`}
        </button>
      )}

      {timelineSkills.length > 0 && (
        <div className="lanes-wrap" ref={lanesRef}>
          <div className="lanes-head">
            <h3 className="lanes-title">技能時間軸</h3>
            <span className="band-meta num">
              {clock(span[0])}–{clock(span[1])}
            </span>
          </div>
          <svg
            className="lanes-svg"
            viewBox={`0 0 ${W} ${lanesH + 22}`}
            height={lanesH + 22}
            role="img"
            aria-label={`${playerLabel}的技能時間軸`}
          >
            {broken
              .filter(([a, z]) => z > span[0] && a < span[1])
              .map(([a, z], i) => {
                const x1 = laneX(Math.max(a, span[0]))
                const x2 = laneX(Math.min(z, span[1]))
                return (
                  <rect
                    key={`lb-${i}`}
                    x={x1}
                    y={0}
                    width={Math.max(2, x2 - x1)}
                    height={lanesH}
                    fill="#1f1f1f"
                  />
                )
              })}

            {timelineSkills.map((s, idx) => {
              const topY = idx * rowH
              let last = -9
              const marks: number[] = []
              for (let k = 0; k < s.hits.length; k++) {
                const t = s.hits[k].t
                if (t - last >= 0.4) {
                  last = t
                  marks.push(t)
                }
              }
              return (
                <g key={s.name}>
                  <text x={0} y={topY + 12} fill="#a1a1a1" fontSize={13}>
                    {s.name}
                  </text>
                  {marks.map((t, mi) => (
                    <rect
                      key={mi}
                      x={Math.max(0, Math.min(W - 2, laneX(t) - 1))}
                      y={topY + 17}
                      width={2}
                      height={11}
                      fill={me ? '#e0a020' : '#d4d4d4'}
                    />
                  ))}
                </g>
              )
            })}

            {xTicks.map((t, idx) => {
              const isFirst = idx === 0
              const isLast = idx === xTicks.length - 1
              return (
                <text
                  key={`lt-${t}-${idx}`}
                  x={isFirst ? 0 : isLast ? W : laneX(t)}
                  y={lanesH + 17}
                  textAnchor={isFirst ? 'start' : isLast ? 'end' : 'middle'}
                  fill="#a1a1a1"
                  fontSize={12}
                >
                  {clock(t)}
                </text>
              )
            })}
          </svg>
        </div>
      )}
    </section>
  )
}
