/**
 * One shared evidence vocabulary for Quantum Agent Lab (audit 2026-12-20, Phase 5.2 and Phase 7).
 *
 * Three independent dimensions. None of them implies another:
 *   EvidenceClass      where a number came from (simulation, model, hardware report, attested hardware, replication)
 *   ExperimentVerdict  what the pre-registered test concluded (supported, not supported, null, withdrawn, ...)
 *   ResultLabel        how a single displayed value was produced (simulator run, formula, heuristic, unavailable)
 *
 * Cryptographic integrity (hashes, signatures, ledger inclusion) is a fourth thing again: it shows a record was
 * not altered, not that its scientific claim is right. Nothing in this module derives a verdict from integrity.
 *
 * The older vocabularies stay where they are (ledger records, receipts, the decision matrix). The functions below
 * map them onto this one, conservatively: a mapping never moves a record to a stronger evidence class than its
 * source data supports. Erasable TypeScript with no imports, so `node --test` loads it directly.
 */

export const EVIDENCE_CLASSES = [
  "SIMULATED",
  "MODELED",
  "HARDWARE_REPORTED",
  "HARDWARE_ATTESTED",
  "INDEPENDENTLY_REPLICATED",
] as const
export type EvidenceClass = (typeof EVIDENCE_CLASSES)[number]

export const EXPERIMENT_VERDICTS = ["SUPPORTED", "PARTIALLY_SUPPORTED", "NOT_SUPPORTED", "NULL_RESULT", "WITHDRAWN"] as const
export type ExperimentVerdict = (typeof EXPERIMENT_VERDICTS)[number]

export const RESULT_LABELS = [
  "SIMULATOR_MEASURED",
  "HARDWARE_MEASURED",
  "ANALYTIC_MODEL",
  "HEURISTIC_ESTIMATE",
  "UNAVAILABLE",
] as const
export type ResultLabel = (typeof RESULT_LABELS)[number]

/** Shown wherever a hash, signature or ledger proof sits next to a scientific result. */
export const INTEGRITY_IS_NOT_VALIDITY =
  "Cryptographic integrity shows a record was not altered. It does not establish that the scientific claim is valid."

/**
 * What each evidence class requires. HARDWARE_ATTESTED needs a provider-signed or otherwise independently checkable
 * job record that this platform has verified; job IDs and DOIs supplied by the author are HARDWARE_REPORTED.
 */
export const EVIDENCE_CLASS_MEANING: Record<EvidenceClass, string> = {
  SIMULATED: "Produced by a classical simulation of the circuit.",
  MODELED: "Produced by a stated formula, model or estimate; no circuit was run for this number.",
  HARDWARE_REPORTED: "Run on quantum hardware according to the author's records (job IDs, deposits); not verified by this platform against a provider-signed record.",
  HARDWARE_ATTESTED: "Run on quantum hardware, and the job record was verified by this platform against a provider-signed or independently checkable source.",
  INDEPENDENTLY_REPLICATED: "Reproduced by a party other than the original author.",
}

export interface CanonicalEvidence {
  /** null when the record is not an experiment (for example a claims-register entry). */
  evidenceClass: EvidenceClass | null
  verdict: ExperimentVerdict
  /** Why the mapping chose this class, in one line, for audit and API consumers. */
  basis: string
}

/** The fields of a ledger record this mapping reads (see EvidenceRecord in workspace-data.ts). */
export interface LedgerLikeRecord {
  evidenceClass: "HARDWARE_REPORTED" | "SIMULATED_BENCHMARK" | "FALSIFIED_QUARANTINED"
  evidenceTag?: "HARDWARE" | "SIMULATED" | "REGISTER"
  verdict: "SUPPORTED" | "PARTIAL" | "NULL" | "REFUTED"
  withdrawn?: boolean
}

const LEDGER_VERDICT: Record<LedgerLikeRecord["verdict"], ExperimentVerdict> = {
  SUPPORTED: "SUPPORTED",
  PARTIAL: "PARTIALLY_SUPPORTED",
  NULL: "NULL_RESULT",
  REFUTED: "NOT_SUPPORTED",
}

