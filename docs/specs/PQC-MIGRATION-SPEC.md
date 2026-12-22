# Post-Quantum Cryptography: System Specification, AI Boundaries and Acceptance Criteria

Quantum Agent Lab (`quantum-ide`). Status: **Proposed**, 2026-12-22.

Scope: the Next.js app on Vercel, its Supabase project, the Python worker (`worker/`), the HORUS loopback path, and the
evidence artefacts the app produces and checks: receipts, capsules and ledgers.

How to read this document:

- **Measured**: run on Node Beta (WSL2, x86_64) on 2026-12-22 with the command shown or named.
- **Code**: read from the file and line named.
- **Primary**: the standards body's or vendor's own page (see Sources).
- **Secondary, confirm**: a third-party or conflicting report. Confirm it at the primary source before relying on it.
- **Proposed**: not built.

## 1. Summary

1. **Transport is already hybrid post-quantum on the paths that matter for harvest-now-decrypt-later.**
   - Vercel's edge has negotiated `X25519MLKEM768` by default for TLS 1.3 since 2025-11-07, for Chrome 131+, Firefox 132+
     and Safari 26+ (Primary).
   - Supabase's project APIs negotiate it too (Primary).
   - Node 22.24.0, the version used here, offers it by default as a TLS client. Measured: a server that accepts only
     `X25519MLKEM768` accepted Node's default client and refused an X25519-only client.
   - What remains: confirm the production hostname (PQC-AC-01) and keep the guarantee under test.
2. **The real long-term exposure is signatures on long-lived evidence.**
   - Receipts and capsules are signed with Ed25519 (Code: `lib/quantum/evidence-receipt.ts:105`, `lib/osiris/capsule.ts`).
     A cryptographically relevant quantum computer (CRQC) could forge them retroactively.
   - The final NIST IR 8547 (2026-10-27; Secondary, confirm) deprecates quantum-vulnerable signatures, Ed25519 included,
     after 2030 and disallows them after 2035.
   - Response: an Ed25519 + ML-DSA-65 envelope that verifies only when **both** signatures verify (section 5.2).
3. **The symmetric and hash primitives need no algorithm change:**
   - AES-256-GCM vault
   - HMAC-SHA256 approval tokens and webhooks
   - SHA-256 hash chains

   Grover's algorithm leaves AES-256 and SHA-256 preimage resistance at about 128-bit strength.
4. **Two modules present themselves as quantum-safe security but are not cryptography.**
   - `lib/11dcrsm/kyber-security.ts`:
     - "encrypts" with a repeating-key XOR (line 139);
     - generates "Kyber" keys from a linear congruential generator (LCG);
     - issues an unsigned base64 "sovereign token" (`createSovereignToken`, line 266) that `validateSovereignToken`
       (line 290) accepts if it is merely well-formed and unexpired;
     - uses `Math.random()` in identity data (line 382).
   - `lib/quantum-jwt-cache.ts`: an "entanglement-inspired JWT cache".
   - Neither is live today: `CRSMProvider` is never rendered, `sovereignToken` is never read, and `quantum-jwt-cache.ts` has
     no importers. But `lib/dna-lang/index.ts` re-exports the first one, and the code reads as real protection.
     Remove or quarantine both (PQC-AC-04).
5. **The receipt signer is hand-rolled.** `worker/osiris_capsule_handler.py` signs receipts (`--sign-key`) with a
   pure-Python RFC 8032 implementation (`ed25519_sign_raw`, line 151). Python big-integer arithmetic is not constant-time.
   Replace it with a vetted library when ML-DSA is added; the same library provides both (section 5.6).
6. **The runtimes need upgrading before ML-DSA can ship.**
   - Measured: Node 22.24.0's `node:crypto` has no ML-DSA or ML-KEM, and Python `cryptography` 46.0.5 has neither.
   - ML-DSA arrives with Node ≥ 24.7 (Secondary, confirm the exact version) and with pyca/cryptography ≥ 49.0.0 on
     OpenSSL ≥ 3.5 (Primary changelog).
   - The local OpenSSL 3.5.5 CLI already supports ML-KEM, ML-DSA and SLH-DSA (Measured).
