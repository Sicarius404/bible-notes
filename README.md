# Bible Notes

Bible Notes is a pnpm monorepo for the Bible study **web (PWA)** app and a shelved Expo mobile app, with a PocketBase backend.

## Shipping to phones — no app store, no fees

Bible Notes is delivered to phones as a **Progressive Web App** built from
`apps/web`. Users open the URL and tap **Add to Home Screen** (iOS) or accept
the install prompt (Chrome/Android); it then runs full-screen with its own
icon, like a native app, but with **no App Store or Play Store and no Apple
Developer ($99/yr) or Google Play ($25) fees**. The app is installable because
it is served over HTTPS with a `manifest.json`, raster home-screen icons and a
service worker (`next-pwa`) — all already configured in `apps/web`.

### Distinguishing staging from production

The staging Compose build sets `NEXT_PUBLIC_APP_VARIANT=dev`: it uses green
accents, a **DEV** label, and a green **Bible Dev** install icon. Both builds
use the same `/manifest.json` path on their respective origins so existing
installs can still receive updates. Production and unmarked
builds keep the original gold **Bible Notes** identity. To preview the dev
branding locally, set the variable before starting or building the web app.
An already-installed staging shortcut may keep its old name or icon until
the OS refreshes it. If it does not, confirm pending work is synced and backed
up before removing or replacing a shortcut. Do not clear site data as part of
a branding update.

## Repository layout

```text
apps/
  web/       Next.js web app and installable PWA  <-- the supported frontend
  mobile/    Expo / React Native app  (SHELVED, see apps/mobile/SHELVED.md)
packages/
  shared/            Shared types, validation, dates, HTML, and verse parsing
  pocketbase-client/ Shared PocketBase API and authentication client
server/
  hooks/             PocketBase JavaScript hooks
  pb_migrations/     PocketBase schema migrations
  seed/              Seed data
scripts/             Backup, restore, and setup helpers
nginx/               Local reverse-proxy and TLS configuration
```

The web app keeps route files in `src/app/` and groups reusable code by responsibility:

```text
apps/web/src/components/
  content/       Rich-text editor and content renderers
  forms/         Reusable data-entry controls
  integrations/  External service integrations
  navigation/   Navigation, filtering, and theme controls
  providers/    React context and app providers
  ui/           Presentational UI primitives
  verse/        Scripture reference components
```

## Common commands

```bash
pnpm install
pnpm dev:web
pnpm dev:mobile
pnpm type-check
pnpm lint
pnpm build
```

Copy `.env.example` to the appropriate local environment file before starting the apps.

PocketBase is pinned to 0.43.3. For an existing database, follow the
[upgrade and rollback runbook](docs/pocketbase-upgrade-0.43.md) before starting
the new binary against it.
