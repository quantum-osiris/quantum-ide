export const MISCONFIGURED_KEY_MESSAGE =
  "Sign-in is misconfigured on this deployment: the Supabase API key was rejected. " +
  "An administrator needs to set a valid sb_publishable_ key from the same Supabase project as the URL."

const INVALID_KEY_PATTERNS = [
  /invalid api key/i,
  /no api key found/i,
  /legacy api keys are disabled/i,
  /unregistered api key/i,
]

/** True when Supabase rejected the API key itself rather than the user's credentials. */
export function isInvalidApiKeyError(error: { message?: string } | null | undefined): boolean {
  const message = error?.message ?? ""
  return INVALID_KEY_PATTERNS.some((pattern) => pattern.test(message))
}

/** Maps a Supabase Auth error to text that is safe and useful to show on the sign-in screen. */
export function describeAuthError(error: { message?: string } | null | undefined): string {
  if (isInvalidApiKeyError(error)) return MISCONFIGURED_KEY_MESSAGE
  const message = error?.message ?? ""
  if (message.includes("Invalid login credentials")) {
    return "Invalid email or password. If you signed up with a magic link, use the 'Magic Link / OTP' tab or 'Create Account'."
  }
  return message || "Sign-in failed. Please try again."
}
