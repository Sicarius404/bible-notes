# Shelved: Expo mobile app

**Status: SHELVED (not actively maintained). Kept in the repository for reference; do not make changes here without explicit approval.**

## Why it was shelved

Bible Notes ships to phones as a **Progressive Web App (PWA)** built from
`apps/web`. A PWA is installable on both iOS and Android from the browser
(*Add to Home Screen* / browser install prompt) with **no app-store
distribution and no Apple Developer ($99/yr) or Google Play ($25) fees**.

This Expo app duplicated the web app's features (notes, sermons, reading
plans, revelations) but could only reach real users through app stores,
which requires paid developer accounts. Maintaining two overlapping
frontends doubled the work and the bug surface, so effort was consolidated
onto the web PWA.

## What it means for you now

- The supported, installed-on-phone experience is the **web app at
  `apps/web`** (run via `pnpm dev:web`, deploy the Next.js build).
- This directory is preserved as a reference for a possible future native
  app. If that day comes, revisit it then — do not maintain it in parallel.

## The unsupported native path (reference only)

If you ever genuinely need real native apps:

- **Android:** a free `.apk` can be sideloaded without paying Google (the
  $25 is only to publish on the Play Store).
- **iOS:** there is **no fee-free distribution path**. Distributing to users
  requires Apple Developer ($99/yr) to sign the app. Expo Go is a dev tool,
  not a release channel.

Because iOS makes native distribution impossible without paying, the PWA is
the only way to get Bible Notes onto both platforms for $0.
