export type VerifiedScope = { owner: string; orgId: string; workspaceId: string; canChat: boolean }

/** Keep stale responses from authorizing a different account's tools. */
export async function verifiedNeonScope(
  expectedOwner: string | null | undefined, orgId: string, workspaceId: string, signal: AbortSignal,
): Promise<VerifiedScope | null> {
  if (expectedOwner === null || (expectedOwner && (!orgId || !workspaceId))) return null
  const query = orgId && workspaceId ? "?" + new URLSearchParams({ orgId, workspaceId }) : ""
  const res = await fetch("/api/osiris/onboarding" + query, { cache: "no-store", redirect: "error", signal })
  if (!res.ok) return null
  const data = await res.json()
  if (!data?.ok || !data.owner || !data.orgId || !data.workspaceId ||
      (expectedOwner && data.owner !== expectedOwner) || (orgId && orgId !== data.orgId) ||
      (workspaceId && workspaceId !== data.workspaceId)) return null
  return { owner: data.owner, orgId: data.orgId, workspaceId: data.workspaceId, canChat: data.canChat === true }
}
