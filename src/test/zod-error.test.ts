import { describe, expect, it } from "vitest";
import { z } from "zod";
import { friendlyError } from "@/lib/zod-error";

describe("friendlyError", () => {
  it("names the first zod issue and its field instead of dumping JSON", () => {
    const schema = z.object({ amount: z.number().positive(), title: z.string().min(1) });
    let caught: unknown;
    try {
      schema.parse({ amount: -5, title: "" });
    } catch (e) {
      caught = e;
    }
    const message = friendlyError(caught, "Could not save");
    expect(message).toContain("amount");
    expect(message).not.toContain("[{");
    expect(message).not.toContain('"code"');
  });

  it("keeps a plain Error's own message", () => {
    expect(friendlyError(new Error("Network unreachable"), "fallback")).toBe("Network unreachable");
  });

  it("falls back for non-error values", () => {
    expect(friendlyError("weird", "fallback")).toBe("fallback");
    expect(friendlyError(undefined, "fallback")).toBe("fallback");
  });
});
