import { useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '@ui-sdk/react/popover'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { day, fightTitle } from '../format.ts'
import type { Fight } from '../format.ts'
import { renderFightPicture } from '../picture.ts'

interface PicturePopoverProps {
  fight: Fight
  who: number
  bossOnly: boolean
  range: [number, number] | null
  hasAnyNames: boolean
  onDirectStatus?: (msg: string | null) => void
}

export function PicturePopover({
  fight,
  who,
  bossOnly,
  range,
  hasAnyNames,
  onDirectStatus,
}: PicturePopoverProps) {
  const [open, setOpen] = useState(false)
  const [includeNames, setIncludeNames] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  const reportStatus = (msg: string | null, direct: boolean) => {
    setStatus(msg)
    if (direct && onDirectStatus) onDirectStatus(msg)
  }

  const runExport = async (mode: 'copy' | 'download', withNames: boolean, direct: boolean) => {
    reportStatus(null, direct)
    // Promised, not awaited: a browser lets a page copy only while the click counts.
    const picture = renderFightPicture({ fight, who, bossOnly, range, includeNames: withNames })
    const saveAsFile = async () => {
      const url = URL.createObjectURL(await picture)
      const a = document.createElement('a')
      a.href = url
      a.download = `${fightTitle(fight.head)} ${day(fight.head).replace('/', '-')}.png`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
    }
    try {
      if (mode === 'download') {
        await saveAsFile()
        reportStatus('已下載圖片', direct)
        return
      }
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })])
        reportStatus('已複製圖片', direct)
      } catch {
        await saveAsFile()
        reportStatus('無法複製，已改為下載圖片。', direct)
      }
    } catch {
      reportStatus('無法製作圖片', direct)
    }
  }

  if (!hasAnyNames) {
    return (
      <Button
        className="btn"
        onClick={() => runExport('copy', false, true)}
        pendingAnnouncement="正在製作圖片"
      >
        <span data-show="idle">複製圖片</span>
        <span data-show="pending">製作中…</span>
      </Button>
    )
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) {
          setIncludeNames(false)
          setStatus(null)
        }
      }}
    >
      <PopoverTrigger className="btn">複製圖片</PopoverTrigger>
      <PopoverContent className="popover-content" side="bottom" align="end" sideOffset={6}>
        <PopoverTitle className="popover-title">複製圖片</PopoverTitle>
        <label className="switch-row">
          <span>
            <span className="switch-label-text">顯示玩家名字</span>
            <span className="switch-hint">關閉時顯示職業</span>
          </span>
          <Switch
            className="ui-switch"
            checked={includeNames}
            onCheckedChange={setIncludeNames}
          >
            <SwitchThumb className="ui-switch-thumb" />
          </Switch>
        </label>

        <div className="share-actions">
          <Button
            className="btn"
            data-variant="ghost"
            onClick={() => runExport('download', includeNames, false)}
          >
            <span data-show="idle">下載</span>
            <span data-show="pending">製作中…</span>
          </Button>
          <Button
            className="btn"
            data-variant="primary"
            onClick={() => runExport('copy', includeNames, false)}
          >
            <span data-show="idle">複製圖片</span>
            <span data-show="pending">製作中…</span>
          </Button>
        </div>

        {status && (
          <p className="popover-status" role="status" aria-live="polite">
            {status}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
