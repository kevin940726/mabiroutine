import type { ReactNode } from 'react'
import { PROCS } from '../core.ts'
import { amount, clock, exactText, HEALERS, percent } from '../format.ts'
import type { Body, Person, Row } from '../core.ts'
import { Amt } from './Amt.tsx'

interface VerdictBandProps {
  player: Person
  playerLabel: string
  meWord: string | null
  bossOnly: boolean
  row: Row
  rank: number
  several: boolean
  best10s: number
  mainTarget: Body['targets'][number]
  singleBossMultiTarget: boolean
  onMainDamage: number
  brokenSeconds: number
  spanSeconds: number
  playerFalls: number[]
}

export function VerdictBand(p: VerdictBandProps) {
  const { player, row, several } = p
  const healer = player.class != null && HEALERS.has(player.class)
  const facts: [string, ReactNode, string][] = [
    [
      '累積傷害',
      <Amt key="n" n={row.damage} />,
      several
        ? [row.share != null && `佔 ${percent(row.share)}`, `第 ${p.rank} 名`]
            .filter(Boolean)
            .join('，')
        : '',
    ],
  ]
  if (p.singleBossMultiTarget && !p.bossOnly && p.mainTarget) {
    facts.push([
      '對首領',
      <Amt key="n" n={row.damage == null ? null : p.onMainDamage} />,
      `首領血量 ${percent(p.onMainDamage / p.mainTarget.max)}`,
    ])
  }
  if (p.brokenSeconds > 0) {
    facts.push([
      '破防期間傷害',
      percent(row.broken),
      `破防佔 ${percent(p.brokenSeconds / p.spanSeconds)}`,
    ])
  }
  facts.push([
    '倒下',
    `${p.playerFalls.length} 次`,
    p.playerFalls.map((t) => clock(t)).join('、'),
  ])

  return (
    <section className="verdict" aria-label="戰鬥總覽數字">
      <div className="hero">
        <div className="hero-who" data-me={player.me || undefined}>
          <span className="hero-who-name">{p.playerLabel}</span>
          {p.meWord && <span className="hero-who-tag">{p.meWord}</span>}
        </div>
        <div className="hero-n num" title={exactText(row.dps)}>
          <Amt n={row.dps} />
        </div>
        <div className="hero-note num">
          每秒傷害
          {healer ? '，未含治療' : <>，整場最高 10 秒 {amount(p.best10s)}</>}
        </div>
      </div>

      <dl className="facts num">
        {facts.map(([k, v, note]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
            <dd className="note">{note}</dd>
          </div>
        ))}
      </dl>

      <dl className="facts rates num" aria-label="觸發率">
        {PROCS.map((k, i) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{percent(row.rates[i], 1)}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
