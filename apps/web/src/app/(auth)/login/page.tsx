'use client'

import { Suspense } from 'react'
import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Loader2 } from 'lucide-react'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { safeRedirectPath } from '@/lib/safe-redirect'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

function LoginForm() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const { login } = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const redirect = safeRedirectPath(searchParams.get('redirect'))

  // Keep the button in its loading state long enough to be seen, even when the
  // auth request to PocketBase resolves in a few milliseconds (e.g. on localhost
  // with a rejected login). Without this the "Signing in…" feedback flashes by
  // and it looks like the click did nothing.
  const MIN_LOADING_MS = 450

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const startedAt = Date.now()
    setIsLoading(true)
    try {
      await login(email, password)
      router.push(redirect)
      router.refresh()
    } catch {
      // Deliberately generic — never reveal whether the email/username or the
      // password was the problem.
      const remaining = Math.max(0, MIN_LOADING_MS - (Date.now() - startedAt))
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining))
      setError('Invalid email or password. Please try again.')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <Card className="w-full transition-all duration-200 hover:shadow-lg">
      <CardHeader className="text-center">
        <CardTitle className="text-2xl">Sign in</CardTitle>
        <CardDescription>Access your Bible Notes account</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div role="alert" className="text-sm text-destructive bg-destructive/10 p-3 rounded-md">
              {error}
            </div>
          )}
          <div className="space-y-2">
            <label htmlFor="email" className="text-sm font-medium">Email</label>
            <Input
              id="email"
              type="email"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              autoComplete="email"
            />
          </div>
          <div className="space-y-2">
            <label htmlFor="password" className="text-sm font-medium">Password</label>
            <PasswordInput
              id="password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoComplete="current-password"
            />
          </div>
          <div className="text-right">
            <Link href="/forgot-password" className="text-sm text-primary hover:underline">
              Forgot password?
            </Link>
          </div>
          <Button
            type="submit"
            className="w-full transition-all duration-150 active:scale-[0.98] active:opacity-90 disabled:pointer-events-none disabled:opacity-60"
            disabled={isLoading}
          >
            {isLoading ? (
              <>
                <Loader2 className="animate-spin" aria-hidden="true" />
                Signing in…
              </>
            ) : (
              'Sign In'
            )}
          </Button>
          <p className="text-center text-sm text-muted-foreground">
            Don&apos;t have an account?{' '}
            <Link href="/signup" className="text-primary hover:underline">Sign up</Link>
          </p>
        </form>
      </CardContent>
    </Card>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="w-full animate-pulse">
        <div className="rounded-xl border bg-card text-card-foreground shadow p-6">
          <div className="text-center space-y-2 mb-6">
            <div className="mx-auto h-7 w-28 rounded-md bg-muted" />
            <div className="mx-auto h-4 w-52 rounded-md bg-muted" />
          </div>
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="h-4 w-12 rounded-md bg-muted" />
              <div className="h-9 w-full rounded-md bg-muted" />
            </div>
            <div className="space-y-2">
              <div className="h-4 w-16 rounded-md bg-muted" />
              <div className="h-9 w-full rounded-md bg-muted" />
            </div>
            <div className="h-9 w-full rounded-md bg-muted" />
          </div>
        </div>
      </div>
    }>
      <LoginForm />
    </Suspense>
  )
}
