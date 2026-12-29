/**
 * Structured error classifier for OSIRIS Copilot streams (Sprint 2 / S2-02).
 * Uses only erasable TypeScript so `node --test` can load it directly.
 */

export interface CopilotErrorInfo {
  code: "AUTH" | "QUOTA" | "FORBIDDEN" | "UNCONFIGURED" | "NETWORK"
  title: string
  detail: string
  retryable: boolean
}

export function classifyCopilotError(err: Error | { message?: string } | null | undefined): CopilotErrorInfo | null {
  if (!err) return null
  const msg = typeof err.message === "string" && err.message.trim() ? err.message.trim() : "Unknown error"

  if (msg.includes("Daily AI allowance")) {
    return {
      code: "UNCONFIGURED",
      title: msg.includes("reached") ? "Daily AI allowance reached" : "Daily AI allowance unavailable",
      detail: msg.replace(/^\[OSIRIS\]\s*/, ""),
      retryable: false,
    }
  }

  // Model provider errors (e.g. "[OSIRIS] Model provider error (openai, HTTP 401): the API key was rejected")
  // come from the upstream LLM provider, NOT the user's OSIRIS Supabase session.
  if (
    msg.includes("Model provider error") ||
    /api key was rejected|invalid api key|incorrect api key/i.test(msg)
  ) {
    return {
      code: "UNCONFIGURED",
      title: "Model provider API key rejected",
      detail: `${msg} Update or revoke the key in BYOK Models (/ide-platform/integrations), or switch models in the selector above.`,
      retryable: false,
    }
  }

  if (msg.includes("401") || /unauthorized|session expired/i.test(msg)) {
    return {
      code: "AUTH",
      title: "Session expired",
      detail: "Sign in again to continue using OSIRIS Copilot.",
      retryable: false,
    }
  }
  if (msg.includes("429") || /quota|rate limit/i.test(msg)) {
    return {
      code: "QUOTA",
      title: "Organization quota reached",
      detail:
        "Your OSIRIS workspace hit its monthly token/shot quota. This is the platform quota for your organization, separate from your AI provider plan (e.g. Mistral/OpenAI/Anthropic). Raise the org quota or reset usage in Settings.",
      retryable: false,
    }
  }
  if (msg.includes("403") || /access denied|forbidden|\brls\b/i.test(msg)) {
    return {
      code: "FORBIDDEN",
      title: "Workspace access denied",
      detail: "Your account does not have researcher permissions for this organization.",
      retryable: false,
    }
  }
  if (msg.includes("503") || /not configured|BACKEND_REQUIRED/i.test(msg)) {
    return {
      code: "UNCONFIGURED",
      title: "Copilot backend unconfigured",
      detail: msg,
      retryable: false,
    }
  }

  return {
    code: "NETWORK",
    title: "Copilot stream interrupted",
    detail: msg,
    retryable: true,
  }
}
