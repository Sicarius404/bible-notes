import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  use: {
    baseURL: 'http://127.0.0.1:3180',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: 'next start --hostname 127.0.0.1 --port 3180',
    url: 'http://127.0.0.1:3180/login',
  },
})
