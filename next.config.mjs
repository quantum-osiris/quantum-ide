/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  images: {
    unoptimized: true,
  },
  async redirects() {
    // Quarantine: if this project ever serves quantumosiris.com, every path
    // permanently redirects to the canonical Quantum Agent Lab domain so
    // legacy/refuted-claim pages never render under a HELIX-branded host.
    // NOTE: effective only on the Vercel project that actually serves
    // quantumosiris.com — apply the same rules to that project's config.
    return [
      {
        source: "/:path(genesis-cockpit|cancer-research|sovereign-security|shift-platform|wardenclyffe)",
        destination: "https://www.quantumagentlab.com",
        permanent: true,
      },
      {
        source: "/:path*",
        has: [{ type: "host", value: "(?:www\\.)?quantumosiris\\.com" }],
        destination: "https://www.quantumagentlab.com/:path*",
        permanent: true,
      },
    ]
  },
}

export default nextConfig
