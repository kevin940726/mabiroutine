import { useMemo, useRef, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/react/segmented-control'
import { copyText } from './copy.ts'
import { highest, rolling, skillsOf, sum, tally } from './core.ts'
import {
  buildPeopleLabels,
  clock,
  day,
  fightTitle,
  hour,
  LINES,
  outcomeInfo,
  skillName,
  type Fight,
} from './format.ts'
import { Chronogram } from './parts/Chart.tsx'
import { FallLog } from './parts/Falls.tsx'
import { PartyLedger } from './parts/Party.tsx'
import { PicturePopover } from './parts/PictureButton.tsx'
import { ShareButton } from './parts/ShareButton.tsx'
import { SkillBreakdown } from './parts/Skills.tsx'
import { VerdictBand } from './parts/Verdict.tsx'

type FightPageProps = {
  fight: Fight
  app: string
  /** The address links to it begin with; null when this is already a shared one. */
  page: string | null
  /** The sample on /link: what can be tried out in a small frame, nothing that saves or sends. */
  demo?: boolean
}

/** One fight. */
export function FightPage({ fight, app, page, demo = false }: FightPageProps) {
  const mode = page === null ? 'shared' : 'own'
  const [who, onWhoChange] = useState(() => Math.max(0, fight.body.people.findIndex((p) => p.me)))
  const [bossOnly, onBossOnlyChange] = useState(false)
  const [range, onRangeChange] = useState<[number, number] | null>(null)
  const [copiedLink, setCopiedLink] = useState(false)
  const [manualCopyUrl, setManualCopyUrl] = useState<string | null>(null)
  const [picStatus, onPicStatus] = useState<string | null>(null)
  const manualCopyRef = useRef<HTMLInputElement | null>(null)

  const onCopySharedUrl = async () => {
    setManualCopyUrl(location.href)
    if (!(await copyText(location.href, () => manualCopyRef.current))) return
    setManualCopyUrl(null)
    setCopiedLink(true)
    setTimeout(() => setCopiedLink(false), 2200)
  }

  const { head, body, hits: allRows, broken } = fight
  const safeWho = who < body.people.length ? who : 0
  const [from, to] = range ?? [0, head.seconds]
  const spanSeconds = Math.max(1, to - from)

  const scopedHits = useMemo(
    () => (bossOnly ? allRows.filter((h) => h.target === 0) : allRows),
    [allRows, bossOnly],
  )

  const insideHits = useMemo(
    () => (range ? scopedHits.filter((h) => h.t >= from && h.t <= to) : scopedHits),
    [scopedHits, range, from, to],
  )

  const { rows, total, rest } = useMemo(
    () => tally(insideHits, body.people.length, spanSeconds, head.incomplete),
    [insideHits, body.people.length, spanSeconds, head.incomplete],
  )

  const order = useMemo(
    () =>
      rows
        .map((_, i) => i)
        .sort((x, y) => (rows[y].damage ?? -1) - (rows[x].damage ?? -1)),
    [rows],
  )

  const shownPlayers = useMemo(() => {
    const top = order.slice(0, LINES)
    const own = body.people.findIndex((p) => p.me)
    for (const w of [own, safeWho]) if (w >= 0 && !top.includes(w)) top.push(w)
    return top
  }, [order, safeWho, body.people])

  const hasAnyNames = useMemo(() => body.people.some((p) => Boolean(p.name)), [body.people])
  const labels = useMemo(() => buildPeopleLabels(body.people, false), [body.people])

  const currentRow = rows[safeWho]
  const player = body.people[safeWho]
  const meIdx = useMemo(() => body.people.findIndex((p) => p.me), [body.people])
  const several = rows.length > 1
  const mainTarget = body.targets[0]
  const singleBoss = Boolean(
    mainTarget && !head.target.pack && !mainTarget.object && mainTarget.max > 0,
  )
  const singleBossMultiTarget = singleBoss && body.targets.length > 1

  const brokenSeconds = sum(broken, ([a, z]) => Math.max(0, Math.min(z, to) - Math.max(a, from)))
  const fallsOf = (w: number) =>
    fight.falls.filter((f) => f.who === w && f.t >= from && f.t <= to).map((f) => f.t)
  const playerFalls = fallsOf(safeWho)

  const onMainDamage = useMemo(
    () => sum(currentRow.hits, (h) => (h.target === 0 ? h.amount || 0 : 0)),
    [currentRow.hits],
  )

  // Of the whole fight, whatever stretch or target is chosen.
  const best10s = useMemo(
    () => highest(rolling(allRows.filter((h) => h.who === safeWho), head.seconds), 0),
    [allRows, safeWho, head.seconds],
  )

  const skills = useMemo(
    () => skillsOf(currentRow.hits, (id) => skillName(body, id)),
    [currentRow.hits, body],
  )


  const outcome = outcomeInfo(head)
  const dateClock = [day(head), hour(head)].filter(Boolean).join(' ')
  const partyText = head.party
    ? `${head.party} 人隊伍`
    : several
      ? `同場 ${rows.length} 人`
      : '單人'

  const meWord = mode === 'shared' ? '分享者' : '我'
  const other = meIdx >= 0 && safeWho !== meIdx

  return (
    <>
      <div className="fight-header">
        <div className="fight-title-block">
          <h1 className="fight-title">{fightTitle(head)}</h1>
          <div className="fight-meta num">
            {outcome.label && (
              <span className="outcome" data-tone={outcome.tone}>
                {outcome.label}
              </span>
            )}
            <span>{clock(head.seconds)}</span>
            <span>{partyText}</span>
            {dateClock && <span>{dateClock}</span>}
          </div>
        </div>

        {!demo && (
          <div className="header-actions">
            <PicturePopover
              fight={fight}
              who={safeWho}
              bossOnly={bossOnly}
              range={range}
              hasAnyNames={hasAnyNames}
              onDirectStatus={onPicStatus}
            />
            {page !== null ? (
              <ShareButton app={app} page={page} fight={fight} />
            ) : (
              <Button className="btn" onClick={onCopySharedUrl}>
                {copiedLink ? '已複製連結' : '複製連結'}
              </Button>
            )}
          </div>
        )}
      </div>

      {manualCopyUrl && (
        <div className="copy-fallback" role="status">
          <label className="copy-fallback-label" htmlFor="manual-copy-url">
            無法自動複製，請手動複製：
          </label>
          <input
            id="manual-copy-url"
            ref={manualCopyRef}
            className="copy-fallback-input"
            readOnly
            value={manualCopyUrl}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}

      {picStatus && (
        <p className="action-status" role="status" aria-live="polite">
          {picStatus}
        </p>
      )}

      {head.incomplete && (
        <p className="notice-inline">部分傷害缺漏，不顯示佔比。</p>
      )}

      {singleBossMultiTarget && mainTarget && !demo && (
        <div className="scope-bar">
          <SegmentedControl
            className="segmented"
            aria-label="傷害目標範圍"
            value={bossOnly ? 'boss' : 'all'}
            onValueChange={(v) => onBossOnlyChange(v === 'boss')}
          >
            <SegmentedControlIndicator className="segmented-indicator" />
            <SegmentedControlItem value="all" className="segmented-item">
              全部目標
            </SegmentedControlItem>
            <SegmentedControlItem value="boss" className="segmented-item">
              只看{mainTarget.name}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>
      )}

      <VerdictBand
        player={player}
        playerLabel={labels[safeWho]}
        meWord={player.me ? meWord : null}
        bossOnly={bossOnly}
        row={currentRow}
        rank={order.indexOf(safeWho) + 1}
        several={several}
        best10s={best10s}
        mainTarget={mainTarget}
        singleBossMultiTarget={singleBossMultiTarget}
        onMainDamage={onMainDamage}
        brokenSeconds={brokenSeconds}
        spanSeconds={spanSeconds}
        playerFalls={playerFalls}
      />

      <Chronogram
        fight={fight}
        scopedHits={scopedHits}
        shownPlayers={shownPlayers}
        who={safeWho}
        labels={labels}
        meIdx={meIdx}
        range={range}
        onRangeChange={onRangeChange}
      />

      {several && (
        <PartyLedger
          people={body.people}
          labels={labels}
          meWord={meWord}
          rows={rows}
          order={order}
          total={total}
          rest={rest}
          seconds={spanSeconds}
          who={safeWho}
          hasBreaks={brokenSeconds > 0}
          fallsCountOf={(w) => fallsOf(w).length}
          onSelectPlayer={onWhoChange}
          demo={demo}
        />
      )}

      {!demo && (
        <>
          {skills.length > 0 && (
            <SkillBreakdown
              playerLabel={labels[safeWho]}
              me={player.me}
              skills={skills}
              seconds={spanSeconds}
              span={[from, to]}
              broken={broken}
            />
          )}

          <FallLog
            falls={fight.falls.filter((f) => f.t >= from && f.t <= to)}
            all={fight.falls.length}
            labels={labels}
          />

          <p className="foot">
            {mode === 'shared'
              ? '玩家分享的戰鬥紀錄，內容未經驗證，90 天後自動刪除。'
              : '紀錄僅存於本機，按「分享」才會上傳。'}
          </p>
        </>
      )}

      {(other || range) && !demo && (
        <div className="now" role="status">
          <span>
            {other && <b>{labels[safeWho]}</b>}
            {range && (
              <b className="num">
                {clock(from)}–{clock(to)}
              </b>
            )}
          </span>
          {other && (
            <button type="button" onClick={() => onWhoChange(meIdx)}>
              回到{meWord}
            </button>
          )}
          {range && (
            <button type="button" onClick={() => onRangeChange(null)}>
              回到整場
            </button>
          )}
        </div>
      )}
    </>
  )
}
