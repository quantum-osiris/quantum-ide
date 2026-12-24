/**
 * Research records can name hardware that the workbench does not offer.
 * The identifier check for a receipt must stay separate from dispatch.
 * Keep in sync with worker/osiris_receipt_verifier.py.
 */
function compactId(value: string): string {
  return value.toLowerCase().replace(/[\s._:/-]+/g, "")
}

export function isOfflineQuantinuumBackend(value: string): boolean {
  const id = compactId(value)
  // A version suffix or parenthesized description must not turn an emulator into a device.
  return /(?:helios|h[12])[ ._:/-]*[0-9]+(?:sc|le|e|elite)(?:$|[^a-z0-9])/i.test(value) ||
    id.includes("quantinuumapioffline") ||
    /(?:helios|h[12])\d*(?:sc|e|le|elite|emulator|simulator|syntaxchecker)$/.test(id) ||
    /^(?:quantinuum|quantinuumnexus|quantinuumqccdalltoall|qnexus|nexus|helios|h[12]|qccd|selene)$/.test(id)
}

export function isRetiredTarget(value: unknown): boolean {
  if (typeof value !== "string") return false
  const id = compactId(value)
  return isOfflineQuantinuumBackend(value) ||
    /quantinuum|honeywell|helios/.test(id) ||
    /^(?:qnexus|nexus|(?:systemmodel|nexus)?h[12]\d*)$/.test(id) ||
    /(?:^|[\s._:/-])(?:nexus|h[12])(?:$|[\s._:/-])/i.test(value)
}
