import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    // Item art: `public/items/*+.webp` must be requested as `%2B` in production
    // (Vercel 404s a literal `+`, normalizing it to a space — measured against
    // the PR preview), but Vite's dev static layer does not decode `%2B` and
    // answers the SPA fallback, so the encoded path silently misses in dev too.
    // The content-addressed copies under `public/art/` have the same filename
    // shape. Rewrite `%2B` back to `+` before the static middleware so dev
    // resolves the same URL production does and the app can stay server-agnostic.
    // This hook is dev-only, so builds are untouched.
    {
      name: 'decode-encoded-plus-in-art-paths',
      configureServer(server) {
        server.middlewares.use((req, _res, next) => {
          if (req.url?.startsWith('/items/') || req.url?.startsWith('/art/')) req.url = req.url.replace(/%2B/gi, '+')
          next()
        })
      },
    },
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: 'auto',
      manifest: false, // hand-owned public/manifest.webmanifest
      workbox: {
        globPatterns: ['**/*.{js,css,html,png,ico,webmanifest}'],
        // Reminder tap deep-link (public/sw-push.js): notificationclick
        // focuses/opens the app at ?task=&chars=. Precached like any hashed
        // asset, so tap handling versions with the shell.
        //
        // Inlined after the build by scripts/inline-sw.mjs.
        importScripts: [],
        // index.html excluded on purpose (with npc-raw source art), and the
        // fallback disabled below: TWO generateSW defaults would otherwise
        // shadow the NetworkFirst navigate route and pin every load to the
        // active SW's shell (proven by E2E: reload-after-deploy rendered the
        // old rev) — (1) a navigateFallback NavigationRoute registers before
        // runtime routes, and (2) the precache route maps "/" → precached
        // index.html via its directoryIndex default. Worse, (1) with (2)
        // removed throws at SW startup (createHandlerBoundToURL on a
        // non-precached URL), killing every route after it. navigateFallback
        // must be "" (not omitted: the plugin defaults it back to
        // index.html; not undefined: a ??-merge would resurrect the default).
        // Without both, "/" falls through to NetworkFirst. Offline
        // navigations fall back to the runtime 'pages' cache (populated on
        // every online visit) — only a first-visit-while-offline has nothing
        // to show.
        globIgnores: [
          '**/npc-raw/**',
          // Inlined into dist/sw.js by scripts/inline-sw.mjs. The files stay in
          // public/ so a pre-inline client can still import them during the
          // transition, but the new worker must not precache them: nothing
          // requests them after the inline.
          'sw-push.js',
          'sw-budget.js',
          // Pre-rename clients still fall back to /npc/placeholder.png, so the
          // file is kept in public/ as a compat shim (see the 2026-10-12
          // changelog entry and `pnpm test:fallbacks`); nothing in this build
          // requests it, so it stays out of the precache.
          '**/npc/placeholder.png',
          // iOS startup splash: 32 files, fetched directly by iOS on install
          // (cached by the OS) — precaching them would bloat every SW update
          // for art no in-app route ever requests.
          '**/splash/**',
          'index.html',
          '404.html',
        ],
        navigateFallback: "",
        navigationPreload: true, // fetch starts during SW boot, hides the RTT
        // Prompt mode owns activation timing (updateSW(false) on waiting):
        // in-SW skipWaiting would race workbox-window's 200ms
        // waiting-detection, making the armed absence-reload flaky (waiting
        // sometimes never fires).
        skipWaiting: false,
        clientsClaim: true,
        cleanupOutdatedCaches: true,
        inlineWorkboxRuntime: true,
        runtimeCaching: [
          {
            // MabiRoutine Link's pages (vercel.json rewrites) are another app:
            // never kept here, or an old page with its old headers would answer
            // on a slow network. A route all the same, so the navigation
            // preload is used instead of asking twice. Before the next one.
            urlPattern: ({ request, url }) => request.mode === 'navigate' && /^\/link(\/|$)/.test(url.pathname),
            handler: 'NetworkOnly',
          },
          {
            // HTML navigations: network first (4s timeout → cache), so a
            // deploy renders fresh on next load instead of stale-then-reload.
            // fetchOptions reload: revalidate even when host/CDN headers
            // would allow a cached copy (304 when unchanged, so ~free).
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: { cacheName: 'pages', networkTimeoutSeconds: 4, fetchOptions: { cache: "reload" } },
          },
          {
            // Hashed build assets: cache-first. Safe by construction — a new
            // build mints new filenames, so stale entries are unreachable.
            urlPattern: ({ url }) => url.pathname.startsWith('/assets/'),
            handler: 'CacheFirst',
            options: { cacheName: 'hashed-assets' },
          },
          {
            // The fallback portrait itself: without this the /npc/ SWR route
            // refetches it per view.
            urlPattern: ({ url }) => url.pathname === '/npc/placeholder.webp',
            handler: 'CacheFirst',
            options: {
              cacheName: 'art-placeholder',
              expiration: { maxEntries: 2, purgeOnQuotaError: true },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Content-addressed art: a changed file is a new URL, so an entry
            // can never be stale. A 404/5xx must not be cached under a
            // permanent URL, hence cacheableResponse.
            urlPattern: ({ url }) => url.pathname.startsWith('/art/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'art-hashed',
              expiration: { maxEntries: 600, purgeOnQuotaError: true },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // NPC art: big, immutable-ish — instant render, refresh behind.
            urlPattern: ({ url }) => url.pathname.startsWith('/npc/'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'npc',
              expiration: { maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 },
            },
          },
        ],
      },
      // SW disabled in dev (dev:api serves API routes; app shell stays live).
      devOptions: { enabled: false },
    }),
  ],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
})
