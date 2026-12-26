import { NeonMode } from "@/components/neon-mode"
import type React from "react"
import type { Metadata, Viewport } from "next"
import localFont from "next/font/local"
import { Analytics } from "@vercel/analytics/react"
import { SpeedInsights } from "@vercel/speed-insights/next"
import "./globals.css"
import { TopNav } from "@/components/layout/osiris-top-nav"
import { SiteFooter } from "@/components/layout/site-footer"
import { ThemeProvider } from "@/components/theme-provider"
import { SkipLink } from "@/components/ui/skip-link"
import { ToastProvider } from "@/components/ui/toast-provider"
import { DEFAULT_BRAND_CONFIG } from "@/lib/brand/config"
import { PREPAINT_SCRIPT } from "@/lib/workbench/prepaint-hints"

// IBM Plex Latin from Fontsource 6.0.0, licensed under app/fonts/OFL.txt.
const ibmPlexSans = localFont({
  src: [
    { path: "./fonts/ibm-plex-sans-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-sans-latin-500-normal.woff2", weight: "500" },
    { path: "./fonts/ibm-plex-sans-latin-600-normal.woff2", weight: "600" },
    { path: "./fonts/ibm-plex-sans-latin-700-normal.woff2", weight: "700" },
  ],
  variable: "--font-ibm-plex-sans",
})

const ibmPlexMono = localFont({
  src: [
    { path: "./fonts/ibm-plex-mono-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-mono-latin-500-normal.woff2", weight: "500" },
    { path: "./fonts/ibm-plex-mono-latin-600-normal.woff2", weight: "600" },
  ],
  variable: "--font-ibm-plex-mono",
})

export const metadata: Metadata = {
  metadataBase: new URL("https://www.quantumagentlab.com"),
  title: {
    default: `${DEFAULT_BRAND_CONFIG.productName} — DNA-Lang & OpenQASM 3.0`,
    template: `%s — ${DEFAULT_BRAND_CONFIG.productName}`,
  },
  description: DEFAULT_BRAND_CONFIG.tagline,
  icons: {
    icon: [
      { url: "/icon.svg?v=osiris2", type: "image/svg+xml" },
      { url: "/icon-dark-32x32.png?v=osiris2", sizes: "32x32", type: "image/png" },
      { url: "/favicon.ico?v=osiris2", sizes: "any" },
    ],
    shortcut: "/favicon.ico?v=osiris2",
    apple: "/apple-icon.png?v=osiris2",
  },
  openGraph: {
    type: "website",
    siteName: DEFAULT_BRAND_CONFIG.productName,
    title: `${DEFAULT_BRAND_CONFIG.productName} — DNA-Lang & OpenQASM 3.0`,
    description: DEFAULT_BRAND_CONFIG.tagline,
    url: "https://www.quantumagentlab.com",
  },
  twitter: {
    card: "summary_large_image",
    title: `${DEFAULT_BRAND_CONFIG.productName} — DNA-Lang & OpenQASM 3.0`,
    description: DEFAULT_BRAND_CONFIG.tagline,
  },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#eef2f6",
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* CLS guard: must run before first paint; see lib/workbench/prepaint-hints.ts */}
        <script dangerouslySetInnerHTML={{ __html: PREPAINT_SCRIPT }} />
      </head>
      <body
        className={`${ibmPlexSans.variable} ${ibmPlexMono.variable} font-sans antialiased bg-background text-foreground flex min-h-dvh flex-col`}
      >
        <NeonMode value={process.env.QAL_IDENTITY_BACKEND === "neon"}>
          <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} storageKey="qal-theme">
            <SkipLink />
            <ToastProvider>
              <TopNav />
              <main id="main-content" tabIndex={-1} className="flex-1 min-h-0 focus:outline-none">
                {children}
              </main>
              <SiteFooter />
            </ToastProvider>
          </ThemeProvider>
        </NeonMode>
        {(process.env.VERCEL === "1" || Boolean(process.env.NEXT_PUBLIC_VERCEL_ENV)) && (
          <>
            <Analytics />
            <SpeedInsights />
          </>
        )}
      </body>
    </html>
  )
}
