import Link from "next/link"
import type { ReactNode } from "react"

export const panel = "rounded-xl border border-slate-700/70 bg-[#0f1722] p-5"
export const field = "w-full rounded-md border border-slate-600 bg-[#09111a] px-3 py-2 text-sm text-slate-100 focus-visible:outline-2 focus-visible:outline-cyan-400"
export const primary = "rounded-md bg-cyan-300 px-4 py-2 text-sm font-semibold text-[#07141d] hover:bg-cyan-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300"
export const secondary = "rounded-md border border-slate-600 px-3 py-2 text-sm font-medium text-slate-100 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-cyan-300"
export const textLink = "text-sm text-cyan-300 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300"

export function WorkspaceFrame({ title, subtitle, navigation, children }: {
  title: string
  subtitle?: string
  navigation?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="min-h-[75vh] bg-[#09111a] text-slate-100">
      <div className="mx-auto max-w-6xl space-y-7 px-4 py-8 sm:px-8 sm:py-12">
        <header className="flex flex-wrap items-end justify-between gap-5 border-b border-slate-700/70 pb-5">
          <div className="space-y-2">
            <Link href="/mission-control" className={textLink}>Mission Control</Link>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{title}</h1>
            {subtitle && <p className="text-sm text-slate-300">{subtitle}</p>}
          </div>
          {navigation}
        </header>
        {children}
      </div>
    </section>
  )
}

export function WorkspaceError({ children }: { children: ReactNode }) {
  return <p role="alert" className="rounded-md border border-rose-700/70 bg-rose-950/40 p-3 text-sm text-rose-100">{children}</p>
}
