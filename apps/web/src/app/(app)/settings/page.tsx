'use client'

import { useState, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { downloadBibleNotes, getPocketBase, exportAllData, importData } from '@bible-notes/pocketbase-client'
import type { ExportData, ImportResult } from '@bible-notes/pocketbase-client'
import Link from '@/components/navigation/offline-link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Download, Upload, CheckCircle2, AlertCircle } from 'lucide-react'
import { InstallInstructions } from '@/components/pwa/install-instructions'
import { useCollectionDownloads, useOfflineCollection } from '@/hooks/use-offline-collection'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { replaceOfflineAccount } from '@/lib/offline-bible-note-storage'
import { noteCollections, type CollectionNote, type NoteCollection } from '@/lib/offline-collections'
import { withRequestTimeout } from '@/lib/request-timeout'
import { BIBLE_NOTE_SHELL_CACHE } from '@/lib/bible-note-shell'
import { useBibleNoteAccount, useBibleNoteLibrary, useOnline } from '@/hooks/use-bible-note-library'

export default function SettingsPage() {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const queryClient = useQueryClient()
  const library = useBibleNoteLibrary()
  const collections = useCollectionDownloads()
  const sermons = useOfflineCollection('sermons')
  const groups = useOfflineCollection('small_group_notes')
  const revelations = useOfflineCollection('revelations')
  const legacy = useOfflineCollection('legacy_sermons')
  const additionalLibraries = [['Sermons', sermons], ['Small Groups', groups],
    ['Revelations', revelations], ['Legacy Sermons', legacy]] as const
  const online = useOnline()
  const { isAuthenticated } = useAuth()
  const canUseServer = online && isAuthenticated

  const account = useBibleNoteAccount()
  const reset = useMutation({
    mutationFn: async () => {
      const pb = getPocketBase()
      const owner = pb.authStore.record?.id
      const token = pb.authStore.token
      if (!owner || !pb.authStore.isValid || account !== JSON.stringify([pb.baseURL, owner])) throw new Error()
      const names = Object.keys(noteCollections) as NoteCollection[]
      const [notes, ...lists] = await withRequestTimeout(new AbortController().signal, 30_000, signal => {
        const options = { requestKey: null, signal, sort: 'id', headers: { Authorization: token } }
        return Promise.all([downloadBibleNotes(options),
          ...names.map(name => pb.collection(name).getFullList<CollectionNote>(options))] as const)
      })
      if ([notes, ...lists].some(items => items.some(item => item.user_id !== owner))) throw new Error()
      // A missing cache is fine. A storage error must leave unsynced work intact.
      if (!navigator.onLine || token !== pb.authStore.token) throw new Error()
      if ('caches' in window) await caches.delete(BIBLE_NOTE_SHELL_CACHE)
      await queryClient.cancelQueries()
      if (!navigator.onLine || token !== pb.authStore.token) throw new Error()
      await replaceOfflineAccount(account, notes, names.map((name, i) => [name, lists[i]]))
      void navigator.serviceWorker?.getRegistration().then(reg => reg?.update()).catch(() => {})
      queryClient.clear()
      window.location.reload()
    },
    retry: false,
  })

  const exportMutation = useMutation({
    mutationFn: exportAllData,
    onSuccess: (data) => {
      const dateStr = new Date().toISOString().split('T')[0]
      const filename = `bible-notes-export-${dateStr}.json`
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    },
  })

  const importMutation = useMutation({
    mutationFn: importData,
    onSuccess: (result) => {
      setImportResult(result)
      // Imported records must show up immediately; without this the lists stay
      // stale for the 5-minute query staleTime.
      queryClient.invalidateQueries()
    },
  })

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    setImportResult(null)

    try {
      const text = await file.text()
      const data = JSON.parse(text) as ExportData

      // Validate the data has at least one known property
      if (
        !data.bible_notes &&
        !data.small_group_notes &&
        !data.sermons &&
        !data.legacy_sermons &&
        !data.revelations
      ) {
        alert(
          'Invalid export file. Expected notes, sermons, legacy sermons, or revelations.'
        )
        return
      }

      importMutation.mutate(data)
    } catch (err) {
      alert('Failed to parse file. Please select a valid JSON export file.')
    }

    // Reset the file input so the same file can be re-selected
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold">Settings</h2>
        <p className="text-muted-foreground">Install the app or manage your data</p>
      </div>

      <InstallInstructions />

      <Card>
        <CardHeader>
          <CardTitle>Offline copies</CardTitle>
          <CardDescription>
            Keep a copy of your notes on this device so you can read them without internet. For sermon save and sync status, open{' '}
            <Link href="/sermons" className="font-medium text-foreground underline underline-offset-2">Sermons</Link>.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Update copies over</legend>
            <label className="flex items-center gap-3">
              <input type="radio" name="library-download" checked={library.policy.preference === 'any'}
                onChange={() => library.policy.setPreference('any')} />
              Wi-Fi and mobile data
            </label>
            <label className="flex items-center gap-3">
              <input type="radio" name="library-download" checked={library.policy.preference === 'wifi-only'}
                onChange={() => library.policy.setPreference('wifi-only')} />
              Wi-Fi only
            </label>
          </fieldset>
          <p role="status" className="text-sm text-muted-foreground">{library.status}</p>
          <ul className="space-y-1 text-sm text-muted-foreground">
            {additionalLibraries.map(([label, state]) => (
              <li key={label}>{label} {state.data?.library && collections.shellsReady ? 'available offline'
                : collections.downloading ? 'updating copies…' : 'not yet available offline'}</li>
            ))}
          </ul>
          {library.policy.access === 'wait-for-wifi' && (
            <p className="text-sm text-muted-foreground">Connect to Wi-Fi to update the copies stored on this device.</p>
          )}
          {library.policy.access === 'manual' && (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Your browser can’t tell whether you’re on Wi-Fi. Connect to Wi-Fi before downloading, then use the button below.
              </p>
              <Button type="button" disabled={!library.canDownloadNow || collections.downloading} onClick={() => {
                void library.downloadNow()
                void collections.downloadNow()
              }}>
                {library.isComplete ? 'Refresh offline library' : 'Download now'}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Hard Reset</CardTitle>
          <CardDescription>Replace this account’s offline data with a fresh download from the server.
            Close other Bible Notes tabs first. Unsynced drafts and queued saves will be lost.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Button variant="destructive" disabled={!canUseServer || library.policy.access === 'wait-for-wifi' || reset.isPending}
            onClick={() => {
              if (window.confirm('Discard all unsynced drafts and queued saves for this account on this device and download all libraries again?')) reset.mutate()
            }}>
            {reset.isPending ? 'Downloading libraries…' : 'Hard Reset & Refresh'}
          </Button>
          {library.policy.access === 'wait-for-wifi' && <p>Connect to Wi-Fi to reset this device.</p>}
          {reset.isError && <p role="alert">Reset failed. Check your connection, sign-in and browser storage before retrying.</p>}
        </CardContent>
      </Card>

      {/* Export */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Download className="h-5 w-5" />
            Export Data
          </CardTitle>
          <CardDescription>
            Download all your Bible notes, small group notes, sermons, legacy sermons, and revelations as a JSON file.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            onClick={() => exportMutation.mutate()}
            disabled={!canUseServer || exportMutation.isPending}
          >
            {exportMutation.isPending ? 'Exporting...' : 'Export All Data'}
          </Button>
          {exportMutation.isError && (
            <p className="text-sm text-destructive mt-2">
              Export failed. Please try again.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Import */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Upload className="h-5 w-5" />
            Import Data
          </CardTitle>
          <CardDescription>
            Import data from a previously exported JSON file. Existing data will not be overwritten.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Input
              ref={fileInputRef}
              type="file"
              accept=".json"
              onChange={handleFileSelect}
              disabled={!canUseServer || importMutation.isPending}
              className="max-w-sm"
            />
            {importMutation.isPending && (
              <p className="text-sm text-muted-foreground">Importing...</p>
            )}
          </div>

          {importMutation.isError && (
            <p className="text-sm text-destructive">
              Import failed. Please check the file and try again.
            </p>
          )}

          {importResult && (
            <div className="space-y-3">
              <h4 className="text-sm font-medium">Import Summary</h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { label: 'Bible Notes', count: importResult.bible_notes },
                  { label: 'Small Group Notes', count: importResult.small_group_notes },
                  { label: 'Sermons', count: importResult.sermons },
                  { label: 'Legacy Sermons', count: importResult.legacy_sermons },
                  { label: 'Revelations', count: importResult.revelations },
                ].map(({ label, count }) => (
                  <Card key={label}>
                    <CardContent className="p-4 text-center">
                      <p className="text-2xl font-bold">{count}</p>
                      <p className="text-xs text-muted-foreground">{label}</p>
                    </CardContent>
                  </Card>
                ))}
              </div>

              {importResult.legacy_skipped > 0 && <p className="text-sm text-muted-foreground">{importResult.legacy_skipped} legacy sermons already imported were skipped.</p>}

              {importResult.errors.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-destructive">
                    <AlertCircle className="h-4 w-4" />
                    <span>Errors ({importResult.errors.length})</span>
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-1">
                    {importResult.errors.map((err, i) => (
                      <p key={i} className="text-xs text-destructive">
                        {err}
                      </p>
                    ))}
                  </div>
                </div>
              )}

              {importResult.errors.length === 0 && (
                <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Import completed successfully with no errors.</span>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
