import { describe, expect, it } from "vitest";
import {
  PLATFORM_COMPANY_SLUG,
  canVoteOnSuggestion,
  sortSuggestions,
  toBoardRow,
  validateSuggestionInput,
  type SuggestionRow,
} from "@/lib/suggestions";

describe("validateSuggestionInput", () => {
  it("trims and accepts a well-formed suggestion", () => {
    expect(
      validateSuggestionInput({
        title: "  Add a customer map  ",
        body: "  Seeing every customer on one map would help route planning. ",
        kind: "feature",
      }),
    ).toEqual({
      title: "Add a customer map",
      body: "Seeing every customer on one map would help route planning.",
      kind: "feature",
    });
  });

  it("allows an empty body — a clear title can stand on its own", () => {
    expect(validateSuggestionInput({ title: "Dark mode", body: "", kind: "other" }).body).toBe("");
    expect(
      validateSuggestionInput({ title: "Dark mode", body: undefined, kind: "other" }).body,
    ).toBe("");
  });

  it("rejects a missing or tiny title", () => {
    expect(() => validateSuggestionInput({ title: "ab", body: "", kind: "feature" })).toThrow(
      /at least 3 characters/,
    );
    expect(() => validateSuggestionInput({ title: "   ", body: "", kind: "feature" })).toThrow();
    expect(() => validateSuggestionInput({ title: 42, body: "", kind: "feature" })).toThrow();
  });

  it("rejects over-long titles and bodies at the database limits", () => {
    expect(() =>
      validateSuggestionInput({ title: "x".repeat(161), body: "", kind: "feature" }),
    ).toThrow(/160 characters/);
    expect(() =>
      validateSuggestionInput({ title: "Fine title", body: "x".repeat(4001), kind: "feature" }),
    ).toThrow(/4000 characters/);
  });

  it("rejects an unknown kind", () => {
    expect(() =>
      validateSuggestionInput({ title: "Fine title", body: "", kind: "bug" as never }),
    ).toThrow(/kind of suggestion/);
  });
});

describe("canVoteOnSuggestion", () => {
  it("lets a user vote on another user's suggestion", () => {
    expect(canVoteOnSuggestion("user-b", { author_user_id: "user-a" })).toBe(true);
  });

  it("never lets a user vote on their own suggestion", () => {
    expect(canVoteOnSuggestion("user-a", { author_user_id: "user-a" })).toBe(false);
  });
});

describe("sortSuggestions", () => {
  const row = (id: string, voteCount: number, createdAt: string) => ({ id, voteCount, createdAt });

  it("orders by votes first — the demand ranking", () => {
    const sorted = sortSuggestions([
      row("a", 2, "2026-12-01T00:00:00Z"),
      row("b", 9, "2026-11-01T00:00:00Z"),
      row("c", 5, "2026-12-05T00:00:00Z"),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["b", "c", "a"]);
  });

  it("breaks vote ties by newest, then by id so the order is stable", () => {
    const sorted = sortSuggestions([
      row("b", 3, "2026-12-01T00:00:00Z"),
      row("a", 3, "2026-12-01T00:00:00Z"),
      row("c", 3, "2026-12-03T00:00:00Z"),
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["c", "a", "b"]);
  });

  it("does not mutate the input", () => {
    const input = [row("a", 1, "2026-12-01T00:00:00Z"), row("b", 2, "2026-12-01T00:00:00Z")];
    sortSuggestions(input);
    expect(input.map((r) => r.id)).toEqual(["a", "b"]);
  });
});

describe("toBoardRow", () => {
  const suggestion: SuggestionRow = {
    id: "s1",
    company_id: "company-a",
    author_user_id: "user-a",
    title: "Add a customer map",
    body: "Details",
    kind: "feature",
    status: "planned",
    created_at: "2026-12-07T00:00:00Z",
  };

  it("aggregates votes into a count and flags the viewer's own vote", () => {
    const board = toBoardRow({
      suggestion,
      companyName: "Acme Roofing",
      votes: [{ user_id: "user-b" }, { user_id: "user-c" }],
      viewerUserId: "user-b",
    });
    expect(board.voteCount).toBe(2);
    expect(board.viewerVoted).toBe(true);
    expect(board.viewerOwns).toBe(false);
    expect(board.companyName).toBe("Acme Roofing");
    expect(board.status).toBe("planned");
  });

  it("flags the author's own row so the UI can disable self-voting", () => {
    const board = toBoardRow({
      suggestion,
      companyName: "Acme Roofing",
      votes: [],
      viewerUserId: "user-a",
    });
    expect(board.viewerOwns).toBe(true);
    expect(board.viewerVoted).toBe(false);
    expect(board.voteCount).toBe(0);
  });
});

describe("platform reviewer identity", () => {
  it("is the Roofer Masters company — the platform operator", () => {
    expect(PLATFORM_COMPANY_SLUG).toBe("roofer-masters");
  });
});
