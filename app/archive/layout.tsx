import type { Metadata } from "next"
import type { ReactNode } from "react"
import Link from "next/link"

export const metadata: Metadata = {
  title: "Archive (legacy demos)",
  robots: { index: false, follow: false },
}

/**
 * Legacy demo pages. Their numbers come from Math.random or hard-coded values, not from any
 * measurement, simulator or QPU. Kept for history; not evidence of anything.
 */
export default function ArchiveLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <div role="note" data-archive-banner
        className="sticky top-0 z-[60] border-b border-amber-500/50 bg-amber-950/95 px-4 py-2 text-center text-xs text-amber-200">
        <strong className="font-semibold">Legacy demo — simulated numbers.</strong>{" "}
        Values on this page are generated in the browser, not measured. They are not results.{" "}
        <Link href="/archive" className="underline">All archived pages</Link> ·{" "}
        <Link href="/" className="underline">Back to the workbench</Link>
      </div>
      {children}
    </>
  )
}
