import { ImageResponse } from "next/og"

export const alt = "Quantum Agent Lab — DNA-Lang & OpenQASM 3.0 Workbench"
export const size = { width: 1200, height: 630 }
export const contentType = "image/png"

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px",
          background: "linear-gradient(135deg, #07090e 0%, #0b1628 60%, #08121f 100%)",
          color: "#f1f5f9",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
          <div
            style={{
              padding: "8px 16px",
              borderRadius: "8px",
              border: "1px solid rgba(34, 211, 238, 0.45)",
              background: "rgba(34, 211, 238, 0.14)",
              color: "#67e8f9",
              fontSize: "20px",
              fontWeight: 700,
              letterSpacing: "0.08em",
            }}
          >
            OSIRIS · QUANTUM AGENT LAB
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
          <div style={{ fontSize: "60px", fontWeight: 700, lineHeight: 1.1, letterSpacing: "-0.02em" }}>
            Models Propose. Deterministic Code Verifies.
          </div>
          <div style={{ fontSize: "26px", color: "#94a3b8", lineHeight: 1.4, maxWidth: "960px" }}>
            DNA-Lang v0.4 &amp; OpenQASM 3.0 workbench, three-tier QPU governance, and reproducible SHA-256 evidence
            ledgers.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderTop: "1px solid #1e293b",
            paddingTop: "24px",
            fontSize: "20px",
            color: "#38bdf8",
          }}
        >
          <span>quantumagentlab.com</span>
          <span style={{ color: "#34d399" }}>HP-004 · QEC-001 · SHA-256 Integrity Ledger</span>
        </div>
      </div>
    ),
    { ...size },
  )
}
