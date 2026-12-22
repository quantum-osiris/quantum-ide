/**
 * Public proof identifiers, kept apart from public-proof.ts so the browser can use them without pulling
 * `node:crypto` (crypto-browserify) into the /verify bundle and every page that prefetches it.
 */
export const DEMO_H2_QEC_PROOF_ID = "11111111-1111-4111-8111-111111111111"
