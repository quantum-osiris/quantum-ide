import type React from "react"
import type { Metadata, Viewport } from "next"
import { IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google"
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

const ibmPlexSans = IBM_Plex_Sans({
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-ibm-plex-sans",
})

const ibmPlexMono = IBM_Plex_Mono({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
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
