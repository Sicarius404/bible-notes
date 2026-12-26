// Older installed browsers lack AbortSignal.any and AbortSignal.timeout.
export async function withRequestTimeout<T>(
  query: AbortSignal | undefined, milliseconds: number, request: (signal: AbortSignal) => Promise<T>,
) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  query?.addEventListener('abort', abort, { once: true })
  if (query?.aborted) abort()
  const timer = setTimeout(abort, milliseconds)
  try {
    return await request(controller.signal)
  } finally {
    clearTimeout(timer)
    query?.removeEventListener('abort', abort)
  }
}
