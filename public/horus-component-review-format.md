# HORUS component review export — v1

This is an offline, read-only review format for the Quantum Agent Lab web IDE.
It is not the HORUS CLI admission protocol and does not grant execution, promotion,
or authorization. No signature or receipt is verified by importing an export.
The current web IDE cannot produce an authoritative HORUS qualification receipt.

## Required JSON shape

All keys are mandatory, unknown keys are rejected, and digest fields must be
lowercase 64-character SHA-256 hex strings. The example is a shape description,
not evidence; replace every placeholder with a real value from the frozen harness.

```json
{
  "schema": "horus.component-review.v1",
  "component": "candidate-component",
  "baseline_sha256": "<baseline revision artifact digest>",
  "candidate_sha256": "<candidate revision artifact digest>",
  "suite_sha256": "<frozen task-set digest>",
  "protocol_sha256": "<predeclared evaluation protocol digest>",
  "primary": "completion",
  "pairs": [
    {
      "task_id": "task-001",
      "input_sha256": "<frozen task input digest>",
      "acceptance_sha256": "<frozen acceptance verifier digest>",
      "baseline": {
        "receipt_sha256": "<baseline observation receipt digest>",
        "integrity": "UNKNOWN",
        "acceptance": "UNKNOWN",
        "interventions": 0,
        "recurrences": 0,
        "governance_violations": 0
      },
      "candidate": {
        "receipt_sha256": "<candidate observation receipt digest>",
        "integrity": "UNKNOWN",
        "acceptance": "UNKNOWN",
        "interventions": 0,
        "recurrences": 0,
        "governance_violations": 0
      }
    }
  ]
}
```

Primary metric must be completion, intervention, or recurrence. Count all assigned
tasks, including failures. A completion requires both integrity and acceptance
PASS; acceptance FAIL is a recorded unsuccessful task. Unknown acceptance or
non-passing integrity blocks review. Count operator interventions and pre-registered
failure signatures using deterministic instrumentation, including failed tasks.
Each pair must use the same frozen input, verifier, resource and authorization
budget. No duplicate task IDs or observation receipt digests; no matching baseline
and candidate revision digest. Maximum 1,000 pairs and 2 MB UTF-8 file size.

## Screen versus authority

The caller must supply at least 50 independently sampled matched task pairs.
An exact one-sided sign test screens the direction of improvement on the single
declared primary metric (ties excluded). Proposed magnitude gates are +5 pp
completion, −20% interventions, or −25% recurrence. Relative reduction is undefined
if the baseline count is zero. A numerical screen also requires zero reported
governance violations, no unresolved integrity/acceptance, and no aggregate
regression in the three tracked metrics.

REVIEW_REQUIRED means the numerical screening conditions are met, NOT that the
hypothesis is supported or the component is admitted. Pair independence, receipt
signer identity, matching, time ordering, inclusion of all failures, resource
costs, prespecification and actual verification must be checked by HORUS outside
the page. Sign-test significance does not establish an effect-size confidence
bound. The canonical digest of the imported export identifies its content; it
does not authenticate the file or its claims.

QUARANTINE_RECOMMENDED includes reported integrity/governance issues or
aggregate regressions. INSUFFICIENT_EVIDENCE includes missing sample size,
undefined relative benefit, or screening thresholds not met. No state in this
page changes a running system. No uploads, local storage, cloud fallback, execution
calls or admission APIs are introduced.
