export type Block = { line: number, end: number, label: string }

/** Match balanced blocks only. A half-written block must never hide the rest of the file. */
export function circuitBlocks(source: string) {
  const blocks = new Map<number, Block>()
  const stack: Array<Omit<Block, "end"> | null> = []
  const code = source.replace(/\/\/[^\n]*|#[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\.|[^"\\\n])*"/g, s => s.replace(/[^\n]/g, " "))
  code.split("\n").forEach((text, i) => {
    for (const brace of text.matchAll(/[{}]/g)) {
      if (brace[0] === "{") {
        const label = /^\s*((?:gene|organism|genome)\b(?:\s+\w+)?)/.exec(text.slice(0, brace.index))?.[1]
        stack.push(label ? { line:i+1, label } : null)
      } else {
        const start = stack.pop()
        if (start && start.line < i+1) blocks.set(start.line, { ...start, end:i+1 })
      }
    }
  })
  return blocks
}

export function foldView(source: string, blocks: Map<number,Block>, folded: readonly number[]) {
  const rows: {line:number, text:string}[] = []
  const spans: {at:number, length:number, hidden:string}[] = []
  const lines = source.split("\n")
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    const line = i+1
    let text = lines[i]
    const block = blocks.get(line)
    if (block && folded.includes(line)) {
      const marker = "  …  }"
      spans.push({at:offset+text.length, length:marker.length, hidden:"\n"+lines.slice(line,block.end).join("\n")})
      text += marker
      i = block.end - 1
    }
    rows.push({ line, text })
    offset += text.length+1
  }
  return {rows, spans, value:rows.map(r=>r.text).join("\n")}
}

/** The editor never supplies a folded placeholder to the compiler. Crossing one expands instead. */
export function applyFoldEdit(view: ReturnType<typeof foldView>, next:string, caret:number) {
  if (!view.spans.length) return {source:next,caret}
  let start=0, end=view.value.length, tail=next.length
  while (start<end && start<tail && view.value[start]===next[start]) start++
  while (end>start && tail>start && view.value[end-1]===next[tail-1]) {end--;tail--}
  let source=next
  for (const {at,length,hidden} of [...view.spans].reverse()) {
    if (at<end && at+length>start) return null
    const index=at+(at>=end ? next.length-view.value.length : 0)
    source=source.slice(0,index)+hidden+source.slice(index+length)
    if (index<caret) caret+=hidden.length-length
  }
  return {source,caret}
}

// Control wires precede targets in each displayed computational basis.
const gates = {
  fold: ["Y rotation", "ry(θ) q;", "⎡ cos(θ/2)  −sin(θ/2) ⎤\n⎣ sin(θ/2)   cos(θ/2) ⎦"],
  helix: ["Hadamard", "h q;", "1/√2  ⎡ 1   1 ⎤\n      ⎣ 1  −1 ⎦"],
  bond: ["Controlled X", "cx a, b;", "⎡ 1  0  0  0 ⎤\n⎢ 0  1  0  0 ⎥\n⎢ 0  0  0  1 ⎥\n⎣ 0  0  1  0 ⎦"],
  cz: ["Controlled Z", "cz a, b;", "diag(1, 1, 1, −1)"],
  toffoli: ["Doubly controlled X", "ccx a, b, c;", "I₆ ⊕ X    X = ⎡ 0  1 ⎤\n              ⎣ 1  0 ⎦"],
  cleave: ["Z measurement · projectors", "c = measure q;", "P₀ = diag(1, 0)\nP₁ = diag(0, 1)"],
} as const

export function gateHint(text: string, column:number) {
  for (const m of text.split(/\/\/|#/,1)[0].matchAll(/\b(fold|bond|helix|cz|toffoli|cleave)\b/g)) {
    if (column-1 < m.index || column-1 >= m.index+m[0].length) continue
    const [name,qasm,matrix] = gates[m[0] as keyof typeof gates]
    return {keyword:m[0], name, qasm, matrix}
  }
  return null
}
