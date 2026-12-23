// Runs synchronously before hydration on every route (Next.js instrumentation-client convention).
//
// The enforced CSP in next.config.mjs blocks eval in production. zod v4, which the AI SDK uses, otherwise
// probes `new Function("")` while building object schemas. The browser blocks the probe and lists a CSP
// issue in DevTools. jitless makes zod skip the probe and use its interpreted parser; results are identical.
import { config } from "zod/v4/core"

config({ jitless: true })
