import { useCallback, useEffect, useRef, useState } from 'react'
import type { Body } from './core.ts'
import { FightPage } from './FightPage.tsx'
import { fightOf, fightTitle, type AnyHead, type Fight } from './format.ts'
import { FightListContent, MobileFightDrawer } from './parts/FightList.tsx'
import { State, type Trouble } from './parts/State.tsx'
import { BadFight } from './share.ts'
import { Missing, Refused, idIn, openShared, openShell, type List, type Shell } from './source.ts'

type Loading = { fight: Fight | null; trouble: Trouble | null }
const WAITING: Loading = { fight: null, trouble: null }

function troubleOf(e: unknown): Trouble {
  if (e instanceof Missing) return 'missing'
  if (e instanceof BadFight) return e.reason
  if (e instanceof Refused) return e.why === 'gone' || e.why === 'offline' ? e.why : 'busy'
  return 'damaged'
}

/** The fight behind `key`, whichever was asked for last. `open` must not change without the key. */
function useFight(key: string | null, open: (key: string) => Promise<{ head: AnyHead; body: Body }>) {
  const [state, setState] = useState<Loading & { key: string | null }>({ ...WAITING, key: null })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (key === null) return
    let wanted = true
    const show = (next: Loading) => wanted && setState({ ...next, key })
    show(WAITING)
    open(key)
      .then((f) => show({ fight: fightOf(f), trouble: null }))
      .catch((e) => show({ fight: null, trouble: troubleOf(e) }))
    return () => {
      wanted = false
    }
  }, [key, open, attempt])
  const fight = state.key === key ? state.fight : null
  useEffect(() => {
    document.title = fight ? `${fightTitle(fight.head)}｜戰鬥紀錄` : '戰鬥紀錄'
  }, [fight])
  return { ...(state.key === key ? state : WAITING), retry: () => setAttempt((n) => n + 1) }
}

/** Framed by the file on the player's disk. */
export function OwnFights({ app, page }: { app: string; page: string }) {
  const shell = useRef<Shell | null>(null)
  const [list, setList] = useState<List | null>(null)
  const [file, setFile] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [drawer, setDrawer] = useState(false)

  useEffect(() => {
    const opened = openShell(window, (next) => {
      next.fights.sort((a, b) => b.start - a.start)
      setList(next)
      setFile((now) => {
        // A fight that was asked for and is not there is said to be missing, under the name it would have.
        if (next.wish) return next.fights.find((f) => f.id === next.wish)?.file ?? next.wish
        return now ?? next.fights[0]?.file ?? null
      })
    })
    shell.current = opened
    return opened.close
  }, [])

  const open = useCallback((name: string) => shell.current!.fight(name), [])
  const { fight, trouble, retry } = useFight(file, open)
  const nothing = list && file === null ? (list.newer ? 'newer' : 'empty') : null

  const shown = {
    list: list?.fights ?? [],
    currentId: list?.fights.find((f) => f.file === file)?.id ?? null,
    query,
    onQueryChange: setQuery,
    onSelect: (f: AnyHead) => setFile(f.file ?? null),
    foot: list
      ? [
          list.unreadable > 0 && `${list.unreadable} 場無法讀取${list.newer ? '，請重新整理頁面' : ''}`,
          list.folder && `資料夾：${list.folder}`,
        ]
          .filter(Boolean)
          .join('\n')
      : '',
  }
  return (
    <div className="app-shell" data-mode="own">
      <aside className="archive-rail" aria-label="戰鬥紀錄">
        <FightListContent {...shown} />
      </aside>
      <main className="main-scroll">
        <div className="sheet">
          <div className="phone-only">
            <MobileFightDrawer open={drawer} onOpenChange={setDrawer} {...shown} />
          </div>
          {fight ? (
            <FightPage key={file} fight={fight} app={app} page={page} />
          ) : (
            <State trouble={nothing ?? trouble} onRetry={retry} />
          )}
        </div>
      </main>
    </div>
  )
}

/** Opened by a link. */
export function SharedFight({ app }: { app: string }) {
  const [id, setId] = useState(() => idIn(location.hash))
  useEffect(() => {
    const turn = () => setId(idIn(location.hash))
    window.addEventListener('hashchange', turn)
    return () => window.removeEventListener('hashchange', turn)
  }, [])
  const open = useCallback((which: string) => openShared(app, which), [app])
  const { fight, trouble, retry } = useFight(id, open)
  return (
    <div className="app-shell" data-mode="shared">
      <main className="main-scroll">
        <div className="sheet">
          {fight ? <FightPage key={id} fight={fight} app={app} page={null} /> : <State trouble={id ? trouble : 'nothing'} onRetry={retry} />}
        </div>
      </main>
    </div>
  )
}