7. **AI has a hard boundary.** Models may draft inventory entries, explanations and migration diffs. Algorithms,
   parameters, rotation, fallback and every "verified" status are decided by deterministic code and the operator
   (section 6).

## 2. Cryptographic inventory

| # | Asset or flow | Primitive | Code | Quantum exposure | Action |
| --- | --- | --- | --- | --- | --- |
| C1 | Browser ↔ Vercel edge | TLS 1.3. `X25519MLKEM768` by default, X25519 for older clients. Classical certificate. | Platform | Harvest-now-decrypt-later is mitigated for PQ-capable clients. Authentication is classical, but forging it needs a CRQC at connection time, not later. | Confirm the hostname (PQC-AC-01). No app change. |
| C2 | Server functions → Supabase, GitHub, Zenodo, model providers | TLS 1.3 through the Node runtime | Platform plus each destination | Node 22.24 offers hybrid (Measured). Supabase accepts it (Primary). Other destinations are unknown. | Destination probe matrix (PQC-AC-02). Pin the Node major (PQC-AC-16). |
| C3 | Evidence receipts | Optional Ed25519 signature over the RFC 8785 preimage | Signing: `worker/osiris_capsule_handler.py` (`sign_ed25519_pem_message`, `--sign-key`). Checking: `lib/quantum/evidence-receipt.ts:1059` through the injected `verifyEd25519Signature` (line 525). | Retroactive forgery after a CRQC | Hybrid envelope (section 5.2). Phase 1. |
| C4 | Execution capsules | Ed25519, required for `privileged:hardware-submit` | `lib/osiris/capsule.ts` (`verifyExecutionCapsule`, callback at line 310); `worker/osiris_capsule_handler.py` (`verify_capsule`) | Forgery after a CRQC. Capsules expire (`expires_at`), so lower priority than receipts. | Hybrid. Phase 2. |
| C5 | Dual-substrate signatures | Ed25519 or ECDSA P-256 | `lib/osiris/dual-substrate.ts:34` (`SignatureAlgorithm`) | Forgery after a CRQC | Add ML-DSA through the registry. Phase 2. |
| C6 | Vault (OAuth tokens) | AES-256-GCM with a random 96-bit IV per encryption | `lib/osiris/vault-crypto.ts:28` | None (256-bit symmetric) | Keep. Review key custody. |
| C7 | Approval tokens, tenant, GitHub and Stripe webhooks, audit export | HMAC-SHA256 with `timingSafeEqual` | `approval-token.ts`, `tenant-webhooks.ts`, `github-webhook.ts`, `billing.ts`, `app/api/osiris/audit/export/route.ts` | None | Keep |
| C8 | Ledgers and content digests | SHA-256 over RFC 8785 bytes | `lib/osiris/evidence-ledger.ts`, `lib/osiris/jcs.ts` | None in practice | Keep |
| C9 | Supabase session tokens | Supabase Auth, signed with the project's configured key; the algorithm is not visible in this repo | Platform | Short-lived; forgery needs a CRQC at the time of use | Track the vendor. Record the algorithm (open item). |
| C10 | Toy "quantum-safe" code | Repeating-key XOR, LCG, unsigned tokens | `lib/11dcrsm/kyber-security.ts`, `lib/quantum-jwt-cache.ts` | Not applicable: this is not cryptography | Remove or quarantine (PQC-AC-04). Phase 0. |
| C11 | UI claim "Ed25519 / Dilithium keypair" | Copy only | `app/sovereign-stack/page.tsx:42` | ML-DSA is not implemented, so the claim is unsupported | Label it planned; use the FIPS name ML-DSA (PQC-AC-05) |
| C12 | Randomness | `randomBytes`, `getRandomValues`, `randomUUID` in security code; `Math.random` only in C10 | `vault-crypto.ts`, `approval-token.ts`, `onboarding-server.ts` | Not applicable | Guard with a test (PQC-AC-15) |

## 3. Threat model

