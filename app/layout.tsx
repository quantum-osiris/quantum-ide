import type React from "react"
import type { Metadata, Viewport } from "next"
import { IBM_Plex_Sans, IBM_Plex_Mono } from "next/font/google"
import "./globals.css"
import { Navigation } from "@/components/navigation"
import { MobileNav } from "@/components/mobile-nav"
import { SkipLink } from "@/components/ui/skip-link"
import { ToastProvider } from "@/components/ui/toast-provider"
import { DEFAULT_BRAND_CONFIG } from "@/lib/brand/config"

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
  title: `${DEFAULT_BRAND_CONFIG.productName} — DNA-Lang & OpenQASM 3.0`,
  description: DEFAULT_BRAND_CONFIG.tagline,
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#07090e",
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" suppressHydrationWarning className="dark">
      <body
        className={`${ibmPlexSans.variable} ${ibmPlexMono.variable} font-sans antialiased bg-[#07090e] text-slate-100 min-h-screen`}
      >
        <SkipLink />
        <ToastProvider>
          <Navigation />
          <main id="main-content" tabIndex={-1} className="focus:outline-none pb-16 md:pb-0">
            {children}
          </main>
          <MobileNav />
        </ToastProvider>
      </body>
    </html>
  )
}
