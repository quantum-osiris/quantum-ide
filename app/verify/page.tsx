"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { ArrowRight, Loader2, ShieldAlert, ShieldCheck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import { DEMO_HELIOS_PROOF_ID } from "@/lib/osiris/public-proof"
import { EXAMPLE_BUNDLE, VERIFY_ROUTE, parseVerifyReply, readBundle, type VerifyView } from "@/lib/osiris/verify-view"
import { MEASURED_QEC_FEZ_ROWS, VERIFIED_EVIDENCE_LEDGER } from "@/lib/quantum/workspace-data"

/** Paste a PQA verification bundle; `POST /api/pqa/verify` decides. This page decides nothing. */
export default function VerifyPage() {
  const router = useRouter()
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<VerifyView | null>(null)
  const [error, setError] = useState("")
  const [proofLookupId, setProofLookupId] = useState("")
  const [lookupError, setLookupError] = useState("")

  async function verify() {
    setView(null); setError("")
    const b = readBundle(text)
    if (!b.ok) { setError(b.error); return }
    setBusy(true)
    try {
      const res = await fetch(VERIFY_ROUTE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b.body), cache: "no-store" })
      const v = parseVerifyReply(await res.json())
      if (v) setView(v); else setError("The verifier answered in an unexpected shape; treated as not verified.")
    } catch {
      setError("The verifier could not be reached; nothing was verified.")
    } finally { setBusy(false) }
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8" data-verify={view ? (view.verified ? "verified" : "not-verified") : "idle"}>
      <h1 className="text-2xl font-bold">Verify a receipt</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Checks that a manifest and its results match their SHA-256 digests, and that an OSIRIS receipt in the connected
        ledger records both. It is an integrity check only: it does not show that hardware ran anything or that a
        result is scientifically valid.
      </p>
      <Textarea className="mt-4 min-h-[220px] font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)}
        placeholder={EXAMPLE_BUNDLE} aria-label="Verification bundle (JSON)" spellCheck={false} />
      <Button className="mt-3" onClick={() => void verify()} disabled={busy || !text.trim()}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Verify
      </Button>
      {error && <p role="alert" className="mt-4 rounded border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">{error}</p>}
      {view && (
        <section aria-label="Verification result" className="mt-4 rounded-lg border border-border bg-card/50 p-4 text-sm">
          <p className={`flex items-center gap-2 font-semibold ${view.verified ? "text-emerald-300" : "text-amber-300"}`}>
            {view.verified ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
            {view.verified ? "INTEGRITY VERIFIED" : "NOT VERIFIED"} <span className="font-mono text-xs text-muted-foreground">{view.status}</span>
          </p>
          <p className="mt-1">{view.statusText}</p>
          {view.error && <p className="mt-1 text-amber-200">{view.error}</p>}
          <ul className="mt-3 space-y-1 font-mono text-xs">
            {view.checks.map((c) => (
              <li key={c.name}><span className={c.state === "MATCH" ? "text-emerald-300" : "text-amber-300"}>{c.state}</span> {c.label}</li>
            ))}
          </ul>
          {view.disclaimer && <p className="mt-3 text-xs text-muted-foreground">{view.disclaimer}</p>}
        </section>
      )}

      <section className="mt-8 rounded-lg border border-border bg-card/40 p-4 space-y-3">
        <h2 className="text-base font-semibold">Look up a public verification proof</h2>
        <p className="text-xs text-muted-foreground">
          Enter an opt-in published disposition UUID to inspect its canonical SHA-256 hashes, Zenodo DOI link, and
          embeddable SVG badge.
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const trimmed = proofLookupId.trim()
            if (!UUID_RE.test(trimmed)) {
              setLookupError("Enter a valid disposition UUID (e.g. 00000000-0000-4000-8000-000000000000).")
              return
            }
            setLookupError("")
            router.push(`/verify/${encodeURIComponent(trimmed)}`)
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <Input
            value={proofLookupId}
            onChange={(e) => setProofLookupId(e.target.value)}
            placeholder="Disposition UUID..."
            aria-label="Published disposition UUID"
            className="font-mono text-xs"
          />
          <Button type="submit" variant="outline" className="gap-1.5 bg-transparent shrink-0">
            Open Proof <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </form>
        {lookupError && <p className="text-xs text-amber-300">{lookupError}</p>}
        <div className="pt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 text-xs text-muted-foreground">
          <span>Want to preview the cryptographic proof page &amp; embeddable SVG badge right away?</span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => router.push(`/verify/${DEMO_HELIOS_PROOF_ID}`)}
            className="gap-1.5 text-xs"
          >
            Inspect Live Helios QEC Reference Proof <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </section>

      <details className="mt-8 rounded-lg border border-border bg-card/40 p-4">
        <summary className="cursor-pointer text-sm font-semibold">
          Reference Hardware-Attested Benchmarks &amp; Published Evidence Ledger ({VERIFIED_EVIDENCE_LEDGER.length}{" "}
          records)
        </summary>
        <div className="mt-4 space-y-4 text-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono border-collapse">
              <thead>
                <tr className="border-b border-border text-muted-foreground">
                  <th className="py-1.5 pr-3">ibm_fez Sector</th>
                  <th className="py-1.5 pr-3">Code</th>
                  <th className="py-1.5 pr-3">Majority / MWPM Err</th>
                  <th className="py-1.5">Suppression</th>
                </tr>
              </thead>
              <tbody>
                {MEASURED_QEC_FEZ_ROWS.map((row) => (
                  <tr key={`${row.sector}-${row.distance}-${row.rounds}`} className="border-b border-border/50">
                    <td className="py-1.5 pr-3">{row.sector}</td>
                    <td className="py-1.5 pr-3">
                      d={row.distance}, R={row.rounds}
                    </td>
                    <td className="py-1.5 pr-3">
                      {row.majorityErrorPct}% / {row.mwpmErrorPct}%
                    </td>
                    <td className="py-1.5">{row.suppressionFactor}×</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-1.5">
            {VERIFIED_EVIDENCE_LEDGER.map((rec) => (
              <li key={rec.id} className="rounded border border-border/60 bg-background/60 p-2 font-mono">
                <span className="font-semibold text-foreground">{rec.title}</span> · {rec.verdict} ·{" "}
                {rec.backend} ({rec.shots.toLocaleString()} shots)
                {rec.doi && (
                  <>
                    {" "}
                    ·{" "}
                    <a
                      href={`https://doi.org/${encodeURIComponent(rec.doi)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-cyan-400 hover:underline"
                    >
                      DOI: {rec.doi}
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      </details>
    </main>
  )
}
