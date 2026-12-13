/**
 * Deterministic two-qubit gate accounting for the Decision Matrix.
 *
 * Heavy-hex routing is an ESTIMATE produced by a simple greedy rule, not by a vendor transpiler:
 *   1. Layout: logical qubit i is placed on the i-th qubit of a fixed snake path (row 0 left→right, the
 *      bridge at the end of row 0, row 1 right→left), so neighbouring logical indices start adjacent.
 *   2. Every multi-qubit gate is expanded into its two-qubit interactions (CCX → the six CNOT pairs of
 *      Nielsen & Chuang Fig. 4.9; SWAP → 3; RZZ → 2), in program order.
 *   3. For each interaction whose qubits are not adjacent, the first qubit is SWAPped one step along a
 *      shortest path (BFS, neighbours visited in ascending index order) until they are adjacent.
 * No look-ahead, no layout search, no gate commutation: real transpilers usually insert fewer SWAPs.
 *
 * Erasable TypeScript, relative `.ts` imports only, so `node --test` can load it.
 */
import type { CircuitOp } from "./circuit-ops.ts"

export interface CouplingMap {
  label: string
  numQubits: number
  edges: Array<[number, number]>
  adjacency: number[][]
  /** Physical qubits along which logical qubits 0,1,2,… are initially placed. */
  layoutPath: number[]
}

export function heavyHexPatch(rows = 3, cols = 9): CouplingMap {
  const edges: Array<[number, number]> = []
  const rowQ = (r: number, c: number) => r * cols + c
  for (let r = 0; r < rows; r++) for (let c = 0; c + 1 < cols; c++) edges.push([rowQ(r, c), rowQ(r, c + 1)])
  let next = rows * cols
  const bridgeAt = new Map<string, number>()
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c % 4 !== (r % 2 === 0 ? 0 : 2)) continue
      const b = next++
      bridgeAt.set(`${r}:${c}`, b)
      edges.push([rowQ(r, c), b], [b, rowQ(r + 1, c)])
    }
  }
  const numQubits = next
  const adjacency: number[][] = Array.from({ length: numQubits }, () => [])
  for (const [a, b] of edges) {
    adjacency[a].push(b)
    adjacency[b].push(a)
  }
  for (const list of adjacency) list.sort((x, y) => x - y)

  // Snake: row 0 up to the last bridge column of row 0, the bridge, then row 1 back to column 0.
  const row0Bridges = [...bridgeAt.keys()].filter((k) => k.startsWith("0:")).map((k) => Number(k.split(":")[1]))
  const lastBridgeCol = Math.max(...row0Bridges)
  const layoutPath: number[] = []
  for (let c = 0; c <= lastBridgeCol; c++) layoutPath.push(rowQ(0, c))
  if (rows > 1) {
    layoutPath.push(bridgeAt.get(`0:${lastBridgeCol}`) as number)
    for (let c = lastBridgeCol; c >= 0; c--) layoutPath.push(rowQ(1, c))
  }
  return { label: `heavy-hex patch ${rows}×${cols} + ${numQubits - rows * cols} bridges`, numQubits, edges, adjacency, layoutPath }
}

function bfsPath(map: CouplingMap, from: number, to: number): number[] {
  const prev = new Array<number>(map.numQubits).fill(-1)
  const seen = new Array<boolean>(map.numQubits).fill(false)
  const queue = [from]
  seen[from] = true
  while (queue.length > 0) {
    const u = queue.shift() as number
    if (u === to) break
    for (const v of map.adjacency[u]) {
      if (seen[v]) continue
      seen[v] = true
      prev[v] = u
      queue.push(v)
    }
  }
  const path: number[] = []
  for (let v = to; v !== -1; v = prev[v]) path.unshift(v)
  return path[0] === from ? path : []
}