| ID | Threat | Notes | Control |
| --- | --- | --- | --- |
| T-PQ1 | Harvest now, decrypt later | Passive interception by a third party. It produces no signal on our systems, so no anomaly detector can see it. | Post-quantum key exchange at the time of capture (C1, C2) |
| T-PQ2 | Retroactive forgery of long-lived signatures (receipts, ledger checkpoints, capsules) | Evidence is meant to stay checkable for years. Once a CRQC exists, Ed25519 alone cannot tell a forgery from the original. | ML-DSA co-signature from Phase 1; public anchoring where it already exists (Zenodo DOIs) |
| T-PQ3 | Downgrade | Stripping the PQ signature, or forcing a classical-only handshake or a retry without PQ. TLS 1.3 binds the negotiation into the transcript. The app must not add a weaker retry path. | AND-verification for v3 receipts (PQC-AC-07); no classical retry path (PQC-AC-12) |
| T-PQ4 | Implementation flaws | Timing leaks of the kind reported in several Kyber implementations in 2024 (KyberSlash), non-constant-time big-integer code (C3's signer), weak randomness | Vetted libraries only (OpenSSL ≥ 3.5, AWS-LC or BoringSSL via pyca, Node built-ins); no in-house lattice code; known-answer tests (PQC-AC-08) |
| T-PQ5 | Classical break of a young PQ scheme | ML-DSA is newer than Ed25519 | Hybrid AND-composition: forgery needs both broken |
| T-PQ6 | Key compromise | Server-side signing keys | KMS or HSM custody where available; ledgered, operator-approved rotation (PQC-AC-13) |
| T-PQ7 | Misleading claims | UI copy or code claiming PQ protection that does not exist (C10, C11) | Claims tests (PQC-AC-04, PQC-AC-05) |

## 4. Standards baseline, as of 2026-12-22

| Standard | Status | Relevance here | Source |
| --- | --- | --- | --- |
| FIPS 203 ML-KEM, FIPS 204 ML-DSA, FIPS 205 SLH-DSA | Final, 2024-08-13 | ML-DSA-65 for receipt co-signatures; ML-KEM through the platform's TLS | Primary |
| FIPS 206 FN-DSA (Falcon) | Draft, not final | Not used | Secondary, confirm |
| HQC (expected FIPS 207) | Selected 2025-03-11; draft planned; final expected 2027 | Not used | Primary (NIST news) |
| SP 800-227, *Recommendations for KEMs* | Final, 2025-09-18 | Only if the app ever wraps keys asymmetrically (section 5.5) | Primary |
| NIST IR 8547, *Transition to PQC Standards* | Final 2026-10-27. Quantum-vulnerable public-key algorithms deprecated after 2030, disallowed after 2035. Reportedly no longer keyed to size, so Ed25519 and P-256 are included. Hybrids are addressed in §3.2.1 and §4.1.2. | Sets the migration dates in section 9 | Secondary, confirm in the PDF |
| CNSA 2.0 (national security systems only) | Browsers, servers and cloud: support and prefer by 2025, exclusive by 2033. Software and firmware signing: exclusive by 2030 (LMS/XMSS). Suite: ML-KEM-1024, ML-DSA-87, AES-256, SHA-384/512. | Not binding here (not an NSS); informs parameter choice | Secondary, confirm in the NSA FAQ |
| RFC 9881 | ML-DSA in X.509, October 2025 | Signer certificates, if ever issued | Primary |
| RFC 9964 | ML-DSA for JOSE and COSE, May 2026 | The option if receipts ever adopt a JWS or COSE envelope | Primary (datatracker) |
| draft-ietf-tls-ecdhe-mlkem | `X25519MLKEM768` (0x11EC), `SecP256r1MLKEM768`, `SecP384r1MLKEM1024`. Datatracker reports publication as RFC 10024. | Provided by the platform | Secondary, confirm the RFC number |
| draft-ietf-lamps-pq-composite-sigs | Approved by the IESG 2026-04-22; datatracker reports RFC 10073 | Alternative to the parallel envelope (section 5.2) | Secondary, confirm the RFC number |
| FIPS 140-3 | FIPS 140-2 certificates moved to the CMVP Historical list on 2026-09-21 | Cite FIPS 140-3 for any validated module | Primary (CMVP) |

## 5. Architecture

### 5.1 Crypto-agility: one algorithm registry

- Add a single data-only module, `lib/osiris/crypto-algorithms.ts` (Proposed), with no I/O. It maps each algorithm id to:
  family, security category, public-key bytes, signature bytes, status (`allowed`, `legacy-accepted`, `forbidden`) and
  validity dates.
- Generalise the existing seam, the injected `verifyEd25519Signature` callbacks (`evidence-receipt.ts:525`,
  `capsule.ts:310`), to `verifySignature({ alg, publicKey, message, signature })`. An unknown or forbidden `alg` yields
  `SIGNATURE_INVALID`, so the check fails closed.
- Size budgets: a receipt must accept signatures up to 4,627 B (ML-DSA-87) and public keys up to 2,592 B. SLH-DSA
  signatures (up to 49,856 B) are accepted only if the registry enables them.

### 5.2 Hybrid signature envelope: `osiris.evidence-receipt.v3` (Proposed)

- **Signatures.** `signatures: [{ alg: "Ed25519", key_id, sig }, { alg: "ML-DSA-65", key_id, sig }]`, all over the same
  message. Each algorithm has its own key pair. `key_id` is the SHA-256 of the key's SPKI DER.
- **Message.** `M = UTF-8("osiris.evidence-receipt.v3") ‖ 0x00 ‖ JCS(preimage)`, where the preimage is the one defined in
  `docs/evidence-receipt-spec.md`. FIPS 204 allows an ML-DSA context string, but not every runtime exposes it, so domain
  separation lives in the message prefix and the context string stays empty.
- **AND rule.** A v3 receipt is `SIGNATURE_VALID` only if every listed signature verifies **and** the set includes one
  allowed classical and one allowed PQ algorithm. A v3 receipt with the ML-DSA entry removed is `SIGNATURE_INVALID`. It is
  never downgraded to an Ed25519-only result.
- **Legacy.** v2 receipts signed with Ed25519 alone stay checkable. They are reported with a `CLASSICAL_ONLY` note and are
  never shown as post-quantum.
- **Trusted signer registry.** One signer identity lists both of its keys, each with `notBefore` and `notAfter`.
- **Why parallel signatures rather than composite keys now.**
  - Composite ML-DSA (RFC 10073, confirm) binds both algorithms into one key and one signature, with its own encoding.
  - The parallel envelope reuses the receipts' existing JCS pattern and Python parity, and can move to composite later.
  - Record this decision in an architecture decision record (ADR) before Phase 1.

### 5.3 Where keys live

- Private keys never reach the browser. This is existing threat T4: browser capsules are `UNSIGNED`.
- Signing runs in the worker or CLI, or in a server-side signer.
- The browser may check signatures with public keys. Do not assume browser WebCrypto offers ML-DSA. Either check on the
  server and show the verdict labelled as the server's, or use a library with published known-answer conformance and an
  independent audit, recorded with its version and hash in the inventory.

### 5.4 Transport

- No application-level key encapsulation is needed for transport. The Vercel edge provides hybrid key exchange, and
  Node's OpenSSL 3.5 provides it for outbound calls.
- Policy: never configure TLS groups that exclude `X25519MLKEM768`, and never retry a failed handshake without PQ
  (PQC-AC-12).

### 5.5 Data at rest

The vault keeps AES-256-GCM: a random 96-bit IV per encryption (Code: `vault-crypto.ts:28`) and re-encryption on key
rotation.

If a data key ever has to be sent to another party, wrap it per SP 800-227 with ML-KEM-768, or with X25519 + ML-KEM-768,
followed by HKDF-SHA256 and AES-256-GCM. Nothing needs this today.

### 5.6 Runtime support matrix

| Runtime | PQ TLS as client | ML-KEM API | ML-DSA API | Basis |
| --- | --- | --- | --- | --- |
| Node 22.24.0 (bundles OpenSSL 3.5.10) | Yes, by default | No (`generateKeyPairSync('ml-kem-768')` → `ERR_INVALID_ARG_VALUE`; no `crypto.encapsulate`) | No (`'ml-dsa-65'` → `ERR_INVALID_ARG_VALUE`) | Measured |
| Node ≥ 24.7 | Yes | Yes (`crypto.encapsulate` / `decapsulate`) | Yes (confirm whether 24.6 or 24.7) | Secondary, confirm |
| OpenSSL 3.5.5 CLI | Yes; default group `X25519MLKEM768` | Yes | Yes; SLH-DSA too | Measured |
| Python 3.14.4 + cryptography 46.0.5 | n/a | No | No | Measured |
| pyca/cryptography ≥ 49.0.0 on OpenSSL ≥ 3.5 | n/a | Yes | Yes, including X.509 | Primary (changelog) |
| Vercel edge | Yes, default since 2025-11-07 | n/a | n/a | Primary |
| Supabase project APIs | Yes | n/a | n/a | Primary |

The deployed Node version comes from the Vercel project settings. The repo declares no `engines.node`, `.nvmrc` or
`vercel.json` runtime, so the matrix above cannot be tied to production until it is pinned (PQC-AC-16).

### 5.7 Measured sizes (OpenSSL 3.5.5, throwaway keys, 2026-12-22)

| Algorithm | Public key, SPKI DER (Measured) | Raw public key (FIPS) | Signature or ciphertext (Measured) |
| --- | --- | --- | --- |
| Ed25519 | 44 B | 32 B | sig 64 B |
| ML-DSA-44 | 1,334 B | 1,312 B | sig 2,420 B |
| ML-DSA-65 | 1,974 B | 1,952 B | sig 3,309 B |
| ML-DSA-87 | 2,614 B | 2,592 B | sig 4,627 B |
| SLH-DSA-SHA2-128s / 128f | 50 B | 32 B | sig 7,856 / 17,088 B |
| SLH-DSA-SHA2-256s / 256f | 82 B | 64 B | sig 29,792 / 49,856 B |
| ML-KEM-512 | 822 B | 800 B | ct 768 B, shared secret 32 B |
| ML-KEM-768 | 1,206 B | 1,184 B | ct 1,088 B, shared secret 32 B |
| ML-KEM-1024 | 1,590 B | 1,568 B | ct 1,568 B, shared secret 32 B |

A TLS 1.3 handshake over loopback with OpenSSL's default groups negotiated `X25519MLKEM768`. The ClientHello was 1,517 B
(0x05ed) and the ServerHello 1,216 B (0x04c0), so the ClientHello no longer fits one typical packet.

## 6. AI integration boundaries

**Allowed.** Models propose:

- draft inventory classifications from the deterministic scanner's hits (PQC-AC-03); the scanner stays the source of
  truth;
- explain algorithms, standards and migration options, with citations;
- draft code changes as governed patches that the existing tests and review gate.

**Forbidden:**

- generating, reading or handling private keys;
- choosing algorithms or parameters at run time;
- deciding when to rotate keys or when to fall back;
- marking anything verified;
- treating "AI anomaly detection" as a control for harvest-now-decrypt-later;
- tuning standardised parameter sets by reinforcement learning or any other optimisation; FIPS 203, 204 and 205 fix them.

**Deterministic replacements:**

| Pasted AI feature | Replacement |
| --- | --- |
| "Autonomous key rotation" | A fixed schedule (proposed: 12 months for signing keys) plus compromise-triggered rotation. Code executes it with operator approval and logs it to the append-only ledger. |
| "AI inventory scanning" | Scanner script plus PQC-AC-03 |
| "Optimization engine" | Choose among ML-DSA-44/65/87 and ML-KEM-512/768/1024 by security category, and record the choice in the registry |

## 7. Acceptance criteria

| ID | Requirement | Check that fails by itself |
| --- | --- | --- |
| PQC-AC-01 | The production hostname negotiates `X25519MLKEM768` | Operator-run, because it needs the network: `openssl s_client -connect <host>:443 -tls1_3 -groups X25519MLKEM768 </dev/null` must print `Negotiated TLS1.3 group: X25519MLKEM768` (OpenSSL ≥ 3.5) |
| PQC-AC-02 | Outbound TLS from the deployed runtime offers hybrid by default | `scripts/pqc-tls-loopback-probe.mjs` (Proposed) reproduces section 1 item 1. A hybrid-only loopback server must accept the default client and refuse an X25519-only one. CI runs it on the pinned Node version. A missing OpenSSL 3.5 fails the job instead of skipping it. |
| PQC-AC-03 | Every cryptographic primitive in the repo is inventoried | `tests/pqc-inventory.test.mjs` (Proposed) scans for `createHmac`, `createCipheriv`, `createSign`, `crypto.sign`, `subtle.`, `Ed25519`, `ECDSA`, `RSA`, `ML-DSA`, `ML-KEM` and `Math.random` in security modules. It fails on any hit not listed in `docs/specs/pqc-inventory.json` (file, primitive, classification). |
| PQC-AC-04 | No toy cryptography is importable from app code | A test fails if anything under `app/`, `components/` or `lib/` (outside the module itself) imports `lib/11dcrsm/kyber-security.ts` or `lib/quantum-jwt-cache.ts`, or if `lib/dna-lang/index.ts` re-exports them. Remove the files, or rename them to `*-simulation` with no `encrypt*` or `*Token` exports. |
| PQC-AC-05 | No unsupported PQ claims in UI copy | A test fails if UI copy says "post-quantum", "quantum-safe", "Kyber" or "Dilithium" without a matching implemented control in the inventory. `app/sovereign-stack/page.tsx` shows ML-DSA as planned. |
| PQC-AC-06 | The registry fails closed | Unit tests: unknown `alg` gives `SIGNATURE_INVALID`; forbidden `alg` gives `SIGNATURE_INVALID`; legacy-accepted `alg` adds the `CLASSICAL_ONLY` note |
| PQC-AC-07 | The hybrid AND rule holds | Tests: Ed25519 and ML-DSA-65 both valid gives `SIGNATURE_VALID`; either missing or invalid gives `SIGNATURE_INVALID`; stripping the ML-DSA entry gives `SIGNATURE_INVALID`; a v2 receipt with Ed25519 only is valid with `CLASSICAL_ONLY` |
| PQC-AC-08 | TypeScript and Python checks agree, and match official vectors | The ML-DSA-65 signature-verification vectors from NIST ACVP pass in both. Shared golden vectors produce byte-identical `M` in TypeScript and Python, like the existing JCS vectors. |
| PQC-AC-09 | Size budget | A receipt carrying ML-DSA-87 signatures and keys serialises to under 16 KiB. The schema allows a 4,627 B signature (6,172 base64 characters). The UI renders it without truncation. |
| PQC-AC-10 | No private keys in client bundles | A scan of `.next/static` finds no `PRIVATE KEY` PEM headers and no ML-DSA or Ed25519 private-key DER prefixes |
| PQC-AC-11 | The signer refuses to sign classical-only | Once v3 ships, the signer exits non-zero at start-up if its runtime lacks ML-DSA (Node < 24.7, pyca < 49 or OpenSSL < 3.5). It never signs Ed25519-only v3 receipts. |
| PQC-AC-12 | No downgrade path | A test fails on server code that sets TLS `groups` or `ecdhCurve` excluding `X25519MLKEM768`, or that retries a failed request with PQ disabled |
| PQC-AC-13 | Rotation is ledgered and approved | Rotation writes a ledger entry and needs the operator's approval token. A receipt signed by a retired key still checks if its timestamp falls inside that key's validity window. |
| PQC-AC-14 | The AI boundary is enforced by absence | A test lists the Copilot tool registry (`app/api/osiris/copilot/route.ts`) and fails if any tool can read key material, change the algorithm registry or rotate keys |
| PQC-AC-15 | Randomness | A test fails on `Math.random` in `lib/osiris/**` and in any file the inventory classifies as security |
| PQC-AC-16 | The runtime is pinned | `package.json` declares `engines.node`, a test checks it against the support matrix, and the Vercel project uses the same major |
| PQC-AC-17 | No hand-rolled signing | Once Phase 1 lands, `worker/osiris_capsule_handler.py` signs through pyca/cryptography, not `ed25519_sign_raw`. A test checks that the pure-Python path is used only to verify, or is removed. |

## 8. Corrections to the pasted specification

| # | Pasted claim (verbatim) | Correction | Evidence |
| --- | --- | --- | --- |
| 1 | "via OpenSSL 3.0 providers or OQS-Lib" | OpenSSL ≥ 3.5 ships ML-KEM, ML-DSA and SLH-DSA natively. oqs-provider serves older OpenSSL or experimental algorithms. | Measured: OpenSSL 3.5.5 lists all three |
| 2 | "HSMs… offloading lattice-based arithmetic (… NTT acceleration) to prevent CPU bottlenecks" | ML-KEM and ML-DSA are fast in software. The reason to choose an HSM or KMS is key custody and a FIPS 140-3 validation, not throughput. This app signs one receipt per run. | — |
| 3 | "combine an X25519 (classical) key with a Kyber/ML-KEM-768 (quantum) key using a combiner function (e.g., HKDF)" | In TLS 1.3 this is the standardised group `X25519MLKEM768` (0x11EC). The two shared secrets are concatenated and fed to the TLS key schedule. The platform provides it; the app does not build it. Round-3 Kyber and FIPS 203 ML-KEM do not interoperate, so say ML-KEM. | Primary: Vercel, Supabase; IETF draft |
| 4 | "The AI must flag anomalous data egress patterns" (SNDL detection) | Harvest-now-decrypt-later is passive interception by a third party. It leaves no trace on our systems. The only control is PQ key exchange at the time of capture. | — |
| 5 | "AI-governed key management system that predicts the optimal rotation frequency" | Rotation is policy: a fixed schedule plus compromise-triggered rotation, operator-approved and ledgered. A model may propose. | Workspace invariant |
| 6 | "reinforcement learning to optimize the large parameter sets… Dilithium public keys are ~2.5 KB compared to RSA's 512 bytes" | FIPS 204 fixes the parameter sets; changing them voids the security analysis and breaks interoperability. The ML-DSA-65 public key is 1,952 B (ML-DSA-87: 2,592 B). An RSA-3072 modulus is 384 B; 512 B is RSA-4096. | Measured sizes |
| 7 | "ML-KEM-768 must achieve <10% latency overhead compared to classical RSA-3072 in standard TLS handshakes" | TLS 1.3 has no RSA key transport; the baseline is X25519. The cost is bytes (+1,184 B in the client share, +1,088 B in the server share), not computation. A local ClientHello measured 1,517 B. | Measured handshake |
| 8 | "handle PQC signature payloads (up to 30KB) without fragmentation" | SLH-DSA-SHA2-256f signatures are 49,856 B. TLS records cap at 16 KiB, so large messages always fragment. The real risk is middleboxes that mishandle a ClientHello larger than one packet. | Measured sizes |
| 9 | "pass a Power Analysis (DPA/SPA) audit" | That applies to devices and HSMs. Cloud software needs vetted constant-time libraries and timing review; the KyberSlash timing bugs are the cautionary case. | — |
| 10 | "fall back to classical FIPS-140-2 validated modules if the PQC handshake fails" | FIPS 140-2 certificates moved to the Historical list on 2026-09-21, so cite FIPS 140-3. Failure-triggered fallback is a downgrade attack. TLS negotiation already picks X25519 for clients without PQ. | Primary: CMVP |
| 11 | "100% of internal X.509 certificates must support PQC OIDs for dual-signature authentication" | This app runs no internal PKI, and public CAs do not issue PQ certificates yet. ML-DSA in X.509 is RFC 9881; composite is RFC 10073 (confirm). The signatures to migrate here are on receipts and capsules. | Primary: RFC 9881 |
| 12 | "Automate the identification of all quantum-vulnerable assets using AI scanning tools" | The inventory comes from a deterministic scanner and a test (PQC-AC-03). AI may draft classifications. | Workspace invariant |
| 13 | "Decommission classical-only cryptographic suites once hardware acceleration… is fully stabilized" | Policy dates drive this, not hardware: NIST IR 8547 deprecates after 2030 and disallows after 2035. | Secondary, confirm |
| 14 | "even if a PQC algorithm is found to have a classical vulnerability… the classical RSA/ECC layer still provides protection" | True for KEMs. For signatures it holds only if the verifier requires **both** signatures (AND). Accepting either one (OR) is only as strong as the weaker scheme. | Section 5.2 |

## 9. Phased plan

| Phase | Window | Contents |
| --- | --- | --- |
| 0 | Now to Q1 2027 | Remove or quarantine C10; fix the C11 copy; inventory scanner and test; PQC-AC-01 by the operator; pin the Node major; write the ADR for the envelope. ACs 01, 03, 04, 05, 15, 16. |
| 1 | 2027 | Registry; v3 receipts with the hybrid envelope; checkers in TypeScript (Node ≥ 24.7) and Python (pyca ≥ 49); signer moved off the hand-rolled code; known-answer vectors. ACs 06 to 11 and 17. |
| 2 | 2027 to 2028 | Hybrid capsules and dual-substrate signatures; ledgered rotation. ACs 12 to 14. |
| 3 | By 2030, then by 2035 | By 2030: new evidence is hybrid-only, and Ed25519-only receipts are accepted as legacy with `CLASSICAL_ONLY`. By 2035: Ed25519-only is no longer accepted for new evidence. Reassess composite signatures and PQ certificates as CAs adopt them. |

## 10. Open items to confirm

- The RFC numbers 10024 (hybrid TLS) and 10073 (composite ML-DSA), at rfc-editor.org.
- NIST IR 8547's final wording, especially the hybrid sections (§3.2.1, §4.1.2).
- Which Node version added ML-DSA to `node:crypto` (24.6 or 24.7).
- The JWT signing algorithm of this Supabase project (dashboard; not in the repo).
- The production hostname's negotiated group (PQC-AC-01; needs an operator-run network probe).
- Any receipt signer outside this repo, such as osiris-cli.

## Sources

- FIPS 203, 204, 205: <https://csrc.nist.gov/pubs/fips/203/final>, <https://csrc.nist.gov/pubs/fips/204/final>,
  <https://csrc.nist.gov/pubs/fips/205/final>
- Vercel, post-quantum TLS: <https://vercel.com/blog/vercels-response-to-the-nsa-guidance-on-post-quantum-cryptography>,
  <https://vercel.com/docs/cdn-security/encryption>, <https://vercel.com/changelog/post-quantum-crypto>
- Supabase: <https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project>
- RFC 9881: <https://www.rfc-editor.org/info/rfc9881>
- RFC 9964: <https://datatracker.ietf.org/doc/rfc9964/history/>
- Hybrid TLS draft: <https://datatracker.ietf.org/doc/draft-ietf-tls-ecdhe-mlkem/>
- Composite ML-DSA: <https://datatracker.ietf.org/doc/draft-ietf-lamps-pq-composite-sigs/>
- SP 800-227: <https://csrc.nist.gov/pubs/sp/800/227/final>
- FIPS 206 status: <https://csrc.nist.gov/Presentations/2025/fips-206-fn-dsa-(falcon)>
- HQC selection: <https://www.nist.gov/news-events/news/2025/03/nist-selects-hqc-fifth-algorithm-post-quantum-encryption>
- NIST IR 8547, secondary reports: <https://labs.cloudsecurityalliance.org/research/csa-research-note-nist-ir8547-pqc-transition-20261030-csa-st/>,
  <https://www.helpnetsecurity.com/2026/10/28/nist-post-quantum-cryptography-migration-roadmap/>; primary to check:
  <https://csrc.nist.gov/pubs/ir/8547>
- CMVP (FIPS 140-2 Historical list): <https://csrc.nist.gov/projects/cryptographic-module-validation-program>
- pyca/cryptography changelog: <https://cryptography.io/en/latest/changelog/>; background:
  <https://blog.trailofbits.com/2026/06/30/shipping-post-quantum-cryptography-to-python/>
- Node.js 24.7 Web Crypto docs: <https://r2.nodejs.org/docs/v24.7.0/api/webcrypto.json>
- CNSA 2.0 timeline (secondary): <https://www.encryptionconsulting.com/education-center/what-is-cnsa-2-0/>
