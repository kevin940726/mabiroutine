import { useRef, useState } from 'react'
import { Button } from '@ui-sdk/react/button'
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog'
import { Input } from '@ui-sdk/react/input'
import { Switch, SwitchThumb } from '@ui-sdk/react/switch'
import { copyText } from '../copy.ts'
import type { OwnHead } from '../core.ts'
import type { Fight } from '../format.ts'
import { Refused, share, unshare, type Share, type Why } from '../source.ts'

const WORDS: Record<Why, string> = {
  offline: '無法連線，請確認網路連線後重試。',
  busy: '操作太頻繁，請一分鐘後重試。',
  size: '這場戰鬥的資料太大，無法分享。',
  off: '目前無法分享。',
  unfit: '這場戰鬥的資料超出分享格式的限制，無法分享。',
  gone: '連結已失效。',
  failed: '發生錯誤，請稍後重試。',
}
const said = (e: unknown) => WORDS[e instanceof Refused ? e.why : 'failed']

/** The only place from which a fight leaves this PC, and only after the button in it. */
export function ShareButton({ app, page, fight }: { app: string; page: string; fight: Fight }) {
  const named = fight.body.people.some((p) => p.name)
  const [names, setNames] = useState(false)
  const [made, setMade] = useState<Share | null>(null)
  const [notice, setNotice] = useState<{ text: string; bad: boolean } | null>(null)
  const field = useRef<HTMLInputElement | null>(null)
  const addressOf = (s: Share) => `${page}#${s.id}`

  const start = () => {
    setNames(false)
    setMade(null)
    setNotice(null)
  }
  /** The address may still be on its way. */
  const copy = async (address: string | Promise<string>) => {
    const done = await copyText(address, () => field.current)
    setNotice({ text: done ? '已複製連結' : '無法自動複製，請手動複製。', bad: false })
  }
  const create = async () => {
    setNotice(null)
    const upload = share(app, { head: fight.head as OwnHead, body: fight.body }, names)
    try {
      await Promise.all([upload.then(setMade), copy(upload.then(addressOf))])
    } catch (e) {
      setNotice({ text: said(e), bad: true })
    }
  }
  const remove = async () => {
    setNotice(null)
    try {
      await unshare(app, made!)
      start()
      setNotice({ text: '已刪除連結', bad: false })
    } catch (e) {
      setNotice({ text: said(e), bad: true })
    }
  }

  return (
    <Dialog onOpenChange={(open) => open && start()} presentation="auto">
      <DialogTrigger className="btn">分享</DialogTrigger>
      <DialogBackdrop className="overlay-backdrop" />
      <DialogContent className="dialog-content">
        <div className="dialog-head">
          <DialogTitle className="dialog-title">分享</DialogTitle>
          <DialogClose className="dialog-close-x" aria-label="關閉">×</DialogClose>
        </div>
        <DialogDescription className="dialog-desc">
          {made
            ? '連結 90 天後失效。關閉這個視窗後，無法再提前刪除。'
            : '上傳這場戰鬥的數字，包含隊友的職業、傷害與倒下紀錄。拿到連結的人都能查看，同場玩家可能認得出這場戰鬥。'}
        </DialogDescription>

        {named && !made && (
          <label className="switch-row">
            <span>
              <span className="switch-label-text">顯示玩家與隊友的名字</span>
              <span className="switch-hint">關閉時顯示職業</span>
            </span>
            <Switch className="ui-switch" checked={names} onCheckedChange={setNames}>
              <SwitchThumb className="ui-switch-thumb" />
            </Switch>
          </label>
        )}
        {made && (
          <div className="share-link-row">
            <Input ref={field} className="share-url-input" readOnly value={addressOf(made)} aria-label="分享連結" onFocus={(e) => e.currentTarget.select()} />
            <Button className="btn" onClick={() => copy(addressOf(made))}>複製</Button>
          </div>
        )}
        {notice && (
          <p className={notice.bad ? 'share-error' : 'band-meta'} role={notice.bad ? 'alert' : 'status'}>{notice.text}</p>
        )}

        <div className="share-actions">
          {made ? (
            <Button className="btn" data-variant="danger" onClick={remove} pendingAnnouncement="正在刪除連結">
              <span data-show="idle">刪除連結</span>
              <span data-show="pending">刪除中…</span>
            </Button>
          ) : (
            <Button className="btn" data-variant="primary" onClick={create} pendingAnnouncement="正在建立連結">
              <span data-show="idle">建立連結</span>
              <span data-show="pending">建立中…</span>
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
