import { useMemo } from 'react'
import { Input, InputClear, InputGroup } from '@ui-sdk/react/input'
import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
} from '@ui-sdk/react/drawer'
import { amount, clock, day, fightTitle, hour, outcomeInfo, percent } from '../format.ts'
import type { AnyHead } from '../format.ts'

interface FightListContentProps {
  list: AnyHead[]
  currentId: string | null
  query: string
  onQueryChange: (next: string) => void
  onSelect: (fight: AnyHead) => void
  /** What stands below the list. */
  foot: string
}

export function FightListContent({
  list,
  currentId,
  query,
  onQueryChange,
  onSelect,
  foot,
}: FightListContentProps) {
  const filtered = useMemo(() => {
    const q = query.trim()
    if (!q) return list
    return list.filter((f) => (fightTitle(f) + (f.class || '')).includes(q))
  }, [list, query])

  const grouped = useMemo(() => {
    const groups: { label: string; items: AnyHead[] }[] = []
    for (const f of filtered) {
      const d = day(f)
      const last = groups[groups.length - 1]
      if (last && last.label === d) last.items.push(f)
      else groups.push({ label: d, items: [f] })
    }
    return groups
  }, [filtered])

  return (
    <>
      <div className="rail-head">
        <div className="rail-title-row">
          <h2 className="rail-title">戰鬥紀錄</h2>
          <span className="rail-count num">{list.length} 場</span>
        </div>
        <InputGroup className="search-group">
          <Input
            type="search"
            className="search-input"
            placeholder="搜尋怪物或職業"
            aria-label="搜尋怪物或職業"
            value={query}
            onValueChange={onQueryChange}
          />
          {query && (
            <InputClear className="search-clear" aria-label="清除搜尋">
              ×
            </InputClear>
          )}
        </InputGroup>
      </div>

      <div className="rail-list" role="region" aria-label="已儲存的戰鬥清單">
        {grouped.length === 0 ? (
          <p className="rail-empty">
            {list.length > 0 ? '沒有符合的紀錄。' : '還沒有紀錄。'}
          </p>
        ) : (
          grouped.map((g) => (
            <div key={g.label}>
              <h3 className="day-heading num">{g.label}</h3>
              {g.items.map((f) => {
                const outcome = outcomeInfo(f)
                const parts = [hour(f), clock(f.seconds), f.class, outcome.label].filter(Boolean)
                const showShare = f.share != null && f.share < 0.995
                return (
                  <button
                    key={f.id ?? f.file ?? `${f.start}`}
                    type="button"
                    className="fight-item"
                    aria-current={f.id === currentId ? 'true' : undefined}
                    onClick={() => onSelect(f)}
                  >
                    <div className="fight-item-top">
                      <span className="fight-item-name">{fightTitle(f)}</span>
                      <span className="fight-item-dps num">{amount(f.dps)}</span>
                    </div>
                    <div className="fight-item-sub">
                      <span className="fight-item-meta num">
                        {parts.map((part, idx) => (
                          <span key={idx}>{part}</span>
                        ))}
                      </span>
                      {showShare && <span className="num">{percent(f.share)}</span>}
                    </div>
                  </button>
                )
              })}
            </div>
          ))
        )}
      </div>

      {foot && <div className="rail-foot">{foot}</div>}
    </>
  )
}

interface MobileFightDrawerProps extends FightListContentProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function MobileFightDrawer({
  open,
  onOpenChange,
  onSelect,
  ...rest
}: MobileFightDrawerProps) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange} side="bottom">
      <DrawerTrigger className="btn mobile-rail-trigger">
        戰鬥紀錄（{rest.list.length}）
      </DrawerTrigger>
      <DrawerBackdrop className="overlay-backdrop" />
      <DrawerContent className="drawer-content" initialFocus="content">
        <div className="drawer-grip" aria-hidden="true" />
        <div className="drawer-head">
          <DrawerTitle className="rail-title">戰鬥紀錄</DrawerTitle>
          <DrawerClose className="dialog-close-x" aria-label="關閉清單">
            ×
          </DrawerClose>
        </div>
        <FightListContent
          {...rest}
          onSelect={(f) => {
            onSelect(f)
            onOpenChange(false)
          }}
        />
      </DrawerContent>
    </Drawer>
  )
}
