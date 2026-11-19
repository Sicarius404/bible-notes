'use client'

import { useSyncExternalStore } from 'react'
import { Smartphone } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const standaloneQuery = '(display-mode: standalone)'

function subscribe(onChange: () => void) {
  const displayMode = window.matchMedia(standaloneQuery)
  displayMode.addEventListener('change', onChange)
  return () => displayMode.removeEventListener('change', onChange)
}

function isInstalled() {
  return window.matchMedia(standaloneQuery).matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
}

export function InstallInstructions() {
  const installed = useSyncExternalStore(subscribe, isInstalled, () => true)

  if (installed) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Smartphone className="h-5 w-5" />
          Install Bible Notes
        </CardTitle>
        <CardDescription>Add Bible Notes to your home screen for easy access.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm text-muted-foreground">
        <p><strong>iPhone or iPad:</strong> In Safari, tap Share, then Add to Home Screen.</p>
        <p><strong>Android:</strong> Open your browser menu and choose Install app or Add to Home screen.</p>
      </CardContent>
    </Card>
  )
}
