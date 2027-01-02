import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
} from '@ui-sdk/react/accordion'
import { FALL_BEFORE } from '../core.ts'
import { clock } from '../format.ts'
import type { Fall } from '../format.ts'

interface FallLogProps {
  falls: Fall[]
  all: number
  labels: string[]
}

const ago = (s: number) => Math.max(0, -s).toFixed(1)

export function FallLog({ falls, all, labels }: FallLogProps) {
  if (all === 0) return null
  if (falls.length === 0) {
    return (
      <section className="band" aria-label="倒下原因">
        <h2 className="band-title">倒下原因</h2>
        <p className="band-meta" style={{ margin: '8px 0 0' }}>
          這段時間沒有人倒下，整場有 {all} 次。
        </p>
      </section>
    )
  }

  return (
    <section className="band" aria-label="倒下原因">
      <div className="band-head">
        <h2 className="band-title">倒下原因</h2>
        <span className="band-meta">倒下前 {FALL_BEFORE} 秒的血量變化</span>
      </div>

      <Accordion className="fall-list" multiple defaultValue={[`fall-${falls[0].index}`]}>
        {falls.map((ev) => (
          <AccordionItem key={ev.index} value={`fall-${ev.index}`} className="fall-item">
            <AccordionHeader className="fall-header">
              <AccordionTrigger className="fall-trigger">
                <span className="fall-trigger-main">
                  <span className="fall-time num">{clock(ev.t)}</span>
                  <span className="fall-who">{labels[ev.who]}</span>
                  <span className="fall-killer">
                    {ev.killer ?? '無攻擊來源（可能為機制）'}
                  </span>
                </span>
                <span className="fall-chevron" aria-hidden="true">
                  ▾
                </span>
              </AccordionTrigger>
            </AccordionHeader>

            <AccordionPanel className="fall-panel">
              {ev.steps.length === 0 ? (
                <p className="band-meta" style={{ margin: '6px 0' }}>
                  倒下前 {FALL_BEFORE} 秒內無傷害紀錄。
                </p>
              ) : (
                <table className="fall-table">
                  <tbody>
                    {ev.steps.map((s, idx) => {
                      const a = ago(s.at)
                      const b = ago(s.to)
                      const timeText = a === b ? `${a} 秒前` : `${a}～${b} 秒前`
                      const isHeal = s.change > 0
                      return (
                        <tr key={idx} data-heal={isHeal ? 'true' : undefined}>
                          <td className="fall-td-ago num">{timeText}</td>
                          <td className="fall-td-from">
                            {s.from}
                            {s.n > 1 && !isHeal ? ` ×${s.n}` : ''}
                          </td>
                          <td className="fall-td-delta num">
                            {isHeal ? '+' : '−'}
                            {Math.abs(s.change).toLocaleString('en-US')}
                          </td>
                          {s.left != null && (
                            <td className="fall-td-left num">
                              剩 {s.left.toLocaleString('en-US')}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </AccordionPanel>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  )
}
