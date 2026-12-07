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
    value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  },
  {
    key: "Content-Security-Policy-Report-Only",
    value:
      "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; worker-src 'self' blob:; connect-src 'self' http://127.0.0.1:8788 https://*.supabase.co https://zenodo.org https://sandbox.zenodo.org https://api.github.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  },
]

const nextConfig = {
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
