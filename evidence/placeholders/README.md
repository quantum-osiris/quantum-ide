# Historical zero-byte placeholders

The files in this directory are the original 0-byte placeholder receipts
committed in `aa9d3b1` (empty git blob `e69de29`). They were never valid
evidence: they contain no JSON, no digest, and no execution event, and every
receipt verifier in this repo rejects them as `MALFORMED_PAYLOAD`.

They are kept here — outside the `evidence/*.receipt.json` glob — so that
historical placeholders remain distinguishable from newly measured evidence.
The genuine, locally executed `osiris.evidence-bundle.v2` receipts produced by
`scripts/ship-advantage-claims.mjs` live one level up in `evidence/`.
