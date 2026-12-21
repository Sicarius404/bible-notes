export const APP_MANIFEST_PATH = '/manifest.json'

const productionBrand = {
  name: 'Bible Notes',
  shortName: 'Bible Notes',
  themeColor: '#b5821e',
  manifestAsset: APP_MANIFEST_PATH,
  iconSvg: '/icon.svg',
  icon192: '/icons/icon-192.png',
  icon512: '/icons/icon-512.png',
  appleIcon: '/apple-touch-icon.png',
  variant: undefined,
} as const

const devBrand = {
  name: 'Bible Notes Dev',
  shortName: 'Bible Dev',
  themeColor: '#166534',
  manifestAsset: '/manifest-dev.json',
  iconSvg: '/dev-icon.svg',
  icon192: '/icons/dev-icon-192.png',
  icon512: '/icons/dev-icon-512.png',
  appleIcon: '/dev-apple-touch-icon.png',
  variant: 'dev',
} as const

// Only explicitly marked builds are green. NODE_ENV is "production" for both deployments.
export function getAppBrand(variant: string | undefined) {
  return variant === 'dev' ? devBrand : productionBrand
}

// An installed PWA uses the original manifest URL to find its updates.
export function getAppManifestRewrites(variant: string | undefined) {
  const { manifestAsset } = getAppBrand(variant)
  return {
    beforeFiles: manifestAsset === APP_MANIFEST_PATH
      ? []
      : [{ source: APP_MANIFEST_PATH, destination: manifestAsset }],
  }
}

export const appBrand = getAppBrand(process.env.NEXT_PUBLIC_APP_VARIANT)
