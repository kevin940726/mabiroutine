import { createRoot } from 'react-dom/client'
import { OwnFights, SharedFight } from './App.tsx'
import { mayDraw } from './source.ts'

/** Set by the build: where /api is, and the address a shared link begins with. */
declare const __APP__: string
declare const __PAGE__: string

// `self.origin`, not `location.origin`: only the first says "null" in a locked page.
if (mayDraw(self.origin, __APP__))
  createRoot(document.getElementById('root')!).render(
    window.parent === window ? <SharedFight app={__APP__} /> : <OwnFights app={__APP__} page={__PAGE__} />,
  )
