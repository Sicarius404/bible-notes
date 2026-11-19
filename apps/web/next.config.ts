import type { NextConfig } from 'next'
import withPWA from '@ducanh2912/next-pwa'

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
      skipWaiting: true,
      disable: false,
    })(nextConfig)
