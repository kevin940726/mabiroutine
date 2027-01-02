import { useState } from 'react'
import { PROCS } from '../core.ts'
import { exactText, percent } from '../format.ts'
import type { Person, Row } from '../core.ts'
import { Amt } from './Amt.tsx'

interface PartyLedgerProps {
  people: Person[]
  labels: string[]
  meWord: string
  rows: Row[]
  order: number[]
  total: number
  rest: number
  seconds: number
  who: number
  hasBreaks: boolean
  fallsCountOf: (w: number) => number
  onSelectPlayer: (w: number) => void
  /** The list of skills is not on the page. */
  demo?: boolean
}

const FOLD_AT = 10

export function PartyLedger({
  people,
  labels,
  meWord,
  rows,
  order,
  total,
  rest,
  seconds,
  who,
  hasBreaks,
  fallsCountOf,
  onSelectPlayer,
  demo = false,
}: PartyLedgerProps) {
  const [expanded, setExpanded] = useState(false)
  const top = rows[order[0]]?.damage || 1
  const crowd = order.length > FOLD_AT
  const meIdx = people.findIndex((p) => p.me)
  const visible =
    crowd && !expanded
      ? order.filter((w, i) => i < FOLD_AT || w === who || w === meIdx)
      : order

  const bar = (w: number) => (
    <div
      className="dmg-bar-fill"
      data-accent={people[w].me ? 'gold' : undefined}
      style={{ width: `${(((rows[w].damage || 0) / top) * 100).toFixed(1)}%` }}
    />
  )

  const name = (w: number) => (
    <>
      <span className="player-name" data-me={people[w].me || undefined}>
        {labels[w]}
      </span>
      <span className="player-class">
        {people[w].me ? meWord : people[w].name ? people[w].class : ''}
      </span>
    </>
  )

  return (
    <section className="band" aria-label="隊伍與同場玩家傷害">
      <div className="band-head">
        <h2 className="band-title">{order.length > 8 ? `同場 ${order.length} 人` : '隊伍'}</h2>
        <span className="band-meta">點選玩家查看明細</span>
      </div>

      <table className="ledger-table">
        <colgroup>
          <col className="c-rank" />
          <col className="c-who" />
          <col />
          <col className="c-n" />
          <col className="c-n" />
          <col className="c-p" />
          <col className="c-g" />
          <col className="c-r" />
          <col className="c-r" />
          <col className="c-r" />
          <col className="c-b" />
          <col className="c-f" />
        </colgroup>
        <thead>
          <tr>
            <th className="col-rank" aria-label="名次" />
            <th className="col-left">玩家</th>
            <th className="col-bar" aria-label="傷害比例" />
            <th>每秒</th>
            <th>累積</th>
            <th>佔比</th>
            {PROCS.map((label, i) => (
              <th key={label} className={i ? '' : 'gap'}>
                {label}
              </th>
            ))}
            <th className="gap">{hasBreaks ? '破防期間' : ''}</th>
            <th>倒下</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((w) => {
            const r = rows[w]
            const falls = fallsCountOf(w)
            return (
              <tr
                key={w}
                className="ledger-row"
                aria-selected={w === who}
                tabIndex={0}
                onClick={() => onSelectPlayer(w)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectPlayer(w)
                  }
                }}
              >
                <td className="col-rank num">{order.indexOf(w) + 1}</td>
                <td className="col-left" title={labels[w]}>
                  {name(w)}
                </td>
                <td className="col-bar">{bar(w)}</td>
                <td className="val-strong num" title={exactText(r.dps)}>
                  <Amt n={r.dps} />
                </td>
                <td className="num" title={exactText(r.damage)}>
                  <Amt n={r.damage} />
                </td>
                <td className="num">{percent(r.share)}</td>
                {r.rates.map((x, i) => (
                  <td key={i} className={'val-dim num' + (i ? '' : ' gap')}>
                    {percent(x)}
                  </td>
                ))}
                <td className="val-dim num gap">{hasBreaks ? percent(r.broken) : ''}</td>
                <td className="num">{falls || ''}</td>
              </tr>
            )
          })}
          {rest > 0 && (
            <tr className="ledger-rest" title="怪物有扣血但無來源紀錄">
              <td />
              <td className="col-left">未歸屬</td>
              <td />
              <td className="num">
                <Amt n={rest / seconds} />
              </td>
              <td className="num">
                <Amt n={rest} />
              </td>
              <td className="num">{percent(rest / (total + rest))}</td>
              <td colSpan={6} />
            </tr>
          )}
          <tr className="ledger-sum">
            <td />
            <td className="col-left">合計</td>
            <td />
            <td className="num">
              <Amt n={(total + rest) / seconds} />
            </td>
            <td className="num">
              <Amt n={total + rest} />
            </td>
            <td colSpan={7} />
          </tr>
        </tbody>
      </table>

      <div className="mobile-ledger">
        {visible.map((w) => {
          const r = rows[w]
          const falls = fallsCountOf(w)
          const on = w === who
          return (
            <div key={w} className="p-row" data-on={on || undefined}>
              <button
                type="button"
                className="p-main"
                aria-expanded={on}
                onClick={() => onSelectPlayer(w)}
              >
                <span className="p-rank num">{order.indexOf(w) + 1}</span>
                <span className="p-name">
                  {name(w)}
                  {falls > 0 && <span className="p-fall num">✕ {falls}</span>}
                </span>
                <span className="p-dps num">
                  <Amt n={r.dps} />
                </span>
                <span className="p-share num">{percent(r.share)}</span>
                <span className="p-bar">{bar(w)}</span>
              </button>
              {on && (
                <div className="p-more num">
                  <dl className="p-more-grid">
                    <div>
                      <dt>累積</dt>
                      <dd>
                        <Amt n={r.damage} />
                      </dd>
                    </div>
                    {hasBreaks && (
                      <div>
                        <dt>破防期間</dt>
                        <dd>{percent(r.broken)}</dd>
                      </div>
                    )}
                    {PROCS.map((k, i) => (
                      <div key={k}>
                        <dt>{k}</dt>
                        <dd>{percent(r.rates[i])}</dd>
                      </div>
                    ))}
                  </dl>
                  {!demo && (
                    <button
                      type="button"
                      className="p-go"
                      onClick={() =>
                        document.getElementById('skills')?.scrollIntoView({ block: 'start' })
                      }
                    >
                      看技能
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}
        <div className="p-sum num">
          <span>合計{rest > 0 && '（含未歸屬）'}</span>
          <span>
            <Amt n={(total + rest) / seconds} />
          </span>
        </div>
      </div>

      {crowd && (
        <button
          type="button"
          className="expand-row-btn"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? '只看前 10 名' : `顯示全部 ${order.length} 人`}
        </button>
      )}
    </section>
  )
}
