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
      // Legacy demo pages (simulated numbers) moved under /archive. Temporary redirects keep old links working.
      ...archivedRoutes.flatMap((r) => [
        { source: `/${r}`, destination: `/archive/${r}`, permanent: false },
        { source: `/${r}/:path*`, destination: `/archive/${r}/:path*`, permanent: false },
      ]),
    ]
  },
}

export default nextConfig
