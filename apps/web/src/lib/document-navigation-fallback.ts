// Keep these paths aligned with the document routes in next.config.ts.
export const DOCUMENT_FALLBACK_MS = 1500

export function cachedNavigationShell(href: string, from: string) {
  const source = new URL(from)
  const target = new URL(href, source)
  if (target.origin !== source.origin || target.search || target.pathname === source.pathname) return null

  if (/^\/(?:(?:bible-notes|sermons|small-groups)(?:\/new)?|revelations|legacy-sermons|settings)?$/.test(target.pathname)) {
    return target.pathname
  }

  const detail = /^\/(bible-notes|sermons|small-groups|revelations|legacy-sermons)\/[a-z0-9]{15}$/.exec(target.pathname)
  return detail ? `/${detail[1]}/offline` : null
}

type Navigation = {
  currentUrl: () => string
  shellIsCached: (path: string) => Promise<boolean>
  navigate: (href: string) => void
  schedule: (run: () => Promise<void>, delay: number) => ReturnType<typeof setTimeout>
  cancel: (timer: ReturnType<typeof setTimeout>) => void
}

export function createDocumentFallback(navigation: Navigation) {
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  return (href: string, controlled: boolean) => {
    const request = ++generation
    if (timer !== undefined) navigation.cancel(timer)
    timer = undefined
    if (!controlled) return

    const from = navigation.currentUrl()
    const shell = cachedNavigationShell(href, from)
    if (!shell) return

    timer = navigation.schedule(async () => {
      timer = undefined
      if (request !== generation || navigation.currentUrl() !== from) return
      try {
        // Without a cached shell, leave even a slow first navigation alone.
        if (await navigation.shellIsCached(shell) &&
          request === generation && navigation.currentUrl() === from) {
          navigation.navigate(href)
        }
      } catch {
        // Cache access can fail (e.g. storage restrictions); keep the SPA request.
      }
    }, DOCUMENT_FALLBACK_MS)
  }
}
