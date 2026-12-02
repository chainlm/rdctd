import { Suspense } from 'react'
import type { Metadata, Viewport } from 'next'
import { Geist, Geist_Mono } from 'next/font/google'
import { Consent } from '@/components/consent'
import { Providers } from '@/components/providers'
import { Footer } from '@/components/shell/footer'
import { Header } from '@/components/shell/header'
import { COMING_SOON, SITE_URL } from '@/lib/config'
import './globals.css'

const sans = Geist({ variable: '--font-sans', subsets: ['latin'] })
const mono = Geist_Mono({ variable: '--font-geist-mono', subsets: ['latin'] })

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: 'Rdctd', template: '%s · Rdctd' },
  description: 'Launch and trade tokens on Base. Keep what you hold private.',
}

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#0a0a0a' },
  ],
}

// Runs while the HTML is parsed, before first paint: the stored choice, else the system's. No flash, no mismatch
// (the class is on <html>, which carries suppressHydrationWarning).
const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem('rdctd-theme');var d=t?t==='dark':matchMedia('(prefers-color-scheme: dark)').matches;document.documentElement.classList.toggle('dark',d)}catch(e){}})()`

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" suppressHydrationWarning className={`${sans.variable} ${mono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <Providers>
          {/* closed (lib/config.ts): the page alone, no header, wallet or consent dialog */}
          {!COMING_SOON && <Header />}
          <main className="flex-1">{children}</main>
          {!COMING_SOON && <Footer />}
          {/* reads the address, which a dynamic page only knows at request time */}
          {!COMING_SOON && (
            <Suspense fallback={null}>
              <Consent />
            </Suspense>
          )}
        </Providers>
      </body>
    </html>
  )
}
