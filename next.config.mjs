import archivedRoutes from "./lib/archive-routes.json" with { type: "json" }

/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    unoptimized: true,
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
      // Legacy demo pages (simulated numbers or refuted claims) moved under /archive. Temporary redirects.
      // Exact paths only: live subpages (e.g. /shift-platform/iris) must not follow an archived parent.
      ...archivedRoutes.map((r) => ({ source: `/${r}`, destination: `/archive/${r}`, permanent: false })),
    ]
  },
}

export default nextConfig