/**
 * Map a curated ledger record to the shared vocabulary.
 *
 * The ledger's `HARDWARE_REPORTED` means "hardware run with job IDs and a DOI deposited by the author". The site
 * does not check those jobs against IBM Quantum's job API or another provider-signed record, so it stays
 * HARDWARE_REPORTED; HARDWARE_ATTESTED is reserved for provider-verified jobs (owner decision, 2026-12-21).
 * `FALSIFIED_QUARANTINED` is a verdict, not an evidence source; register entries carry no evidence class.
 */
export function canonicalFromLedger(record: LedgerLikeRecord): CanonicalEvidence {
  const verdict: ExperimentVerdict = record.withdrawn ? "WITHDRAWN" : LEDGER_VERDICT[record.verdict]
  if (record.evidenceClass === "HARDWARE_REPORTED" || record.evidenceTag === "HARDWARE") {
    return { evidenceClass: "HARDWARE_REPORTED", verdict, basis: "Hardware job IDs and DOI from the author's deposit; not verified against a provider-signed record by this platform." }
  }
  if (record.evidenceClass === "SIMULATED_BENCHMARK" || record.evidenceTag === "SIMULATED") {
    return { evidenceClass: "SIMULATED", verdict, basis: "Classical simulation." }
  }
  return { evidenceClass: null, verdict, basis: "Claims-register entry; no experiment of its own." }
}

/** Receipt `evidence_class` values (evidence-receipt.ts, paper-drafts.ts) onto the shared classes. */
export function canonicalFromReceipt(input: {
  evidenceClass: "SIMULATED" | "MODELED" | "ESTIMATED" | "HARDWARE_VERIFIED" | "MIXED_ESTIMATE"
  /** True only when the receipt's signature verified and its signer is trusted (verifyEvidenceReceipt). */
  signatureVerifiedAndTrusted?: boolean
  hardware?: boolean
}): EvidenceClass {
  switch (input.evidenceClass) {
    case "SIMULATED":
      return "SIMULATED"
    case "MODELED":
    case "ESTIMATED":
    case "MIXED_ESTIMATE":
      return "MODELED"
    case "HARDWARE_VERIFIED":
      // A signature proves who issued the receipt. Attestation also needs the hardware flag to agree.
      return input.hardware === true && input.signatureVerifiedAndTrusted === true ? "HARDWARE_ATTESTED" : "HARDWARE_REPORTED"
  }
}

/** The decision matrix's cell labels (decision-matrix.ts) onto the shared result labels. */
export function resultLabelFor(label: "MEASURED" | "MODELED" | "ESTIMATED" | "UNAVAILABLE" | "NOT_APPLICABLE", context: { hardware: boolean } = { hardware: false }): ResultLabel | "NOT_APPLICABLE" {
  switch (label) {
    case "MEASURED":
      return context.hardware ? "HARDWARE_MEASURED" : "SIMULATOR_MEASURED"
    case "MODELED":
      return "ANALYTIC_MODEL"
    case "ESTIMATED":
      return "HEURISTIC_ESTIMATE"
    case "UNAVAILABLE":
      return "UNAVAILABLE"
    case "NOT_APPLICABLE":
      return "NOT_APPLICABLE"
  }
}

export type PublicProofDecision =
  | { ok: true; evidenceClass: "SIMULATED" }
  | { ok: false; status: 409; code: "HARDWARE_ATTESTATION_UNAVAILABLE"; message: string }

/**
 * Which evidence class a public verification proof may carry. The runs ledger records `hardware: true` for any
 * non-dry-run `submit` (lifecycle: HARDWARE_SUBMITTED, or REFUSED when it failed). That is not attestation, and
 * there is no provider-signed job record to check yet, so a hardware run is refused rather than published as
 * HARDWARE_ATTESTED (audit QAL-PROV-006).
 */
export function decidePublicProofEvidence(run: { hardware: boolean }): PublicProofDecision {
  if (run.hardware) {
    return {
      ok: false,
      status: 409,
      code: "HARDWARE_ATTESTATION_UNAVAILABLE",
      message: "This disposition comes from a hardware submission, but no provider-attested job record is available, so it cannot be published as hardware-attested evidence.",
    }
  }
  return { ok: true, evidenceClass: "SIMULATED" }
}
