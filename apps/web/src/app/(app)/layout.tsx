'use client'

import Link from '@/components/navigation/offline-link'
import { usePathname, useRouter } from 'next/navigation'
import { useState } from 'react'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from '@/components/ui/sheet'
import { ThemeToggle } from '@/components/navigation/theme-toggle'
import {
  Home,
  BookOpen,
  Users,
  Church,
  CalendarCheck,
  Lightbulb,
  Settings,
  LogOut,
  Menu,
} from 'lucide-react'
import { appBrand } from '@/lib/app-brand'
import { cn } from '@/lib/utils'
import { usePrepareBibleNoteLibrary } from '@/hooks/use-bible-note-library'
import { usePrepareOfflineCollections } from '@/hooks/use-offline-collection'
import { useSyncBibleNoteEdits } from '@/hooks/use-bible-note-edits'

const navItems = [
  { href: '/', label: 'Home', icon: Home },
  { href: '/bible-notes', label: 'Bible Notes', icon: BookOpen },
  { href: '/small-groups', label: 'Small Groups', icon: Users },
  { href: '/sermons', label: 'Sermons', icon: Church },
  { href: '/reading-plans', label: 'Reading Plans', icon: CalendarCheck },
  { href: '/revelations', label: 'Revelations', icon: Lightbulb },
  { href: '/settings', label: 'Settings', icon: Settings },
]

function NavLink({ href, label, icon: Icon }: { href: string; label: string; icon: React.ElementType }) {
  const pathname = usePathname()
  return (
    <Link
      href={href}
      className={cn(
        'flex items-center gap-3 px-3 py-2.5 min-h-11 rounded-md text-sm font-medium transition-all duration-200',
        pathname === href
          ? 'bg-primary/10 text-primary shadow-sm border border-primary/20'
          : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground'
      )}
    >
      <Icon className="h-4 w-4" />
      {label}
    </Link>
  )
}

function DevBadge() {
  if (appBrand.variant !== 'dev') return null
  return (
    <span className="rounded border border-primary/30 bg-accent px-1.5 py-0.5 text-xs font-bold text-accent-foreground">
      DEV
    </span>
  )
}

function NavContent({ onClick }: { onClick?: () => void }) {
  const { user, logout } = useAuth()
  const router = useRouter()

  const handleLogout = async () => {
    await logout()
    onClick?.()
    if (navigator.onLine) router.push('/login')
  }

  return (
    <div className="flex flex-col h-full">
      <div className="mb-8 flex items-start justify-between">
        <div>
          <h1 className="inline-flex items-center gap-2 font-display text-xl font-semibold">Bible Notes <DevBadge /></h1>
          <div className="heading-rule mt-2" />
          <p className="text-sm text-muted-foreground mt-2">{user?.name || user?.email}</p>
        </div>
        <ThemeToggle />
      </div>
      <nav className="flex-1 space-y-1">
        {navItems.map(({ href, label, icon: Icon }) => (
          <NavLink key={href} href={href} label={label} icon={Icon} />
        ))}
      </nav>
      <div className="pt-4 border-t border-border">
        <Button
          variant="ghost"
          className="w-full justify-start gap-3 text-muted-foreground"
          onClick={handleLogout}
        >
          <LogOut className="h-4 w-4" />
          Sign Out
        </Button>
      </div>
    </div>
  )
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, hydrated, isAuthenticated } = useAuth()
  const pathname = usePathname()
  if (!hydrated) return null
  if (!user) {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Sign in to Bible Notes</h1>
        <Link href={`/login?redirect=${encodeURIComponent(pathname)}`} className="text-primary underline">
          Sign in
        </Link>
      </main>
    )
  }
  return <SignedInLayout key={user.id} sessionExpired={!isAuthenticated}>{children}</SignedInLayout>
}

function SignedInLayout({ children, sessionExpired }: { children: React.ReactNode; sessionExpired: boolean }) {
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false)
  const pathname = usePathname()
  usePrepareBibleNoteLibrary()
  useSyncBibleNoteEdits()
  usePrepareOfflineCollections()

  return (
    <div className="min-h-screen flex">
      {/* Desktop Sidebar - hidden on mobile, shown on md+ */}
      <aside className="hidden md:flex w-64 border-r border-border/50 bg-card/80 backdrop-blur-md p-4 flex-col fixed inset-y-0 z-10">
        <NavContent />
      </aside>

      {/* Mobile Header - shown on mobile, hidden on md+ */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-40 bg-card/80 backdrop-blur-md border-b border-border/50 px-4 pt-[calc(env(safe-area-inset-top)+0.75rem)] pb-3 flex items-center gap-4 shadow-sm">
        <Sheet open={isMobileNavOpen} onOpenChange={setIsMobileNavOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" className="h-11 w-11">
              <Menu className="h-5 w-5" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72 p-6" aria-describedby={undefined}>
            <SheetTitle className="sr-only">Navigation Menu</SheetTitle>
            <NavContent onClick={() => setIsMobileNavOpen(false)} />
          </SheetContent>
        </Sheet>
        <h1 className="inline-flex items-center gap-2 font-display text-lg font-semibold">Bible Notes <DevBadge /></h1>
        <div className="ml-auto">
          <ThemeToggle />
        </div>
      </div>

      {/* Main content */}
      <main className="flex-1 min-w-0 md:pl-64 pt-[calc(env(safe-area-inset-top)+4rem)] md:pt-0 min-h-screen">
        <div className="max-w-4xl mx-auto p-6 animate-in fade-in duration-500">
          {sessionExpired && (
            <div className="mb-4 rounded-md border border-border bg-card px-3 py-2 text-sm">
              <p role="status">Session expired. Your offline work is available.</p>
              <Link
                href={`/login?redirect=${encodeURIComponent(pathname)}`}
                className="inline-flex min-h-11 items-center text-primary underline underline-offset-2"
              >
                Sign in again to sync
              </Link>
            </div>
          )}
          {children}
        </div>
      </main>
    </div>
  )
}
