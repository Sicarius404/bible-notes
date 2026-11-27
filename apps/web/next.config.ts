import type { NextConfig } from 'next'
import withPWA, { runtimeCaching } from '@ducanh2912/next-pwa'
import { BIBLE_NOTE_SHELL_CACHE } from './src/lib/bible-note-shell'

const nextConfig: NextConfig = {
  output: 'standalone',
  transpilePackages: ['@bible-notes/shared', '@bible-notes/pocketbase-client'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Content-Type', value: 'application/javascript; charset=utf-8' },
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          // Restrict worker scripts without blocking requests to the configured backend.
          { key: 'Content-Security-Policy', value: "script-src 'self'" },
        ],
      },
    ]
  },
}

// next-pwa attaches a webpack config, which hard-blocks Turbopack (the Next 16
// dev default). PWA is disabled in development anyway, so only wrap in
// production builds — dev stays on Turbopack, prod keeps webpack + PWA.
export default process.env.NODE_ENV === 'development'
  ? nextConfig
  : withPWA({
      dest: 'public',
      register: true,
      cacheStartUrl: false,
      dynamicStartUrl: false,
      reloadOnOnline: false,
      disable: false,
      workboxOptions: {
        runtimeCaching: [
          {
            // Keep in sync with the documents warmed by prepareBibleNoteShell.
            urlPattern: ({ request, sameOrigin, url }) => sameOrigin && request.mode === 'navigate' &&
              /^\/(?:(?:bible-notes|sermons|small-groups)(?:\/new)?|revelations|legacy-sermons|settings)?$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: BIBLE_NOTE_SHELL_CACHE,
              // Shells are warmed by fetch and later served to document navigations.
              matchOptions: { ignoreVary: true },
              plugins: [{
                cacheWillUpdate: async ({ response }) =>
                  response.status === 200 && !response.redirected ? response : null,
              }],
            },
          },
          {
            urlPattern: ({ request, sameOrigin, url }) => sameOrigin && request.mode === 'navigate' &&
              /^\/(?:bible-notes|sermons|small-groups|revelations|legacy-sermons)\/[a-z0-9]{15}$/.test(url.pathname),
            handler: 'NetworkOnly',
            options: {
              plugins: [{
                handlerDidError: async ({ request }) => (await caches.match(`/${new URL(request.url).pathname.split('/')[1]}/offline`, {
                  cacheName: 'bible-note-shell',
                  ignoreVary: true,
                })) ?? Response.error(),
              }],
            },
          },
          ...runtimeCaching.filter(({ options }) => options?.cacheName !== 'apis' && options?.cacheName !== 'cross-origin'),
        ],
      },
    })(nextConfig)
