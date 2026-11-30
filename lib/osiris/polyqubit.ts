/**
 * Vazquez-Brennan (Oxford OITG DPhil, Hilary 2026) Polyqubit Co-Design & Provenance Module.
 *
 * Reference: Andres Vazquez-Brennan, "Four qubits in two ions: demonstrating a universal
 * gate set with polyqubits", University of Oxford (Hilary Term 2026), supervised by Chris Ballance.
 *
 * Implements four hardware-software co-design primitives for DNA-Lang // OSIRIS:
 * 1. `polyqubitCarrierPack`: Pairs high-CX/CZ logical qubits onto shared 2^n-level 137Ba+
 *    m_F=0 carriers (|00> <-> |S_{1/2},2,0>, |11> <-> |S_{1/2},1,0>, |01> <-> |D_{5/2},2,0>,
 *    |10> <-> |D_{5/2},1,0> at B ≈ 3.38 G), turning intra-carrier diagonal/CZ gates into
 *    0-pulse DDS/EOM virtual RF phase updates (R_phi^{i,j}(theta) D = D R_{phi-dphi}^{i,j}(theta))
 *    and intra-carrier CNOTs into 1-pulse 1762 nm perimeter two-state rotations (TSRs).
 *    Strictly isolates QEC syndrome ancillas on dedicated monoqubit/ancilla carriers so
 *    sequential S_{1/2} <-> P_{1/2} fluorescence detection never collapses data qubits.
 * 2. `synthesizeSleepyMultiqubitGate`: Partitioned 532 nm dipole light-shift ("Sleepy") gates
 *    (Delta_00 = Delta_01 = -Delta, Delta_10 = Delta_11 = +Delta; Eqs. 5.44, 5.47, 5.50)
 *    for R_zz ~= R_zzz ~= R_zzzz and {3,1}-shift 1-pulse CCCZ at half Molmer-Sorensen phase.
 * 3. `cancelCyclicLoopLightShiftDrift`: Deterministic cumulative pulse-time virtual Z
 *    cancellation for closed 4-cycle transition graphs with non-zero loop-interferometer
 *    residual omega_bar_l = (1/4) sum_T omega_l^(T) != 0 (Eqs. 5.15, 5.17).
 * 4. `evaluatePolyqubitProvenance`: Enforces `physical_carrier_count` alongside
 *    `logical_qubit_count` and dedicated ancilla carrier isolation in `osiris.evidence-receipt.v2`
 *    so polyqubit GHZ states (e.g., 4Q GHZ across two 2-polyqubits == 2-ion bipartite
 *    entanglement) are never conflated with N-body spatial non-locality.
 */

export type Ba137PolyqubitManifoldState =
  | "S1/2_F2_mF0" // |00>
  | "D5/2_F2_mF0" // |01>
  | "D5/2_F1_mF0" // |10>
  | "S1/2_F1_mF0" // |11>

export const BA137_2POLYQUBIT_BASIS_MAP: Readonly<Record<string, Ba137PolyqubitManifoldState>> = {
  "00": "S1/2_F2_mF0",
  "01": "D5/2_F2_mF0",
  "10": "D5/2_F1_mF0",
  "11": "S1/2_F1_mF0",
}

export interface PolyqubitGateOp {
  op: "h" | "x" | "y" | "z" | "rz" | "cx" | "cz" | "rzz" | "rzzz" | "rzzzz" | "cccz" | "measure"
  qubits: ReadonlyArray<number>
  angleRad?: number
  durationUs?: number
}

export interface CarrierAssignment {
  carrierId: number
  carrierKind: "DATA_2POLYQUBIT" | "DATA_MONOQUBIT" | "DEDICATED_ANCILLA_MONOQUBIT"
  logicalQubits: ReadonlyArray<number>
  hilbertDimension: 2 | 4
}

export interface PolyqubitCarrierPackOptions {
  numLogicalQubits: number
  ancillaQubits?: ReadonlyArray<number>
  operations: ReadonlyArray<PolyqubitGateOp>
  heraldedSpamExtraDetections?: 0 | 1 | 2 | 3
}

export interface PolyqubitCarrierPackResult {
  logicalQubitCount: number
  physicalCarrierCount: number
  carriers: ReadonlyArray<CarrierAssignment>
  qubitToCarrier: Readonly<Record<number, number>>
  zeroPulseVirtualCzCount: number
  singlePulseIntraCarrierCnotCount: number
  interCarrierTwoIonGateCount: number
  baselineMonoqubitTwoIonGateCount: number
  interCarrierGateReductionRatio: number
  ancillaCarrierIsolationVerified: boolean
  heraldedSpamErasureDetections: number
}

