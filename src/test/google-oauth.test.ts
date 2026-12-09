import { describe, expect, it } from "vitest";
import { isGoogleOAuthEnabled } from "@/lib/google-oauth";

/**
 * The Google button renders only when the deployment declares the
 * provider configured (VITE_GOOGLE_OAUTH_ENABLED=true). Anything else —
 * unset, "false", a stray value — hides it so a project without Google
 * OAuth set up degrades to email/password instead of a broken button.
 */
describe("isGoogleOAuthEnabled", () => {
  it("is true only for the exact string 'true'", () => {
    expect(isGoogleOAuthEnabled({ VITE_GOOGLE_OAUTH_ENABLED: "true" })).toBe(true);
  });

  it("is false when unset, false, or malformed", () => {
    expect(isGoogleOAuthEnabled({})).toBe(false);
    expect(isGoogleOAuthEnabled({ VITE_GOOGLE_OAUTH_ENABLED: "false" })).toBe(false);
    expect(isGoogleOAuthEnabled({ VITE_GOOGLE_OAUTH_ENABLED: "1" })).toBe(false);
    expect(isGoogleOAuthEnabled({ VITE_GOOGLE_OAUTH_ENABLED: true })).toBe(false);
  });
});
