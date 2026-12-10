"use client"

import { useMemo } from "react"
import { Cpu } from "lucide-react"
import { compileSource } from "@/lib/quantum/engine"
import { opsFromGates } from "@/lib/quantum/circuit-ops"
import {
  estimateRoutingSwapsWithPlacement,
  heavyHexPatch,
  type RoutingPlacementMode,
} from "@/lib/quantum/routing"

function nodeCoordinates(rows = 3, cols = 9): Array<{ x: number; y: number; isBridge: boolean }> {
  const coords: Array<{ x: number; y: number; isBridge: boolean }> = []
  const padX = 28
  const padY = 26
  const stepX = 48
  const stepY = 54
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      coords.push({ x: padX + c * stepX, y: padY + r * stepY, isBridge: false })
    }
  }
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c % 4 !== (r % 2 === 0 ? 0 : 2)) continue
      coords.push({ x: padX + c * stepX, y: padY + (r + 0.5) * stepY, isBridge: true })
    }
  }
  return coords
}

export function HeavyHexMiniMap({
  source,
  placementMode,
  onPlacementModeChange,
}: {
  source: string
  placementMode: RoutingPlacementMode
  onPlacementModeChange: (mode: RoutingPlacementMode) => void
}) {
  const analysis = useMemo(() => {
    const map = heavyHexPatch(3, 9)
    const coords = nodeCoordinates(3, 9)
    const compiled = compileSource(source)
    if (!compiled.ok) {
      return { ok: false as const, map, coords }
    }
    const ops = opsFromGates(compiled.gates)
    const snake = estimateRoutingSwapsWithPlacement(ops, compiled.numQubits, map, "greedy_snake")
    const hub = estimateRoutingSwapsWithPlacement(ops, compiled.numQubits, map, "degree_centered")
    const active = placementMode === "degree_centered" ? hub : snake

    const edgeTraffic = new Map<string, number>()
    for (const [u, v] of active.swapEdges ?? []) {
      const k = u < v ? `${u}-${v}` : `${v}-${u}`
      edgeTraffic.set(k, (edgeTraffic.get(k) ?? 0) + 1)
    }

    const initialByPhys = new Map<number, number>()
    ;(active.initialLayout ?? []).forEach((phys, log) => initialByPhys.set(phys, log))

    return {
      ok: true as const,
      map,
      coords,
      numQubits: compiled.numQubits,
      snakeSwaps: snake.swaps,
      hubSwaps: hub.swaps,
      active,
      edgeTraffic,
      initialByPhys,
    }
  }, [source, placementMode])

  const width = 468
  const height = 160

  return (
    <div
      className="space-y-2 rounded-lg border border-cyan-500/30 bg-[#080d17] p-3 text-xs"
      data-testid="heavy-hex-minimap"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-cyan-200">
          <Cpu className="h-3.5 w-3.5 text-cyan-400" />
          <span>32-Qubit Heavy-Hex Coupling &amp; SWAP Routing Preview</span>
        </div>
        {analysis.ok && (
          <div className="inline-flex items-center gap-1 rounded border border-[#223049] bg-[#0b1220] p-0.5 font-mono text-[10px]">
            <button
              type="button"
              onClick={() => onPlacementModeChange("greedy_snake")}
              className={`rounded px-2 py-0.5 transition ${
                placementMode === "greedy_snake"
                  ? "bg-cyan-500/20 text-cyan-200 border border-cyan-500/40"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Greedy Snake ({analysis.snakeSwaps} SWAPs)
            </button>
            <button
              type="button"
              onClick={() => onPlacementModeChange("degree_centered")}
              className={`rounded px-2 py-0.5 transition ${
                placementMode === "degree_centered"
                  ? "bg-emerald-500/20 text-emerald-200 border border-emerald-500/40"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Hub-Centered ({analysis.hubSwaps} SWAPs)
            </button>
          </div>
        )}
      </div>

      <div className="overflow-x-auto">
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="32-qubit heavy-hex coupling lattice and SWAP path map"
          className="block font-mono select-none"
        >
          {analysis.map.edges.map(([a, b]) => {
            const ca = analysis.coords[a]
            const cb = analysis.coords[b]
            const key = a < b ? `${a}-${b}` : `${b}-${a}`
            const traffic = analysis.ok ? (analysis.edgeTraffic.get(key) ?? 0) : 0
            return (
              <line
                key={key}
                x1={ca.x}
                y1={ca.y}
                x2={cb.x}
                y2={cb.y}
                stroke={traffic > 0 ? "#22d3ee" : "#1e293b"}
                strokeWidth={traffic > 0 ? Math.min(4, 1.8 + traffic * 0.35) : 1.4}
                strokeOpacity={traffic > 0 ? 0.9 : 0.7}
              />
            )
          })}

          {analysis.coords.map((pt, physIdx) => {
            const logicalIdx = analysis.ok ? analysis.initialByPhys.get(physIdx) : undefined
            const active = logicalIdx !== undefined
            return (
              <g key={physIdx}>
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={active ? 10.5 : pt.isBridge ? 6.5 : 7.5}
                  fill={active ? "#0e2938" : "#0f172a"}
                  stroke={active ? "#22d3ee" : pt.isBridge ? "#475569" : "#334155"}
                  strokeWidth={active ? 1.8 : 1.2}
                />
                <text
                  x={pt.x}
                  y={pt.y + 3.2}
                  textAnchor="middle"
                  fontSize={active ? 8.5 : 7}
                  fontWeight={active ? 700 : 500}
                  fill={active ? "#67e8f9" : "#64748b"}
                >
                  {active ? `q${logicalIdx}` : physIdx}
                </text>
              </g>
            )
          })}
        </svg>
      </div>

      {analysis.ok && (
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-400">
          <span>
            Cyan nodes = initial logical placement (<code>q0..q{analysis.numQubits - 1}</code>); glowing edges = SWAP
            hops ({analysis.active.swaps} SWAPs = +{analysis.active.swaps * 3} native 2Q gates).
          </span>
          {analysis.hubSwaps !== analysis.snakeSwaps && (
            <span className="text-emerald-300">
              Layout delta: {analysis.hubSwaps - analysis.snakeSwaps <= 0 ? "" : "+"}
              {analysis.hubSwaps - analysis.snakeSwaps} SWAPs vs snake
            </span>
          )}
        </div>
      )}
    </div>
  )
}
