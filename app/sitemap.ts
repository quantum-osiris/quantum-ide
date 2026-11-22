import type { MetadataRoute } from "next"

const BASE_URL = "https://www.quantumagentlab.com"

const PUBLIC_ROUTES = [
  "",
  "/about",
  "/docs",
  "/verify",
  "/consulting",
  "/auth",
  "/privacy",
  "/terms",
  "/ide-platform",
  "/ide-platform/editor",
  "/ide-platform/terminal",
  "/ide-platform/quantinuum",
  "/ide-platform/marketplace",
  "/ide-platform/templates",
  "/ide-platform/integrations",
  "/ide-platform/settings",
]

export default function sitemap(): MetadataRoute.Sitemap {
  const lastModified = new Date("2026-11-21T00:00:00Z")
  return PUBLIC_ROUTES.map((route) => ({
    url: `${BASE_URL}${route}`,
    lastModified,
    changeFrequency: route === "" ? "weekly" : "monthly",
    priority: route === "" ? 1.0 : route === "/verify" || route === "/docs" ? 0.9 : 0.7,
  }))
}
