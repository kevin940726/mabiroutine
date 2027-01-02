import { Button } from '@ui-sdk/react/button'

export type Trouble = 'empty' | 'missing' | 'damaged' | 'newer' | 'gone' | 'offline' | 'busy' | 'nothing'
const again = '重試'
const WORDS: Record<Trouble, [title: string, text: string, action?: string]> = {
  empty: ['還沒有戰鬥紀錄', '開啟「DPS 顯示」後，首領戰、計時測試與超過 30 秒的戰鬥會自動記錄。'],
  missing: ['找不到這場戰鬥', '檔案可能已刪除或移動。'],
  damaged: ['無法讀取這場戰鬥', '檔案已損壞。'],
  newer: ['需要重新整理頁面', '這場戰鬥由較新的版本記錄。', '重新整理'],
  gone: ['連結已失效', '分享的戰鬥會在 90 天後刪除，也可能已由分享者刪除。'],
  offline: ['無法連線', '請確認網路連線。', again],
  busy: ['暫時無法讀取', '請稍後重試。', again],
  nothing: ['沒有指定戰鬥', '請開啟完整的分享連結。自己的戰鬥請從 MabiRoutine Link 開啟。'],
}

export function State({ trouble, onRetry }: { trouble: Trouble | null; onRetry: () => void }) {
  if (!trouble) return <p className="state-panel band-meta" role="status">讀取中…</p>
  const [title, text, action] = WORDS[trouble]
  return (
    <div className="state-panel" role="status">
      <h1 className="state-title">{title}</h1>
      <p className="state-body">{text}</p>
      {action && (
        <Button className="btn" onClick={trouble === 'newer' ? () => location.reload() : onRetry}>
          {action}
        </Button>
      )}
    </div>
  )
}