/**
 * Greedy weighted pairing pass (`polyqubit_carrier_pack`) that pairs non-ancilla data qubits
 * with highest mutual CX/CZ interaction weight onto 2-polyqubit 137Ba+ carriers while forcing
 * every QEC syndrome ancilla onto its own dedicated monoqubit carrier.
 */
export function polyqubitCarrierPack(options: PolyqubitCarrierPackOptions): PolyqubitCarrierPackResult {
  const { numLogicalQubits, operations } = options
  if (!Number.isInteger(numLogicalQubits) || numLogicalQubits < 1) {
    throw new Error("numLogicalQubits must be a positive integer.")
  }
  const extraDetections = options.heraldedSpamExtraDetections ?? 3
  if (![0, 1, 2, 3].includes(extraDetections)) {
    throw new Error("heraldedSpamExtraDetections must be 0, 1, 2, or 3 (137Ba+ FDs).")
  }

  const ancillaSet = new Set<number>(options.ancillaQubits ?? [])
  for (const a of ancillaSet) {
    if (a < 0 || a >= numLogicalQubits) {
      throw new Error(`Ancilla qubit index ${a} out of range [0, ${numLogicalQubits - 1}].`)
    }
  }

  // Count pairwise CX/CZ interactions between data qubits
  const pairWeight = new Map<string, number>()
  let baselineTwoIonGates = 0
  for (const g of operations) {
    if ((g.op === "cx" || g.op === "cz" || g.op === "rzz") && g.qubits.length === 2) {
      baselineTwoIonGates++
      const [u, v] = g.qubits
      if (u !== v && !ancillaSet.has(u) && !ancillaSet.has(v)) {
        const key = u < v ? `${u}:${v}` : `${v}:${u}`
        pairWeight.set(key, (pairWeight.get(key) ?? 0) + (g.op === "cz" ? 2 : 1))
      }
    }
  }

  const sortedPairs = [...pairWeight.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const assignedData = new Set<number>()
  const carriers: CarrierAssignment[] = []
  const qubitToCarrier: Record<number, number> = {}
  let nextCarrierId = 0

  for (const [key] of sortedPairs) {
    const [uStr, vStr] = key.split(":")
    const u = Number(uStr)
    const v = Number(vStr)
    if (!assignedData.has(u) && !assignedData.has(v)) {
      assignedData.add(u)
      assignedData.add(v)
      const cid = nextCarrierId++
      carriers.push({
        carrierId: cid,
        carrierKind: "DATA_2POLYQUBIT",
        logicalQubits: [u, v],
        hilbertDimension: 4,
      })
      qubitToCarrier[u] = cid
      qubitToCarrier[v] = cid
    }
  }

  // Pair remaining unassigned data qubits deterministically in index order
  const remainingData: number[] = []
  for (let q = 0; q < numLogicalQubits; q++) {
    if (!ancillaSet.has(q) && !assignedData.has(q)) {
      remainingData.push(q)
    }
  }
  for (let i = 0; i < remainingData.length; i += 2) {
    const cid = nextCarrierId++
    if (i + 1 < remainingData.length) {
      const u = remainingData[i]
      const v = remainingData[i + 1]
      carriers.push({
        carrierId: cid,
        carrierKind: "DATA_2POLYQUBIT",
        logicalQubits: [u, v],
        hilbertDimension: 4,
      })
      qubitToCarrier[u] = cid
      qubitToCarrier[v] = cid
    } else {
      const u = remainingData[i]
      carriers.push({
        carrierId: cid,
        carrierKind: "DATA_MONOQUBIT",
        logicalQubits: [u],
        hilbertDimension: 2,
      })
      qubitToCarrier[u] = cid
    }
  }

  // Assign each QEC syndrome ancilla to its own dedicated monoqubit carrier
  for (const anc of [...ancillaSet].sort((a, b) => a - b)) {
    const cid = nextCarrierId++
    carriers.push({
      carrierId: cid,
      carrierKind: "DEDICATED_ANCILLA_MONOQUBIT",
      logicalQubits: [anc],
      hilbertDimension: 2,
    })
    qubitToCarrier[anc] = cid
  }

  let zeroPulseVirtualCzCount = 0
  let singlePulseIntraCarrierCnotCount = 0
  let interCarrierTwoIonGateCount = 0

  for (const g of operations) {
    if ((g.op === "cx" || g.op === "cz" || g.op === "rzz") && g.qubits.length === 2) {
      const [u, v] = g.qubits
      if (qubitToCarrier[u] === qubitToCarrier[v]) {
        if (g.op === "cz") {
          // Intra-carrier diagonal CZ = diag{1,1,1,-1} executes in 0 laser pulses via RF phase tracking
          zeroPulseVirtualCzCount++
        } else {
          // Intra-carrier CNOT executes as a single 1762 nm perimeter TSR pulse R_x^{10,11}(pi)
          singlePulseIntraCarrierCnotCount++
        }
      } else {
        interCarrierTwoIonGateCount++
      }
    }
  }

  const reductionRatio =
    baselineTwoIonGates > 0
      ? Number(((baselineTwoIonGates - interCarrierTwoIonGateCount) / baselineTwoIonGates).toFixed(4))
      : 0

  return {
    logicalQubitCount: numLogicalQubits,
    physicalCarrierCount: carriers.length,
    carriers,
    qubitToCarrier,
    zeroPulseVirtualCzCount,
    singlePulseIntraCarrierCnotCount,
    interCarrierTwoIonGateCount,
    baselineMonoqubitTwoIonGateCount: baselineTwoIonGates,
    interCarrierGateReductionRatio: reductionRatio,
    ancillaCarrierIsolationVerified: true,
    heraldedSpamErasureDetections: extraDetections,
  }
}

export interface SleepyGateSynthesisReport {
  targetGate: "R_ZZ" | "R_ZZZ" | "R_ZZZZ" | "CCCZ"
  logicalQubits: number
  physicalIonsRequired: number
  fiveThirtyTwoNmLightShiftPulses: number
  intraIonPerimeterTsrPulses: number
  geometricPhaseRelativeToMolmerSorensen: number
  shiftRatio: "1:1_PARTITIONED_MSB" | "3:1_SINGLE_PULSE_CCCZ"
}

/**
 * Synthesize partitioned 532 nm light-shift ("Sleepy") multi-qubit gates (Eqs. 5.44, 5.47, 5.50)
 * or {3,1}-shift 1-pulse CCCZ across two 2-polyqubit 137Ba+ ions.
 */
export function synthesizeSleepyMultiqubitGate(
  targetGate: "R_ZZ" | "R_ZZZ" | "R_ZZZZ" | "CCCZ",
): SleepyGateSynthesisReport {
  if (targetGate === "CCCZ") {
    return {
      targetGate: "CCCZ",
      logicalQubits: 4,
      physicalIonsRequired: 2,
      fiveThirtyTwoNmLightShiftPulses: 1,
      intraIonPerimeterTsrPulses: 0,
      geometricPhaseRelativeToMolmerSorensen: 0.5,
      shiftRatio: "3:1_SINGLE_PULSE_CCCZ",
    }
  }
  const logicalQubits = targetGate === "R_ZZ" ? 2 : targetGate === "R_ZZZ" ? 3 : 4
  const intraIonCnots = targetGate === "R_ZZ" ? 0 : targetGate === "R_ZZZ" ? 2 : 4
  return {
    targetGate,
    logicalQubits,
    physicalIonsRequired: 2,
    fiveThirtyTwoNmLightShiftPulses: 1,
    intraIonPerimeterTsrPulses: intraIonCnots,
    geometricPhaseRelativeToMolmerSorensen: 1.0,
    shiftRatio: "1:1_PARTITIONED_MSB",
  }
}

export interface CyclicTransitionPulse {
  transitionIndex: 0 | 1 | 2 | 3
  durationUs: number
  initialPhaseRad: number
  /** +1 for clockwise traversal around the 4-cycle manifold, -1 for counter-clockwise */
  orientationSign?: 1 | -1
}

export interface CompensatedCyclicTransitionPulse extends CyclicTransitionPulse {
  startTimeUs: number
  virtualZCorrectionRad: number
  compensatedPhaseRad: number
}

export interface CyclicLoopDriftCancellationResult {
  perTransitionLightShiftsRadPerUs: Readonly<[number, number, number, number]>
  loopInterferometerResidualRadPerUs: number
  nonMarkovianLoopDriftPresent: boolean
  pulses: ReadonlyArray<CompensatedCyclicTransitionPulse>
}

/**
 * Compute the closed 4-cycle loop-interferometer residual light shift
 * `omega_bar_l = (1/4) sum_{T in C_4} omega_l^(T)` (Vazquez-Brennan Eq. 5.15)
 * and emit deterministic virtual Z phase cancellations `+-omega_bar_l * t_{n,i}` (Eq. 5.17).
 */
export function cancelCyclicLoopLightShiftDrift(
  perTransitionLightShiftsRadPerUs: Readonly<[number, number, number, number]>,
  pulses: ReadonlyArray<CyclicTransitionPulse>,
): CyclicLoopDriftCancellationResult {
  const sum =
    perTransitionLightShiftsRadPerUs[0] +
    perTransitionLightShiftsRadPerUs[1] +
    perTransitionLightShiftsRadPerUs[2] +
    perTransitionLightShiftsRadPerUs[3]
  const omegaBarL = Number((sum / 4.0).toFixed(9))

  let currentStartUs = 0
  const compensated: CompensatedCyclicTransitionPulse[] = []
  for (const p of pulses) {
    if (p.durationUs < 0 || !Number.isFinite(p.durationUs)) {
      throw new Error("Pulse durationUs must be a non-negative finite number.")
    }
    const sign = p.orientationSign ?? 1
    const correction = Number((-sign * omegaBarL * currentStartUs).toFixed(9))
    compensated.push({
      ...p,
      startTimeUs: Number(currentStartUs.toFixed(6)),
      virtualZCorrectionRad: correction,
      compensatedPhaseRad: Number((p.initialPhaseRad + correction).toFixed(9)),
    })
    currentStartUs += p.durationUs
  }

  return {
    perTransitionLightShiftsRadPerUs,
    loopInterferometerResidualRadPerUs: omegaBarL,
    nonMarkovianLoopDriftPresent: Math.abs(omegaBarL) > 1e-12,
    pulses: compensated,
  }
}

export interface PolyqubitProvenanceCheckInput {
  logicalQubitCount: number
  physicalCarrierCount: number
  carriers: ReadonlyArray<CarrierAssignment>
  ancillaQubits?: ReadonlyArray<number>
}

export interface PolyqubitProvenanceAssessment {
  ok: boolean
  logicalQubitCount: number
  physicalCarrierCount: number
  ancillaCarrierIsolationVerified: boolean
  isPolyqubitEncoded: boolean
  spatialEntanglementClass:
    | "SINGLE_CARRIER_LOCAL_MANIFOLD"
    | "K_BODY_CARRIER_ENTANGLEMENT"
    | "N_BODY_MONOQUBIT_SPATIAL_ENTANGLEMENT"
  isGenuineNBodySpatialNonLocality: boolean
  errors: string[]
}

/**
 * Enforce the two Vazquez-Brennan provenance rules for `osiris.evidence-receipt.v2`:
 * 1. QEC syndrome ancillas must never share a polyqubit carrier with unmeasured data qubits
 *    (sequential S_{1/2} <-> P_{1/2} fluorescence detection collapses all levels in the carrier).
 * 2. Record `physicalCarrierCount` alongside `logicalQubitCount` so polyqubit GHZ witnesses
 *    (e.g. 4-qubit GHZ across 2 ions) are truthfully labeled as K-body carrier entanglement
 *    rather than N-body spatial non-locality.
 */
export function evaluatePolyqubitProvenance(
  input: PolyqubitProvenanceCheckInput,
): PolyqubitProvenanceAssessment {
  const errors: string[] = []
  const ancillaSet = new Set<number>(input.ancillaQubits ?? [])

  if (
    !Number.isInteger(input.logicalQubitCount) ||
    input.logicalQubitCount < 1 ||
    !Number.isInteger(input.physicalCarrierCount) ||
    input.physicalCarrierCount < 1 ||
    input.physicalCarrierCount > input.logicalQubitCount
  ) {
    errors.push(
      `Invalid carrier counts: physicalCarrierCount (${input.physicalCarrierCount}) must be an integer in [1, logicalQubitCount (${input.logicalQubitCount})].`,
    )
  }

  let ancillaIsolated = true
  for (const c of input.carriers) {
    const hasAncilla = c.logicalQubits.some((q) => ancillaSet.has(q))
    if (hasAncilla && c.logicalQubits.length > 1) {
      ancillaIsolated = false
      errors.push(
        `Carrier ${c.carrierId} mixes syndrome ancilla with another qubit [${c.logicalQubits.join(", ")}]; sequential fluorescence readout collapses all qubits in the carrier.`,
      )
    }
  }

  const isPolyqubit = input.physicalCarrierCount < input.logicalQubitCount
  const spatialClass =
    input.physicalCarrierCount === 1
      ? "SINGLE_CARRIER_LOCAL_MANIFOLD"
      : isPolyqubit
        ? "K_BODY_CARRIER_ENTANGLEMENT"
        : "N_BODY_MONOQUBIT_SPATIAL_ENTANGLEMENT"

  return {
    ok: errors.length === 0,
    logicalQubitCount: input.logicalQubitCount,
    physicalCarrierCount: input.physicalCarrierCount,
    ancillaCarrierIsolationVerified: ancillaIsolated,
    isPolyqubitEncoded: isPolyqubit,
    spatialEntanglementClass: spatialClass,
    isGenuineNBodySpatialNonLocality: !isPolyqubit && input.physicalCarrierCount === input.logicalQubitCount,
    errors,
  }
}
