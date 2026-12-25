import { compileSource, simulateSource } from "../lib/quantum/engine.ts"

self.onmessage = ({ data: { src, sim } }) => {
  try {
    const result = sim ? simulateSource(src, { shots: 1024, seed: 42 }) : { compile: compileSource(src) }
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error.message || "Compiler error" })
  }
}
