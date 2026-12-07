import { describe, expect, it } from "vitest";
import {
  CHAT_QUICK_ANSWERS,
  buildChatAutoReply,
  quickAnswer,
  shouldShowAutoReply,
} from "@/lib/chat-assistant";
import { BUSINESS } from "@/lib/site";

const BANNED = [
  /licensed/i,
  /free\s+(estimate|inspection|quote)/i,
  /years of experience/i,
  /24\/7/,
];

describe("chat auto-reply", () => {
  it("fires only while the customer is still waiting for a first team reply", () => {
    expect(shouldShowAutoReply([])).toBe(false);
    expect(shouldShowAutoReply([{ sender: "customer" }])).toBe(true);
    expect(shouldShowAutoReply([{ sender: "customer" }, { sender: "customer" }])).toBe(true);
    expect(shouldShowAutoReply([{ sender: "customer" }, { sender: "owner" }])).toBe(false);
    expect(shouldShowAutoReply([{ sender: "owner" }])).toBe(false);
  });

  it("is honest that it is automated and names the business hours from site data", () => {
    const reply = buildChatAutoReply("Maria");
    expect(reply).toContain("Maria");
    expect(reply).toMatch(/automated greeting/i);
    expect(reply).toMatch(/replies during business hours/i);
    for (const h of BUSINESS.hours) {
      expect(reply).toContain(h.days);
      expect(reply).toContain(h.time);
    }
  });

  it("keeps the site's copy rules", () => {
    const reply = buildChatAutoReply("Maria");
    for (const pattern of BANNED) expect(reply).not.toMatch(pattern);
  });
});

describe("chat quick answers (Fredy's approved set)", () => {
  it("pricing: no blind quotes, no-obligation inspection, written estimate, address CTA", () => {
    const answer = quickAnswer("pricing").answer;
    expect(answer).toMatch(/size, pitch, and material/i);
    expect(answer).toMatch(/no-obligation roof inspection/i);
    expect(answer).toMatch(/detailed written estimate/i);
    expect(answer).toMatch(/type your property address here in the chat/i);
  });

  it("repair vs replacement: both handled, photos, honest options for both", () => {
    const answer = quickAnswer("repair-vs-replace").answer;
    expect(answer).toMatch(/both repairs and full replacements/i);
    expect(answer).toMatch(/takes photos/i);
    expect(answer).toMatch(/honest options for both/i);
  });

  it("timeline: permit-first, 1–3 days shingle/flat, 3–7 days tile/metal", () => {
    const answer = quickAnswer("timeline").answer;
    expect(answer).toMatch(/once permits are approved/i);
    expect(answer).toContain("1–3 days");
    expect(answer).toContain("3–7 days");
  });

  it("insurance: wind mitigation credits after the final inspection", () => {
    const answer = quickAnswer("insurance").answer;
    expect(answer).toMatch(/wind mitigation credits/i);
    expect(answer).toMatch(/after the final inspection passes/i);
    expect(answer).toMatch(/insurance carrier/i);
  });

  it("wood rot: photos shown, transparent per-sheet pricing in the agreement", () => {
    const answer = quickAnswer("wood-rot").answer;
    expect(answer).toMatch(/photos to show you/i);
    expect(answer).toMatch(/per-sheet pricing/i);
    expect(answer).toMatch(/in your agreement/i);
  });

  it("storm leaks: pushes straight to capture — address and phone right away, tarping", () => {
    const answer = quickAnswer("storm-leaks").answer;
    expect(answer).toMatch(/right away/i);
    expect(answer).toMatch(/property address and best phone number/i);
    expect(answer).toMatch(/prioritized/i);
    expect(answer).toMatch(/tarping/i);
  });

  it("roof washing: surface only, underlayment lifespan is what matters", () => {
    const answer = quickAnswer("roof-washing").answer;
    expect(answer).toMatch(/only treats the surface/i);
    expect(answer).toMatch(/underlayment has a lifespan/i);
    expect(answer).toMatch(/real condition, not just its face/i);
  });

  it("keeps the site's copy rules in every quick answer — no licensed claim, no free-offer wording", () => {
    for (const qa of CHAT_QUICK_ANSWERS) {
      for (const pattern of BANNED) {
        expect(qa.answer, `${qa.id} answer`).not.toMatch(pattern);
        expect(qa.label, `${qa.id} label`).not.toMatch(pattern);
      }
      expect(qa.answer, `${qa.id} answer`).not.toMatch(/\bfree\b/i);
      expect(qa.label, `${qa.id} label`).not.toMatch(/\bfree\b/i);
    }
  });

  it("covers exactly Fredy's seven approved topics, in his order", () => {
    expect(CHAT_QUICK_ANSWERS.map((q) => q.id)).toEqual([
      "pricing",
      "repair-vs-replace",
      "timeline",
      "insurance",
      "wood-rot",
      "storm-leaks",
      "roof-washing",
    ]);
  });
});
