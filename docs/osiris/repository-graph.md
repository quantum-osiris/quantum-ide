# Repository Graph — Iteration A

GitHub org of record: **`quantum-osiris`** (the 2026-11-30 consolidation pushed rescue branches here and
retired 8 duplicate checkouts to `/home/osiris/_osiris_attic/2026-11-30` with verified bundles).

## Role map (verified local checkouts)

```text
                         quantum-osiris/quantum-ide  (WEB HUB, private)
                         feat/workbench-pipeline @ 45720b8 (unpushed)
                         Vercel prj_R2ST… → quantumagentlab.com
                         Supabase eirdsaeutzkzepibnfxf
                               │ capsule spec / receipt schemas
               ┌───────────────┼──────────────────────────┐
               ▼               ▼                          ▼
 quantum-osiris/osiris-cli   quantum-osiris/dnalang-core   ANDROID (3 candidates, no canonical)
 canonical, public           main @ 90b6805                 devinphillipdavis/osiris-android @ 9cc1bf2
 main @ 346ae554             compiler/runtime               devinphillipdavis/osiris-mobile-termux @ d46364a
 local: chore/root-tidy      │                              quantum-osiris/osiris-edge-bridge @ 1b27e70
   @ 6289df1f (+1)           ▼
 venv ~/.venvs/osiris        quantum-osiris/organism_sim @ 7db7cb8 ──► quantum-osiris/bridge @ 6c336f7
 3,347 tests collected                                                  (IBM drift-check results, ibm_fez)
               │
               ├─► quantum-osiris/osiris-governance @ 78b1fbe (policy, SIMULATED sealing)
               ├─► quantum-osiris/osiris-qec @ 2e360d1
               └─► quantum-osiris/osiris-research-archive @ 304f59df (branch pre-hygiene-20261121)

Reference / showcase: quantinuum-qccd-showcase, intersect-multi-experiment-workflow,
quantumosiris-site (Zenodo index, 77 deposits), quantum-osiris-portfolio, osiris-node-alpha-snapshot
Standalone (other owners): osiris-dnalang/{copilot-sdk-dnalang, flywheel-2026, osiris-3d, osiris-prototype},
devinphillipdavis/{dna-evolver, osiris-cybercontext, qldpc-challenge}
```

## Corrections to the pasted plan

| Plan assumption | Verified reality |
|---|---|
| osiris-cli = `osiris-dnalang/osiris-cli` | Canonical = `quantum-osiris/osiris-cli` (ADMIN). `osiris-dnalang/osiris-cli` is READ-only upstream; its checkout is retired to attic. |
| Android base = `osirisdnalang-spec/living-language-model` | Not cloned locally. Three **local** Android codebases already exist (above), two with IMEs. Evaluate these first. |
| IME reference = `ENKI-420/devn-osd` | Last pushed 2025-12-11; superseded by local `osiris-android/keyboard` and `osiris-mobile-termux` IMEs. |
| RFC 8785 receipts / capsules deferred | Implemented in `45720b8` (unpushed). |
| `quantum-ide` remote unresolvable | Resolved: private `quantum-osiris/quantum-ide`. |

## Dependency edges still to verify (Iteration B/C)

- quantum-ide `worker/osiris_capsule_handler.py` ↔ osiris-cli invocation contract (argv/verbs).
- dnalang-core version consumed by quantum-ide (TS lowering is in-repo; Python side unverified).
- Which Android repo's `PrivacyInputFilter`/`ImeBridgeProtocol` becomes canonical.
