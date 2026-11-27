'use client'

import { useSyncExternalStore } from 'react'
import { libraryDownloadAccess, type LibraryDownloadPreference } from '@/lib/library-download-policy'

const preferenceKey = 'bible-notes-library-download'
const preferenceEvent = 'bible-notes-library-download-change'
let sessionPreference: LibraryDownloadPreference | undefined

function readPreference(): LibraryDownloadPreference {
  if (sessionPreference) return sessionPreference
  try {
    return localStorage.getItem(preferenceKey) === 'wifi-only' ? 'wifi-only' : 'any'
  } catch {
    return 'any'
  }
}

function connection() {
  return (navigator as Navigator & { connection?: EventTarget & { type?: string } }).connection
}

export function currentLibraryDownloadAccess() {
  return libraryDownloadAccess(readPreference(), connection()?.type)
}

export function subscribeLibraryDownloadConditions(onChange: () => void) {
  const network = connection()
  const onStorage = (event: StorageEvent) => {
    if (event.key === preferenceKey || event.key === null) onChange()
  }
  network?.addEventListener('change', onChange)
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  window.addEventListener('storage', onStorage)
  window.addEventListener(preferenceEvent, onChange)
  return () => {
    network?.removeEventListener('change', onChange)
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(preferenceEvent, onChange)
  }
}

function setPreference(preference: LibraryDownloadPreference) {
  try {
    localStorage.setItem(preferenceKey, preference)
    sessionPreference = undefined
  } catch {
    sessionPreference = preference
  }
  window.dispatchEvent(new Event(preferenceEvent))
}

export function useLibraryDownloadPolicy() {
  const preference = useSyncExternalStore(subscribeLibraryDownloadConditions, readPreference, () => 'any')
  const access = useSyncExternalStore(subscribeLibraryDownloadConditions, currentLibraryDownloadAccess, () => 'automatic')
  return { preference, setPreference, access }
}
