/**
 * Narrow, lossless translation of flat OpenQASM 3 exported by the reference
 * frontend. Keep time in decimal ns, including 1437.5 ns half intervals.
 * Never represent a scheduled idle as a physical noise or coherence model.
 */
export type ScheduleEvent =
  | { op: "barrier"; beforeGate: number; wires: number[] }
  | { op: "delay"; beforeGate: number; wires: [number]; ns: string }

export interface IdleSchedule {
  events: ScheduleEvent[]
  model: "IDEAL_IDLE"
}

export function readIdleSchedule(qasm: string) {
  if (!/\b(?:barrier|delay)\b/.test(qasm)) return null
  const lines = qasm.trim().split(/\r?\n/).map(s => s.trim())
  if (lines[0] !== "OPENQASM 3.0;" || lines[1] !== 'include "stdgates.inc";') return null
  const count = Number(/^qubit\[([1-9]\d?)\] q;$/.exec(lines[2])?.[1])
  if (!count || count > 64 || lines[3] !== `bit[${count}] c;`) return null
  const events: ScheduleEvent[] = []
  const measured = new Set<number>()
  const kernel = lines.slice(0, 4)
  const inRange = (q: number) => Number.isInteger(q) && q >= 0 && q < count
  for (const s of lines.slice(4)) {
    const beforeGate = kernel.length - 4
    const barrier = /^barrier (q\[\d{1,2}\](?:, q\[\d{1,2}\])*)[;]$/.exec(s)
    if (barrier) {
      const wires = barrier[1].split(", ").map(w => Number(w.slice(2, -1)))
      if (new Set(wires).size !== wires.length || !wires.every(inRange)) return null
      events.push({ op: "barrier", beforeGate, wires })
      continue
    }
    const delay = /^delay\[((?:0|[1-9]\d{0,8})(?:\.\d{1,6})?)ns\] q\[(\d{1,2})\];$/.exec(s)
    if (delay) {
      const wire = Number(delay[2])
      if (measured.size || !inRange(wire) || Number(delay[1]) <= 0) return null
      events.push({ op: "delay", beforeGate, wires: [wire], ns: delay[1] })
      continue
    }
    const measurement = /^c\[(\d{1,2})\] = measure q\[(\d{1,2})\];$/.exec(s)
    if (measurement) {
      const q = Number(measurement[2])
      if (!inRange(q) || measurement[1] !== measurement[2] || measured.has(q)) return null
      measured.add(q)
    } else if (measured.size || !/^(?:(?:x|y|z|s|sx|t|h) q\[\d{1,2}\]|(?:cx|cz|swap) q\[\d{1,2}\], q\[\d{1,2}\]|r[xyz]\(-?\d+(?:\.\d+)?(?:[eE][+-]?\d{1,3})?\) q\[\d{1,2}\]);$/.test(s)) {
      return null
    }
    kernel.push(s)
  }
  if (measured.size !== count || !events.length) return null
  const schedule: IdleSchedule = { model: "IDEAL_IDLE", events }
  return { schedule, kernel: kernel.join("\n"), gates: kernel.length - 4 }
}