/** The two-qubit interactions a gate expands into (pairs of logical qubits), used for routing. */
export function twoQubitInteractions(g: CircuitOp): Array<[number, number]> {
  const [a, b, c] = g.qubits
  switch (g.op) {
    case "cx":
    case "cz":
      return [[a, b]]
    case "rzz":
      return [[a, b], [a, b]]
    case "swap":
      return [[a, b], [a, b], [a, b]]
    case "ccx":
      // controls a, b; target c — Nielsen & Chuang Fig. 4.9
      return [[b, c], [a, c], [b, c], [a, c], [a, b], [a, b]]
    default:
      return []
  }
}

export type DecompositionTable = Record<"cx" | "cz" | "rzz" | "swap" | "ccx", { value: number }>

export function nativeTwoQubitCount(ops: readonly CircuitOp[], table: DecompositionTable): number {
  let n = 0
  for (const g of ops) {
    if (g.op === "cx" || g.op === "cz" || g.op === "rzz" || g.op === "swap" || g.op === "ccx") n += table[g.op].value
  }
  return n
}

export type RoutingPlacementMode = "greedy_snake" | "degree_centered"

export interface RoutingEstimate {
  ok: boolean
  reason?: string
  swaps: number
  interactions: number
  finalLayout: number[]
  initialLayout?: number[]
  swapEdges?: Array<[number, number]>
}

function simulateSwapsForLayout(
  map: CouplingMap,
  interactions: ReadonlyArray<[number, number]>,
  initialLayout: readonly number[],
): { ok: boolean; swaps: number; finalLayout: number[]; swapEdges: Array<[number, number]> } {
  const l2p = [...initialLayout]
  const p2l = new Map<number, number>()
  l2p.forEach((p, l) => p2l.set(p, l))
  let swaps = 0
  const swapEdges: Array<[number, number]> = []

  for (let idx = 0; idx < interactions.length; idx++) {
    const [a, b] = interactions[idx]
    let guard = 0
    for (;;) {
      const path = bfsPath(map, l2p[a], l2p[b])
      if (path.length === 0) {
        return { ok: false, swaps, finalLayout: l2p, swapEdges }
      }
      if (path.length <= 2) break

      // SABRE-style 4-gate lookahead tie-breaker: decide whether moving `a` toward `b` (path[0]->path[1])
      // or moving `b` toward `a` (path[last]->path[last-1]) keeps upcoming partners closer.
      let moveB = false
      if (idx + 1 < interactions.length) {
        const candA = path[1]
        const candB = path[path.length - 2]
        let scoreMoveA = 0
        let scoreMoveB = 0
        const limit = Math.min(interactions.length, idx + 5)
        for (let k = idx + 1; k < limit; k++) {
          const [u, v] = interactions[k]
          const w = 1 / (k - idx)
          if (u === a || v === a) {
            const partner = u === a ? v : a === v ? u : v
            scoreMoveA += w * bfsPath(map, candA, l2p[partner]).length
            scoreMoveB += w * bfsPath(map, l2p[a], l2p[partner]).length
          }
          if (u === b || v === b) {
            const partner = u === b ? v : u
            scoreMoveA += w * bfsPath(map, l2p[b], l2p[partner]).length
            scoreMoveB += w * bfsPath(map, candB, l2p[partner]).length
          }
        }
        if (scoreMoveB + 1e-9 < scoreMoveA) moveB = true
      }

      const movingLogical = moveB ? b : a
      const from = moveB ? path[path.length - 1] : path[0]
      const to = moveB ? path[path.length - 2] : path[1]
      const occupant = p2l.get(to)
      l2p[movingLogical] = to
      p2l.set(to, movingLogical)
      if (occupant !== undefined) {
        l2p[occupant] = from
        p2l.set(from, occupant)
      } else {
        p2l.delete(from)
      }
      swaps++
      swapEdges.push([from, to])
      if (++guard > map.numQubits) {
        return { ok: false, swaps, finalLayout: l2p, swapEdges }
      }
    }
  }
  return { ok: true, swaps, finalLayout: l2p, swapEdges }
}

/**
 * Builds an interaction-degree-centered initial layout on the coupling map:
 * - For `numQubits <= 6`, exhaustively searches all `numQubits!` placements across both the central
 *   degree-3 T-hub neighborhood and the linear snake chain to minimize exact post-routing SWAPs.
 * - For `numQubits > 6`, places the highest-interaction logical qubit on a central degree-3 hub node
 *   and greedily assigns remaining logical qubits to adjacent physical sites maximizing interaction affinity.
 */
