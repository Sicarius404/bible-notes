const productionBrand = {
  name: 'Bible Notes',
  shortName: 'Bible Notes',
  themeColor: '#b5821e',
  manifest: '/manifest.json',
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
  manifest: '/manifest-dev.json',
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

export const appBrand = getAppBrand(process.env.NEXT_PUBLIC_APP_VARIANT)
