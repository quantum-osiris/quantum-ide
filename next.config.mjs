// Enforced baseline Content-Security-Policy.
// Pages are prerendered, so there is no per-request nonce. A nonce would force dynamic rendering on every
// route and give up CDN caching (see the Next.js CSP guide). Without a nonce, Next.js's inline bootstrap and
// RSC payload scripts need 'unsafe-inline'. This policy cannot stop injected inline script; it does block
// third-party script origins, eval and other string-to-code sinks (production), plugins (<object>/<embed>),
// <base> hijacking, framing and cross-origin form posts. The stricter whole-site policy below stays
// Report-Only until its connect/img/style sources are confirmed in production.
// 'unsafe-eval' is development-only: React uses eval for dev error stacks. Vercel preview deployments
// load the Vercel toolbar from vercel.live.
const isDevelopment = process.env.NODE_ENV === "development"
const isVercelPreview = process.env.VERCEL_ENV === "preview"
const enforcedContentSecurityPolicy = [
  "object-src 'none'",
  `script-src 'self' 'unsafe-inline'${isDevelopment ? " 'unsafe-eval'" : ""}${isVercelPreview ? " https://vercel.live" : ""}`,
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ")

/** @type {import('next').NextConfig} */
const securityHeaders = [
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "X-Content-Type-Options",
    value: "nosniff",
  },
  {
    key: "X-Frame-Options",
    value: "DENY",
  },
  {
    key: "Referrer-Policy",
    value: "strict-origin-when-cross-origin",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Content-Security-Policy",
    value: enforcedContentSecurityPolicy,
  },
  {
    key: "Content-Security-Policy-Report-Only",
    value:
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; worker-src 'self' blob:; connect-src 'self' wss://*.vercel.run http://127.0.0.1:8788 https://*.supabase.co https://zenodo.org https://sandbox.zenodo.org https://api.github.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  },
]

// The browser login must use the same Supabase project as the server session. Only a publishable key is
// forwarded, so a misplaced secret key can never be inlined into the client bundle.
const workspaceSupabaseKey = process.env.OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? ""
const workspaceSupabaseUrl = process.env.OSIRIS_WORKSPACE_SUPABASE_URL?.trim() ?? ""
const exposeWorkspaceSupabase = process.env.QAL_IDENTITY_BACKEND !== "neon" && Boolean(workspaceSupabaseUrl) && workspaceSupabaseKey.startsWith("sb_publishable_")

const nextConfig = {
  serverExternalPackages: ["@vercel/sandbox", "node-llama-cpp", "@node-llama-cpp/linux-x64"],
  outputFileTracingIncludes: {
    "/api/horus/compiler": ["./build/horus-native", "./tools/horus-compiler/linux-x64/pin.json"],
    "/api/horus/terminal/assist": ["./node_modules/@node-llama-cpp/linux-x64/**/*", "./node_modules/node-llama-cpp/llama/*.json", "./node_modules/node-llama-cpp/dist/**/*.js"],
  },
  env: {
    OSIRIS_NATIVE_NEON: process.env.QAL_IDENTITY_BACKEND === "neon" ? "1" : "0",
    OSIRIS_PUBLIC_WORKSPACE_SUPABASE_URL: exposeWorkspaceSupabase ? workspaceSupabaseUrl : "",
    OSIRIS_PUBLIC_WORKSPACE_SUPABASE_PUBLISHABLE_KEY: exposeWorkspaceSupabase ? workspaceSupabaseKey : "",
  },
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ]
  },
  async redirects() {
    return [
      // Studio uses the same editor, theme and local simulator as the Workbench.
      // Existing query parameters (including one-use capture keys) are preserved.
      { source: "/horus-capture.html", destination: "/?studio=1", permanent: false },
      { source: "/studio", destination: "/?studio=1", permanent: false },
      // Hardware submission is not offered here; the server refuses it. The old page is retired and its URL
      // goes to the evidence ledger, which holds the archived (HARDWARE_REPORTED) records. `permanent: true`
      // makes Next.js answer 308 (owner decision, 2026-12-21).
      { source: "/quantum-hardware", destination: "/verify", permanent: true },
      { source: "/quantum-hardware/:path*", destination: "/verify", permanent: true },
      // Quarantine: if this project ever serves quantumosiris.com, every path permanently redirects to the
      // canonical Quantum Agent Lab domain. Effective only on the Vercel project that serves that host.
      {
        source: "/:path*",
        has: [{ type: "host", value: "(?:www\\.)?quantumosiris\\.com" }],
        destination: "https://www.quantumagentlab.com/:path*",
        permanent: true,
      },
      // Normalize bare apex quantumagentlab.com -> https://www.quantumagentlab.com so Supabase sessions
      // and OAuth redirect_uri values stay strictly unified on the canonical www origin.
      {
        source: "/:path*",
        has: [{ type: "host", value: "quantumagentlab\\.com" }],
        destination: "https://www.quantumagentlab.com/:path*",
        permanent: true,
      },
    ]
  },
}

export default nextConfig
