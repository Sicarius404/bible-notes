# Production PWA browser tests

From the repository root, build the pinned PocketBase image and start an isolated test container. Providing a temporary superuser skips PocketBase's browser installer.

```sh
docker build -f server/Dockerfile.pocketbase -t bible-notes-e2e server
PB_ADMIN_PASSWORD="$(openssl rand -hex 24)" docker run --rm -d \
  --name bible-notes-e2e --publish 127.0.0.1:8180:8090 --tmpfs /pb_data \
  --env PB_ADMIN_EMAIL=fixture-admin@example.com --env PB_ADMIN_PASSWORD bible-notes-e2e
```

Open another terminal with Node 24, the production Docker version, and run the build and browser test.

```sh
pnpm --filter @bible-notes/pocketbase-client build
export NEXT_PUBLIC_POCKETBASE_URL=http://127.0.0.1:8180
pnpm --filter @bible-notes/web build
pnpm --filter @bible-notes/web exec playwright install chromium --only-shell
pnpm --filter @bible-notes/web test:e2e
```

Playwright uses bundled headless Chromium by default. The workflow creates test users and notes in temporary container storage. Run `docker stop bible-notes-e2e` when finished.
