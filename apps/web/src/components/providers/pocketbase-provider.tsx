'use client'

import { createContext, useContext, useEffect, useCallback, useMemo, useSyncExternalStore } from 'react'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import type { AuthUser } from '@bible-notes/pocketbase-client'
import { getTokenPayload, type default as PocketBase } from 'pocketbase'
import { logIn, signUp } from '@bible-notes/pocketbase-client'

type AuthContextType = {
  user: AuthUser | null
  isAuthenticated: boolean
  hydrated: boolean
  login: (email: string, password: string) => Promise<AuthUser>
  signup: (email: string, password: string, name?: string) => Promise<AuthUser>
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | null>(null)
const subscribeHydration = () => () => {}

function subscribeSession(pb: PocketBase, onChange: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    clearTimeout(timer)
    const { exp } = getTokenPayload(pb.authStore.token)
    if (typeof exp === 'number' && pb.authStore.isValid) {
      timer = setTimeout(check, Math.min(Math.max(1, exp * 1000 - Date.now()), 2_147_483_647))
    }
    onChange()
  }
  const unsubscribe = pb.authStore.onChange(check, true)
  window.addEventListener('focus', check)
  return () => {
    unsubscribe()
    clearTimeout(timer)
    window.removeEventListener('focus', check)
  }
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within PocketBaseProvider')
  return context
}

/**
 * Sync PocketBase auth store to a cookie so middleware can read it.
 * This bridges the gap between client-side localStorage auth and
 * server-side middleware that needs to verify authentication.
 */
function syncAuthToCookie(pb: PocketBase) {
  if (typeof document === 'undefined') return
  const secure = window.location.protocol === 'https:' ? 'Secure; ' : ''
  document.cookie = `pb_auth=${pb.authStore.token}; path=/; max-age=${pb.authStore.token ? 60 * 60 * 24 * 7 : 0}; ${secure}SameSite=Lax`
}

// useSyncExternalStore requires getSnapshot to return a stable reference
// when the underlying data hasn't changed. The PocketBase SDK's LocalAuthStore
// re-parses localStorage on every `authStore.record` access, so the record is a
// NEW object reference each time — keying the cache on object identity would
// make getSnapshot return a new reference and trigger an infinite loop. Instead
// cache on a content signature built from the user fields we map.
let cachedSignature = ''
let cachedUser: AuthUser | null = null

function snapshotUser(pb: PocketBase): AuthUser | null {
  const record = pb.authStore.record
  if (!record) {
    if (cachedUser !== null) {
      cachedUser = null
      cachedSignature = ''
    }
    return cachedUser
  }

  const sig = [
    record.id,
    record.email,
    record.name,
    record.avatar,
    record.created,
    record.updated,
  ].join('|')

  if (sig !== cachedSignature) {
    cachedSignature = sig
    cachedUser = mapUser(record)
  }
  return cachedUser
}

export function PocketBaseProvider({ children }: { children: React.ReactNode }) {
  const pb = useMemo(() => getPocketBase(), [])

  // Subscribe to the PocketBase auth store as an external store:
  // getServerSnapshot (null) is used for SSR/hydration to avoid mismatches,
  // and getSnapshot re-renders when auth state changes.
  const user = useSyncExternalStore(
    useCallback((onChange: () => void) => pb.authStore.onChange(() => onChange()), [pb]),
    () => snapshotUser(pb),
    () => null
  )
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false)
  const isAuthenticated = useSyncExternalStore(
    useCallback((onChange: () => void) => subscribeSession(pb, onChange), [pb]),
    () => pb.authStore.isValid && !!pb.authStore.record,
    () => false,
  )

  // Sync auth state to the cookie for the middleware (external system).
  useEffect(() => {
    syncAuthToCookie(pb)
  }, [pb, user])

  const login = useCallback(async (email: string, password: string) => {
    const authUser = await logIn(email, password)
    syncAuthToCookie(getPocketBase())
    return authUser
  }, [])

  const signupFn = useCallback(async (email: string, password: string, name?: string) => {
    const authUser = await signUp(email, password, name)
    syncAuthToCookie(getPocketBase())
    return authUser
  }, [])

  const logout = useCallback(async () => {
    // Keep the client instance that supplies the auth-store subscription.
    pb.authStore.clear()
    syncAuthToCookie(pb)
  }, [pb])

  const contextValue = useMemo(() => ({
    user,
    isAuthenticated,
    hydrated,
    login,
    signup: signupFn,
    logout,
  }), [user, isAuthenticated, hydrated, login, signupFn, logout])

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  )
}

function mapUser(record: Record<string, unknown>): AuthUser {
  return {
    id: record.id as string,
    email: record.email as string,
    name: record.name as string,
    avatar: record.avatar as string | undefined,
    created: record.created as string,
    updated: record.updated as string,
  }
}
