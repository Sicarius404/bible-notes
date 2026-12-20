'use client'

import Link from 'next/link'
import type { ComponentProps } from 'react'
import { useOnline } from '@/hooks/use-bible-note-library'

export default function OfflineLink({ href, prefetch, ...props }: Omit<ComponentProps<'a'>, 'href' | 'ref'> & { href: string; prefetch?: boolean }) {
  const online = useOnline()
  return online ? <Link href={href} prefetch={prefetch} {...props} /> : <a href={href} {...props} />
}

export function openNotePage(path: string, push: (path: string) => void) {
  if (navigator.onLine) push(path)
  else window.location.assign(path)
}
