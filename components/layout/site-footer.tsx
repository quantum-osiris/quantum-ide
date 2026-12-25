"use client"

import Link from "next/link"
import Image from "next/image"
import { usePathname } from "next/navigation"

import { COMPANY } from "@/content/company"
import { DEFAULT_BRAND_CONFIG } from "@/lib/brand/config"
import { SITE_PATHWAYS } from "@/lib/navigation/pathways"

/** Legal entity shown on every page (business-verification and compliance reviewers look for it). Source: content/company.ts. */
export const LEGAL_ENTITY = {
  name: COMPANY.legalName,
  street: COMPANY.street,
  locality: COMPANY.locality,
  cage: COMPANY.cageCode,
  email: COMPANY.contactEmail,
} as const

export function SiteFooter() {
  const pathname = usePathname() ?? "/"
  const year = new Date().getFullYear()

  // On the root IDE Workbench (`/`), render a compact single-row status-bar footer so the 3-pane IDE
  // fits cleanly inside 100dvh with zero document scroll while keeping legal entity & links visible.
  if (pathname === "/" || pathname === "/workbench") {
    return (
      <footer className="border-t border-[#162033] bg-[#07090e] px-3 py-0.5 text-[11px] text-slate-400 sm:px-5">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-2">
          <address className="not-italic truncate">
            <span className="font-medium text-slate-300">
              {DEFAULT_BRAND_CONFIG.productName} · {LEGAL_ENTITY.name}
            </span>{" "}
            <span className="hidden min-[1350px]:inline text-slate-500">
              ({LEGAL_ENTITY.locality} · CAGE {LEGAL_ENTITY.cage})
            </span>
          </address>
          <a href="https://neon.com/" target="_blank" rel="noopener noreferrer" aria-label="Workspace storage powered by Neon"
            className="hidden shrink-0 items-center rounded text-xs hover:underline lg:inline-flex">
            <span>Workspace storage powered by</span>
            <Image unoptimized src="/neon/neon-logo-light-color-safe-area.svg" alt="Neon" width={64} height={22} className="dark:hidden" />
            <Image unoptimized src="/neon/neon-logo-dark-color-safe-area.svg" alt="Neon" width={64} height={22} className="hidden dark:block" />
          </a>
          <nav aria-label="Legal" className="flex flex-wrap items-center gap-3 text-[11px]">
            <Link href="/terms#independence" className="hover:text-slate-200 hover:underline">
              Independent research
            </Link>
            <Link href="/about" className="hover:text-slate-200 hover:underline">
              About
            </Link>
            <Link href="/mission-control" className="hover:text-slate-200 hover:underline">
              Council &amp; Tasks
            </Link>
            <Link href="/privacy" className="hover:text-slate-200 hover:underline">
              Privacy
            </Link>
            <Link href="/terms" className="hover:text-slate-200 hover:underline">
              Terms
            </Link>
            <a href={COMPANY.githubUrl} className="hover:text-slate-200 hover:underline">
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    )
  }

  return (
    <footer className="border-t border-slate-800 bg-[#07090e] px-4 py-6 text-xs text-slate-400">
      <nav aria-label="Pathways" className="mx-auto mb-5 grid max-w-7xl gap-4 sm:grid-cols-3">
        {SITE_PATHWAYS.map((pathway) => (
          <div key={pathway.title}>
            <h2 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">{pathway.title}</h2>
            <ul className="space-y-1">
              {pathway.links.map((link) => (
                <li key={`${pathway.title}-${link.label}`}>
                  <Link href={link.href} className="text-slate-300 hover:text-slate-100 hover:underline">
                    {link.label}
                  </Link>
                  <span className="text-slate-500"> · {link.note}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="mx-auto flex max-w-7xl flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <address className="not-italic leading-relaxed">
          <span className="font-semibold text-slate-200">
            {DEFAULT_BRAND_CONFIG.productName} is operated by {LEGAL_ENTITY.name}
          </span>
          <br />
          {LEGAL_ENTITY.street}, {LEGAL_ENTITY.locality} · CAGE {LEGAL_ENTITY.cage} ·{" "}
          <a href={`mailto:${LEGAL_ENTITY.email}`} className="text-cyan-400 hover:underline">
            {LEGAL_ENTITY.email}
          </a>
        </address>
        <nav aria-label="Legal" className="flex flex-wrap gap-4">
          <Link href="/about" className="hover:text-slate-200 hover:underline">
            About
          </Link>
          <Link href="/benchmarks" className="hover:text-slate-200 hover:underline">
            Benchmarks
          </Link>
          <Link href="/verify" className="hover:text-slate-200 hover:underline">
            Verify &amp; Ledger
          </Link>
          <Link href="/mission-control" className="hover:text-slate-200 hover:underline">
            Council &amp; Tasks
          </Link>
          <Link href="/privacy" className="hover:text-slate-200 hover:underline">
            Privacy
          </Link>
          <Link href="/terms" className="hover:text-slate-200 hover:underline">
            Terms
          </Link>
          <a href={COMPANY.githubUrl} className="hover:text-slate-200 hover:underline">
            GitHub
          </a>
        </nav>
      </div>
      <p className="mx-auto mt-3 max-w-7xl text-slate-500">
        © {year} {LEGAL_ENTITY.name}. Independent engineering work; not affiliated with, sponsored, or endorsed by
        Quantinuum, IBM, IonQ, or AWS. Quantinuum, Nexus, TKET, Guppy, Helios, and System Model H2 are trademarks or
        service marks of Quantinuum. All other trademarks belong to their respective owners.
      </p>
    </footer>
  )
}
