export type LibraryDownloadPreference = 'any' | 'wifi-only'

export function libraryDownloadAccess(
  preference: LibraryDownloadPreference,
  connectionType: string | undefined,
): 'automatic' | 'manual' | 'wait-for-wifi' {
  if (preference === 'any' || connectionType === 'wifi') return 'automatic'
  return !connectionType || connectionType === 'unknown' ? 'manual' : 'wait-for-wifi'
}
