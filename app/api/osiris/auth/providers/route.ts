import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const NO_STORE = { "Cache-Control": "no-store" }

export async function GET() {
  if (process.env.QAL_IDENTITY_BACKEND === "neon") {
    const email = Boolean(process.env.NEON_AUTH_BASE_URL && process.env.HORUS_NEON_OTP === "1")
    return NextResponse.json({email,github:false,google:false,saml:false},{headers:NO_STORE})
  }
  const sbUrl = (
    process.env.OSIRIS_WORKSPACE_SUPABASE_URL ??
    process.env.NEXT_PUBLIC_SUPABASE_URL ??
    process.env.SUPABASE_URL ??
    ""
  ).trim()
  const pubKey = (
    [
      process.env.OSIRIS_WORKSPACE_SUPABASE_PUBLISHABLE_KEY,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      process.env.SUPABASE_PUBLISHABLE_KEY,
    ]
      .map((candidate) => candidate?.trim())
      .find((candidate) => candidate?.startsWith("sb_publishable_")) ?? ""
  )

  if (!sbUrl || !pubKey) {
    return NextResponse.json(
      { email: false, github: false, google: false, saml: false },
      { headers: NO_STORE },
    )
  }

  try {
    const res = await fetch(`${sbUrl.replace(/\/$/, "")}/auth/v1/settings`, {
      headers: { apikey: pubKey },
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    })
    if (!res.ok) {
      return NextResponse.json(
        { email: true, github: false, google: false, saml: false },
        { headers: NO_STORE },
      )
    }
    const data = (await res.json().catch(() => null)) as {
      external?: Record<string, boolean>
      saml_enabled?: boolean
    } | null
    const ext = data?.external ?? {}
    return NextResponse.json(
      {
        email: ext.email !== false,
        github: Boolean(ext.github),
        google: Boolean(ext.google),
        saml: Boolean(data?.saml_enabled),
      },
      { headers: NO_STORE },
    )
  } catch {
    return NextResponse.json(
      { email: true, github: false, google: false, saml: false },
      { headers: NO_STORE },
    )
  }
}