export function degreeCenteredLayoutPath(map: CouplingMap, ops: readonly CircuitOp[], numQubits: number): number[] {
  const degOrder = Array.from({ length: map.numQubits }, (_, p) => p).sort((a, b) => {
    const da = map.adjacency[a].length
    const db = map.adjacency[b].length
    if (db !== da) return db - da
    const mid = Math.floor(map.numQubits / 2)
    return Math.abs(a - mid) - Math.abs(b - mid)
  })
  const startHub = degOrder[0] ?? 0
  const bfsPhysical: number[] = []
  const seen = new Set<number>([startHub])
  const queue = [startHub]
  while (queue.length > 0 && bfsPhysical.length < Math.max(numQubits, map.layoutPath.length)) {
    const u = queue.shift() as number
    bfsPhysical.push(u)
    for (const v of map.adjacency[u]) {
      if (!seen.has(v)) {
        seen.add(v)
        queue.push(v)
      }
    }
  }

  const interactions: Array<[number, number]> = []
  const pairWeight = Array.from({ length: numQubits }, () => new Int32Array(numQubits))
  const logicalWeight = new Array<number>(numQubits).fill(0)
  for (const g of ops) {
    for (const [a, b] of twoQubitInteractions(g)) {
      if (a < numQubits && b < numQubits) {
        interactions.push([a, b])
        logicalWeight[a]++
        logicalWeight[b]++
        pairWeight[a][b]++
        pairWeight[b][a]++
      }
    }
  }

  // Exact placement search for <= 6 qubits across hub T-tree & linear path patches (<= 2 * 720 fast evaluations)
  if (numQubits >= 2 && numQubits <= 6 && interactions.length > 0 && bfsPhysical.length >= numQubits) {
    const candidateSiteSets: number[][] = [bfsPhysical.slice(0, numQubits)]
    if (map.layoutPath.length >= numQubits) {
      candidateSiteSets.push(map.layoutPath.slice(0, numQubits))
    }

    let bestLayout = bfsPhysical.slice(0, numQubits)
    let bestSwaps = Number.POSITIVE_INFINITY

    const perm = Array.from({ length: numQubits }, (_, i) => i)
    const evalAllPerms = (sites: readonly number[]) => {
      const used = new Uint8Array(numQubits)
      const cur = new Array<number>(numQubits).fill(0)
      const dfs = (depth: number) => {
        if (bestSwaps === 0) return
        if (depth === numQubits) {
          const sim = simulateSwapsForLayout(map, interactions, cur)
          if (sim.ok && sim.swaps < bestSwaps) {
            bestSwaps = sim.swaps
            bestLayout = [...cur]
          }
          return
        }
        for (let i = 0; i < numQubits; i++) {
          if (used[i]) continue
          used[i] = 1
          cur[perm[depth]] = sites[i]
          dfs(depth + 1)
          used[i] = 0
        }
      }
      dfs(0)
    }

    for (const sites of candidateSiteSets) {
      evalAllPerms(sites)
      if (bestSwaps === 0) break
    }
    return bestLayout
  }

  // Affinity-guided greedy placement for > 6 qubits
  const logicalOrder = Array.from({ length: numQubits }, (_, l) => l).sort(
    (a, b) => logicalWeight[b] - logicalWeight[a] || a - b,
  )
  const l2p = new Array<number>(numQubits).fill(-1)
  const occupied = new Set<number>()
  const frontier = new Set<number>([startHub])

  for (const lq of logicalOrder) {
    if (frontier.size === 0) {
      for (const p of bfsPhysical) {
        if (!occupied.has(p)) {
          frontier.add(p)
          break
        }
      }
    }
    let bestSite = -1
    let bestCost = Number.POSITIVE_INFINITY
    for (const site of frontier) {
      let cost = 0
      for (let prevL = 0; prevL < numQubits; prevL++) {
        if (l2p[prevL] === -1 || pairWeight[lq][prevL] === 0) continue
        cost += pairWeight[lq][prevL] * Math.max(0, bfsPath(map, site, l2p[prevL]).length - 2)
      }
      // Prefer higher-degree physical sites on ties
      cost -= map.adjacency[site].length * 0.01
      if (cost < bestCost) {
        bestCost = cost
        bestSite = site
      }
    }
    if (bestSite < 0) bestSite = bfsPhysical.find((p) => !occupied.has(p)) ?? 0
    l2p[lq] = bestSite
    occupied.add(bestSite)
    frontier.delete(bestSite)
    for (const nbr of map.adjacency[bestSite]) {
      if (!occupied.has(nbr)) frontier.add(nbr)
    }
  }
  return l2p
}

