import { createRoot } from 'react-dom/client'
import type { Body, OwnHead } from './core.ts'
import { FightPage } from './FightPage.tsx'
import { fightOf } from './format.ts'
import { mayDraw } from './source.ts'

/** Set by the build: the made-up fight of landing/fights.mjs. This page asks for nothing and sends nothing. */
declare const __FIGHT__: { head: OwnHead; body: Body }
declare const __APP__: string

if (mayDraw(self.origin, __APP__))
  createRoot(document.getElementById('root')!).render(
    <div className="app-shell" data-mode="demo">
      <main className="main-scroll">
        <div className="sheet">
          <FightPage fight={fightOf(__FIGHT__)} app="" page="" demo />
        </div>
      </main>
    </div>,
  )
