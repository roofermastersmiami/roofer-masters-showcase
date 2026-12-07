import { ZodError } from "zod";

/**
 * A save/validation error a person can act on. Zod's `error.message` is
 * a JSON dump of every issue — pasting that into a toast shows the
 * roofer internal library jargon instead of the one field to fix. For a
 * ZodError, name the first issue and its field; anything else keeps its
 * own message.
 */
export function friendlyError(error: unknown, fallback: string): string {
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    if (!issue) return fallback;
    const field = issue.path.filter((part) => typeof part === "string").join(" ");
    return field ? `${field}: ${issue.message}` : issue.message;
  }
  return error instanceof Error ? error.message : fallback;
}
