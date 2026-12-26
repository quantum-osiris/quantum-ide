import type { CompiledGate, CompileResult } from "./engine.ts"

// Build labels from gate opcodes and numeric operands only. Neither user identifiers nor
// source comments are copied into the SVG or executable LaTeX.
function label(g: CompiledGate) {
  const angle = g.params.map(p => Number(p.toPrecision(7))).join(",")
  const head = g.op === "reset" ? "|0⟩" : g.op === "measure"
    ? "M → " + [g.flatClbit ?? g.qubits[0], ...g.extraFlatClbits ?? []].map(bit => "c" + bit).join(",")
    : g.op === "sdg" || g.op === "tdg" ? g.op[0].toUpperCase() + "†"
    : g.op.toUpperCase() + (angle ? "(" + angle + ")" : "")
  const when = g.condition?.checks.map(c => `c${c.bit}=${c.expected}`).join(", ")
  return { head, when }
}

// Consecutive disjoint spans can share a diagram column. Never reorder operations
// across a classical dependency, reset or measurement. Expand ZZ to an exact CX/Rz/CX.
function columns(c: CompileResult) {
  if (!c.ok || c.numQubits < 1) throw Error("Resolve compiler errors before exporting a circuit.")
  const result: CompiledGate[][] = []
  let occupied = new Set<number>()
  function push(g: CompiledGate) {
    const lo = Math.min(...g.qubits), hi = Math.max(...g.qubits)
    const fence = g.condition || g.op === "reset"
    if (!result.length || fence || Array.from({ length: hi - lo + 1 }, (_, i) => i + lo).some(q => occupied.has(q))) {
      result.push([])
      occupied = new Set()
    }
    result[result.length - 1].push(g)
    for (let q = lo; q <= hi; q++) occupied.add(q)
    if (fence) occupied = new Set(Array.from({ length: c.numQubits }, (_, i) => i))
  }
  for (const g of c.gates) {
    if (g.op !== "rzz") push(g)
    else {
      const cx: CompiledGate = { ...g, op: "cx", params: [] }
      push(cx)
      push({ ...g, op: "rz", qubits: [g.qubits[1]] })
      push(cx)
    }
  }
  if (result.length * c.numQubits > 300_000 || c.gates.length > 10_000) {
    throw Error("This diagram is too large for a single publication. Export a smaller circuit.")
  }
  return result
}

export function circuitSvg(c: CompileResult) {
  const y = (q: number) => 38 + 60 * q
  const symbols: string[] = []
  let left = 65
  for (const column of columns(c)) {
    const width = Math.max(54, ...column.map(g => {
      const {head, when} = label(g)
      return 32 + Math.max(head.length * 8.5, (when?.length ?? 0) * 7 + 18)
    }))
    const x = left + width / 2
    left += width
    for (const gate of column) {
      const { qubits, op } = gate
      const target = qubits[qubits.length - 1], bottom = y(target)
      const { head, when } = label(gate)
      if (qubits.length > 1) {
        symbols.push(`<path d="M${x} ${y(Math.min(...qubits))} V${y(Math.max(...qubits))}" stroke="#006580" stroke-width="2"/>`)
        for (const q of qubits) {
          const center = y(q)
          if (op === "swap") {
            symbols.push(`<path d="M${x-7} ${center-7}l14 14m0 -14l-14 14" stroke="#006580" stroke-width="2.5"/>`)
          } else if (q !== target || op === "cz") {
            symbols.push(`<circle cx="${x}" cy="${center}" r="5" fill="#006580"/>`)
          } else {
            symbols.push(`<circle cx="${x}" cy="${center}" r="11" fill="white" stroke="#006580" stroke-width="2"/><path d="M${x-9} ${center}h18m-9 -9v18" stroke="#006580" stroke-width="2"/>`)
          }
        }
      } else {
        const size = Math.max(34, head.length * 8.5 + 16)
        const fill = op === "measure" ? "#e1f7ed" : op === "reset" ? "#fff2cd" : "#e2f3fb"
        symbols.push(`<rect x="${x-size/2}" y="${bottom-15}" width="${size}" height="30" rx="5" stroke="#23607a" fill="${fill}"/><text x="${x}" y="${bottom+5}">${head}</text>`)
      }
      if (when) symbols.push(`<text x="${x}" y="${y(Math.min(...qubits))-21}" fill="#763900" font-size="11">if ${when}</text>`)
    }
  }
  const width = left + 24, height = y(c.numQubits - 1) + 38
  const wires = Array.from({ length: c.numQubits }, (_, q) =>
    `<text x="34" y="${y(q)+4}">q[${q}]</text><path d="M62 ${y(q)}H${width-8}" stroke="#546279" stroke-width="1.4"/>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img">
<title>${c.numQubits}-qubit quantum circuit</title>
<desc>Logical gates in order. Rotation labels are in radians, rounded to seven significant digits. Timing is omitted. RZZ is shown as CX, RZ, CX.</desc>
<rect width="100%" height="100%" fill="white"/>
<g text-anchor="middle" font-family="DejaVu Sans Mono,monospace" font-size="13" fill="#102940">
${wires.concat(symbols).join("\n")}
</g></svg>\n`
}

export function circuitQuantikz(c: CompileResult) {
  const gates = columns(c)
  const rows = Array.from({ length: c.numQubits }, (_, q) => [`\\lstick{$q_{${q}}$}`])
  for (const col of gates) {
    const cells = rows.map(() => "")
    for (const g of col) {
      const {head, when} = label(g)
      const target = g.qubits[g.qubits.length - 1]
      if (g.op === "swap") {
        cells[g.qubits[0]] = `\\swap{${target - g.qubits[0]}}`
        cells[target] = "\\targX{}"
      } else if (g.qubits.length > 1) {
        const ordered = g.qubits.filter(q => q !== target).sort((a,b) => a - b)
        for (const q of ordered) cells[q] = `\\ctrl{${target - q}}`
        cells[target] = g.op === "cz" ? "\\control{}" : "\\targ{}"
      } else if (g.op === "measure") {
        const slots = [g.flatClbit ?? target, ...g.extraFlatClbits ?? []].map(bit => "c_{" + bit + "}").join(",")
        cells[target] = `\\meter{${slots}}`
      } else {
        const symbol = g.op === "reset" ? "\\ket{0}" : head.replace("†", "^{\\dagger}")
        cells[target] = `\\gate{${symbol}}`
      }
      if (when) cells[Math.min(...g.qubits)] += `\\slice{if ${when}}`
    }
    rows.forEach((row, q) => row.push(cells[q]))
  }
  // Split long diagrams into panels to keep TeX dimensions within range.
  const panels: string[] = []
  for (let i = 1; i <= Math.max(1,gates.length); i += 12) {
    const body = rows.map(row => [row[0], ...row.slice(i,i+12), ""].join(" & ")).join(" \\\\\n")
    panels.push(`\\begin{quantikz}[column sep=0.35cm,row sep=0.35cm]\n${body}\n\\end{quantikz}`)
  }
  return `% Logical gates only. Angles in radians, rounded to seven significant digits.
% Read panels from top to bottom. RZZ is rendered as CX, RZ, CX.
\\documentclass[border=4pt]{standalone}
\\usepackage{quantikz}
\\begin{document}
\\begin{tabular}{@{}l@{}}
${panels.join("\n\\\\[10pt]\n")}
\\end{tabular}
\\end{document}\n`
}