export function estimateRoutingSwapsWithPlacement(
  ops: readonly CircuitOp[],
  numQubits: number,
  map: CouplingMap,
  mode: RoutingPlacementMode = "greedy_snake",
): RoutingEstimate {
  const maxAvailable = mode === "degree_centered" ? map.numQubits : map.layoutPath.length
  if (numQubits > maxAvailable) {
    return {
      ok: false,
      reason: `${numQubits} qubits exceeds the ${maxAvailable}-qubit layout path`,
      swaps: 0,
      interactions: 0,
      finalLayout: [],
      initialLayout: [],
      swapEdges: [],
    }
  }
  const initialLayout =
    mode === "degree_centered"
      ? degreeCenteredLayoutPath(map, ops, numQubits)
      : map.layoutPath.slice(0, numQubits)

  if (mode === "degree_centered") {
    const interactions: Array<[number, number]> = []
    for (const g of ops) {
      for (const [a, b] of twoQubitInteractions(g)) interactions.push([a, b])
    }
    const res = simulateSwapsForLayout(map, interactions, initialLayout)
    if (!res.ok) {
      return {
        ok: false,
        reason: "coupling map is disconnected or routing did not converge",
        swaps: res.swaps,
        interactions: interactions.length,
        finalLayout: res.finalLayout,
        initialLayout,
        swapEdges: res.swapEdges,
      }
    }
    return {
      ok: true,
      swaps: res.swaps,
      interactions: interactions.length,
      finalLayout: res.finalLayout,
      initialLayout,
      swapEdges: res.swapEdges,
    }
  }

  const l2p = [...initialLayout]
  const p2l = new Map<number, number>()
  l2p.forEach((p, l) => p2l.set(p, l))
  let swaps = 0
  let interactions = 0
  const swapEdges: Array<[number, number]> = []
  for (const g of ops) {
    for (const [a, b] of twoQubitInteractions(g)) {
      interactions++
      let guard = 0
      for (;;) {
        const path = bfsPath(map, l2p[a], l2p[b])
        if (path.length === 0) {
          return { ok: false, reason: "coupling map is disconnected", swaps, interactions, finalLayout: l2p, initialLayout, swapEdges }
        }
        if (path.length <= 2) break
        const from = path[0]
        const to = path[1]
        const occupant = p2l.get(to)
        l2p[a] = to
        p2l.set(to, a)
        if (occupant !== undefined) {
          l2p[occupant] = from
          p2l.set(from, occupant)
        } else {
          p2l.delete(from)
        }
        swaps++
        swapEdges.push([from, to])
        if (++guard > map.numQubits) {
          return { ok: false, reason: "routing did not converge", swaps, interactions, finalLayout: l2p, initialLayout, swapEdges }
        }
      }
    }
  }
  return { ok: true, swaps, interactions, finalLayout: l2p, initialLayout, swapEdges }
}

export function estimateRoutingSwaps(ops: readonly CircuitOp[], numQubits: number, map: CouplingMap): RoutingEstimate {
  const res = estimateRoutingSwapsWithPlacement(ops, numQubits, map, "greedy_snake")
  if (!res.ok) {
    return { ok: false, reason: res.reason, swaps: res.swaps, interactions: res.interactions, finalLayout: res.finalLayout }
  }
  return { ok: true, swaps: res.swaps, interactions: res.interactions, finalLayout: res.finalLayout }
}
