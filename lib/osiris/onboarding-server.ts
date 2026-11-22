import "server-only"

import { createHash, randomUUID } from "node:crypto"
import type { SupabaseClient } from "@supabase/supabase-js"
import {
  provisionStarterWorkspace,
  type OnboardingStore,
  type ProvisionResult,
} from "./onboarding"

function createSupabaseOnboardingStore(supabase: SupabaseClient): OnboardingStore {
  return {
    async listUserMemberships(userId) {
      const { data } = await supabase
        .from("organization_members")
        .select("org_id, role")
        .eq("user_id", userId)
        .order("joined_at", { ascending: true })
        .limit(10)
      return (data ?? []).map((row) => ({ orgId: String(row.org_id), role: String(row.role) }))
    },

    async createOrganization({ slug, name, createdBy }) {
      // Omit `.select("id")` on INSERT (`Prefer: return=minimal`) so PostgREST does
      // not evaluate `orgs_select` in the pre-trigger snapshot before `trg_org_auto_owner`
      // inserts the owner row into `public.organization_members`.
      const orgId = randomUUID()
      const { error } = await supabase
        .from("organizations")
        .insert({ id: orgId, slug, name, plan_tier: "research", created_by: createdBy })

      if (!error) return { orgId }

      // Handle concurrent first-login race gracefully by re-querying memberships
      const { data: existing } = await supabase
        .from("organization_members")
        .select("org_id")
        .eq("user_id", createdBy)
        .order("joined_at", { ascending: true })
        .limit(1)
        .maybeSingle()

      if (existing?.org_id) return { orgId: String(existing.org_id) }

      // Fallback unique slug if collision with another user's slug prefix
      const retryOrgId = randomUUID()
      const fallbackSlug = `${slug.slice(0, 36)}-${createHash("sha256").update(createdBy).digest("hex").slice(0, 8)}`
      const { error: retryErr } = await supabase
        .from("organizations")
        .insert({ id: retryOrgId, slug: fallbackSlug, name, plan_tier: "research", created_by: createdBy })

      if (!retryErr) return { orgId: retryOrgId }
      throw new Error(retryErr?.message ?? error?.message ?? "Failed to create starter organization")
    },

    async findFirstWorkspace(orgId) {
      const { data } = await supabase
        .from("workspaces")
        .select("id")
        .eq("org_id", orgId)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle()
      return data?.id ? { workspaceId: String(data.id) } : null
    },

    async createWorkspace({ orgId, name, createdBy }) {
      const { data, error } = await supabase
        .from("workspaces")
        .insert({ org_id: orgId, name, default_backend: "aer_simulator", created_by: createdBy })
        .select("id")
        .single()
      if (error || !data?.id) {
        throw new Error(error?.message ?? "Failed to create default workspace")
      }
      return { workspaceId: String(data.id) }
    },

    async findFirstProject(orgId) {
      const { data } = await supabase
        .from("projects")
        .select("id")
        .eq("org_id", orgId)
        .eq("archived", false)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle()
      return data?.id ? { projectId: String(data.id) } : null
    },

    async createProject({ orgId, workspaceId, name, description, language, sourceCode, createdBy }) {
      const { data, error } = await supabase
        .from("projects")
        .insert({
          org_id: orgId,
          workspace_id: workspaceId,
          name,
          description,
          language,
          source_code: sourceCode,
          created_by: createdBy,
        })
        .select("id")
        .single()
      if (error || !data?.id) {
        throw new Error(error?.message ?? "Failed to create starter project")
      }
      return { projectId: String(data.id) }
    },

    async upsertStarterFile({ orgId, workspaceId, filePath, content, updatedBy }) {
      const sha = createHash("sha256").update(content, "utf8").digest("hex")
      await supabase.from("workspace_sync_blobs").upsert(
        {
          org_id: orgId,
          workspace_id: workspaceId,
          file_path: filePath,
          content_sha256: sha,
          storage_object_path: `starter/${orgId}/${workspaceId}/${filePath}`,
          git_branch: "main",
          updated_by: updatedBy,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "org_id,workspace_id,file_path" },
      )
    },
  }
}

export async function ensureUserWorkspaceProvisioned(
  supabase: SupabaseClient,
  user: { id: string; email?: string | null },
): Promise<ProvisionResult> {
  const store = createSupabaseOnboardingStore(supabase)
  return provisionStarterWorkspace(store, user)
}
