import type { Metadata, Viewport } from 'next'
import { Inter, Fraunces } from 'next/font/google'
import './globals.css'
import { appBrand, APP_MANIFEST_PATH } from '@/lib/app-brand'
import { Providers } from '@/components/providers/providers'
import BibleGatewayRefTagger from '@/components/integrations/bible-gateway-ref-tagger'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter' })
const fraunces = Fraunces({ subsets: ['latin'], variable: '--font-fraunces' })

export const metadata: Metadata = {
  title: appBrand.name,
  description: 'Your Bible study companion — notes, sermons, reading plans, and revelations',
  manifest: APP_MANIFEST_PATH,
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: appBrand.name,
  },
  icons: {
    icon: [
      { url: appBrand.iconSvg, type: 'image/svg+xml' },
      { url: appBrand.icon192, sizes: '192x192', type: 'image/png' },
      { url: appBrand.icon512, sizes: '512x512', type: 'image/png' },
    ],
    apple: appBrand.appleIcon,
  },
}

export const viewport: Viewport = {
  themeColor: appBrand.themeColor,
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-app-variant={appBrand.variant} suppressHydrationWarning>
      <body className={`${inter.variable} ${fraunces.variable} font-sans antialiased bg-background text-foreground`} suppressHydrationWarning>
        <BibleGatewayRefTagger />
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
