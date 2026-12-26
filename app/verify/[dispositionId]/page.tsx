import Link from "next/link"
import { identityBackend } from "@/lib/neon/identity"
import { publicProof } from "@/lib/neon/publication"
import { createClient } from "@supabase/supabase-js"
import { ArrowLeft, CheckCircle2, ExternalLink, ShieldAlert, ShieldCheck } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { workspaceConfig } from "@/lib/osiris-hosted-workspace/config"
import { UUID_RE } from "@/lib/osiris/cli-contracts"
import {
  computeProofRecordDigest,
  getReferencePublicProof,
  type PublicProofRecord,
} from "@/lib/osiris/public-proof"

export const dynamic = "force-dynamic"

function getPublicClient() {
  const ws = workspaceConfig()
  const url = ws?.url ?? process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? process.env.SUPABASE_URL?.trim()
  const key =
    ws?.key ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ??
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

export default async function PublicProofPage({
  params,
}: {
  params: Promise<{ dispositionId: string }>
}) {
  const { dispositionId } = await params

  if (!UUID_RE.test(dispositionId)) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-10 space-y-4">
        <Link href="/verify">
          <Button variant="ghost" size="sm" className="gap-1.5">
            <ArrowLeft className="h-4 w-4" /> Back to Verifier
          </Button>
        </Link>
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-6">
          <h1 className="text-xl font-bold flex items-center gap-2 text-amber-200">
            <ShieldAlert className="h-5 w-5" /> Invalid Disposition UUID
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            The requested proof identifier is not a valid UUID. Provide a published verification disposition UUID.
          </p>
        </div>
      </main>
    )
  }

  const native = identityBackend() === "neon"
  const client = native ? null : getPublicClient()
  let proof: PublicProofRecord | null = native
    ? await publicProof(dispositionId).catch(() => null)
    : null

  if (client) {
    const { data } = await client
      .from("public_verification_proofs")
      .select(
        "disposition_id, title, compiler_version, evidence_class, hardware, verified_status, input_sha256, output_sha256, verifier_signature, verifier_id, zenodo_doi, published_at",
      )
      .eq("disposition_id", dispositionId)
      .single()

    if (data) proof = data as PublicProofRecord
  }

  if (!proof) {
    proof = getReferencePublicProof(dispositionId)
  }

  if (!proof) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-10 space-y-4">
        <Link href="/verify">
          <Button variant="ghost" size="sm" className="gap-1.5">
            <ArrowLeft className="h-4 w-4" /> Back to Verifier
          </Button>
        </Link>
        <div className="rounded-lg border border-border bg-card/60 p-6 space-y-2">
          <h1 className="text-xl font-bold flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-amber-400" /> Public Proof Not Found
          </h1>
          <p className="text-sm text-muted-foreground">
            No opt-in public verification proof is published for disposition{" "}
            <code className="font-mono text-xs">{dispositionId}</code>. Private tenant dispositions are never exposed
            without explicit publication.
          </p>
        </div>
      </main>
    )
  }

  const proofDigest = computeProofRecordDigest(proof)
  const badgePath = `/api/verify/${proof.disposition_id}?format=svg`
  const markdownSnippet = `[![Quantum Agent Lab Verification](https://www.quantumagentlab.com${badgePath})](https://www.quantumagentlab.com/verify/${proof.disposition_id})`

  const statusTone =
    proof.verified_status === "VERIFIED"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : proof.verified_status === "FAILED_PARITY"
        ? "border-red-500/40 bg-red-500/10 text-red-300"
        : "border-amber-500/40 bg-amber-500/10 text-amber-300"

  return (
    <main className="mx-auto max-w-3xl px-4 py-10 space-y-6">
      <div className="flex items-center justify-between gap-2">
        <Link href="/verify">
          <Button variant="ghost" size="sm" className="gap-1.5">
            <ArrowLeft className="h-4 w-4" /> Back to Verifier
          </Button>
        </Link>
        <a
          href={`/api/verify/${proof.disposition_id}`}
          className="text-xs font-mono text-cyan-400 hover:underline flex items-center gap-1"
        >
          Raw JSON Proof <ExternalLink className="h-3 w-3" />
        </a>
      </div>

      <section className="rounded-xl border border-border bg-card/70 p-6 space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline" className={`font-mono ${statusTone}`}>
            {proof.verified_status === "VERIFIED" ? (
              <ShieldCheck className="h-3.5 w-3.5 mr-1" />
            ) : (
              <ShieldAlert className="h-3.5 w-3.5 mr-1" />
            )}
            {proof.verified_status}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs">
            {proof.evidence_class}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs">
            hardware={String(proof.hardware)}
          </Badge>
        </div>

        <div>
          <h1 className="text-2xl font-bold">{proof.title}</h1>
          <p className="mt-1 text-xs font-mono text-muted-foreground">
            Disposition ID: {proof.disposition_id}
            {proof.verifier_signature === null ? " (reserved sample preview ID)" : ""} · Timestamp{" "}
            {new Date(proof.published_at).toUTCString()}
            {proof.verifier_signature === null ? " (static fixture)" : ""}
          </p>
        </div>

        <dl className="grid gap-3 text-xs font-mono border-t border-border pt-4">
          <div className="grid sm:grid-cols-3 gap-1">
            <dt className="text-muted-foreground">Compiler Version</dt>
            <dd className="sm:col-span-2 break-all">{proof.compiler_version}</dd>
          </div>
          <div className="grid sm:grid-cols-3 gap-1">
            <dt className="text-muted-foreground">Input SHA-256</dt>
            <dd className="sm:col-span-2 break-all text-cyan-300">{proof.input_sha256}</dd>
          </div>
          <div className="grid sm:grid-cols-3 gap-1">
            <dt className="text-muted-foreground">Output SHA-256</dt>
            <dd className="sm:col-span-2 break-all text-cyan-300">{proof.output_sha256}</dd>
          </div>
          <div className="grid sm:grid-cols-3 gap-1">
            <dt className="text-muted-foreground">Canonical Proof Digest</dt>
            <dd className="sm:col-span-2 break-all text-emerald-300">{proofDigest}</dd>
          </div>
          <div className="grid sm:grid-cols-3 gap-1">
            <dt className="text-muted-foreground">Verifier Worker</dt>
            <dd className="sm:col-span-2 break-all">{proof.verifier_id ?? "independent-verifier"}</dd>
          </div>
          {proof.verifier_signature && (
            <div className="grid sm:grid-cols-3 gap-1">
              <dt className="text-muted-foreground">HMAC-SHA256 Signature</dt>
              <dd className="sm:col-span-2 break-all">{proof.verifier_signature}</dd>
            </div>
          )}
          {proof.zenodo_doi && (
            <div className="grid sm:grid-cols-3 gap-1">
              <dt className="text-muted-foreground">Zenodo Archive DOI</dt>
              <dd className="sm:col-span-2">
                <a
                  href={`https://doi.org/${encodeURIComponent(proof.zenodo_doi)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-cyan-400 hover:underline inline-flex items-center gap-1"
                >
                  {proof.zenodo_doi} <ExternalLink className="h-3 w-3" />
                </a>
              </dd>
            </div>
          )}
        </dl>

        <div className="border-t border-border pt-4 space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            Embeddable Verification Badge (README / Paper Artifact)
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={badgePath} alt={`Verification badge: ${proof.verified_status}`} width={290} height={24} />
          <pre className="rounded border border-border bg-background p-2.5 text-[11px] font-mono overflow-x-auto">
            {markdownSnippet}
          </pre>
        </div>

        <p className="text-xs text-muted-foreground border-t border-border pt-3">
          {proof.verifier_signature ? (
            <>
              Integrity disclaimer: this signed SHA-256 record attests to deterministic input/output digest matching
              recorded by <code className="font-mono">{proof.verifier_id ?? "verifier"}</code>. It is an integrity check
              only and does not by itself validate scientific claims. When <code>hardware=false</code>, execution
              occurred on a classical simulator rather than physical quantum hardware.
            </>
          ) : (
            <>
              Integrity disclaimer: this is an <strong>unsigned SHA-256 integrity record</strong> (
              <code>verifier_signature: null</code>) generated from deterministic preview fixtures for inspection. Two
              unsigned SHA-256 digests establish input/output hash reproducibility only — they do not establish
              hardware execution or scientific validity.
            </>
          )}
        </p>
      </section>
    </main>
  )
}
