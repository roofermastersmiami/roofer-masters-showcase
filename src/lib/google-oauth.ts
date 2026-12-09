/**
 * Google sign-in runs on Supabase-native OAuth with Fredy's own Google
 * Cloud client (configured in his Supabase project's Auth settings) — the
 * Lovable OAuth broker (oauth.lovable.app) is gone.
 *
 * The button is gated on the build-time flag VITE_GOOGLE_OAUTH_ENABLED so
 * a deployment whose Supabase project has no Google provider configured
 * yet degrades gracefully: no button, just a note, and email/password
 * sign-in keeps working. Set VITE_GOOGLE_OAUTH_ENABLED=true only after
 * the Google provider is enabled on the Supabase project (see the
 * staging report for the exact dashboard steps).
 */
export function isGoogleOAuthEnabled(
  env: Record<string, unknown> = import.meta.env as Record<string, unknown>,
): boolean {
  return env.VITE_GOOGLE_OAUTH_ENABLED === "true";
}
