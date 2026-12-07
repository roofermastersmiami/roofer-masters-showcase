import { BUSINESS } from "@/lib/site";

/**
 * Scripted content for the website chat assistant. The automated
 * greeting is derived from the single source of truth in `@/lib/site`
 * (BUSINESS) so it can never drift from what the rest of the site
 * says. The quick answers are Fredy's approved Q&A set (Dec 7, 2026),
 * adapted to chat length with his standing copy rules applied: the
 * company is never described as licensed, and no "free" offer wording
 * is used ("no-obligation inspection and written estimate" carries
 * the same meaning). The assistant is deliberately scripted —
 * instant, accurate, and honest that it is automated; it never
 * invents prices, availability, or a human presence outside business
 * hours.
 */

export type ChatMessageLike = { sender: string };

/**
 * The automated greeting shows once a visitor has started a chat and no
 * team member has replied yet. It is rendered by the widget only (never
 * stored as a lead message), so it can never mask a customer who is
 * still waiting for a human reply in the CRM inbox.
 */
export function shouldShowAutoReply(messages: ChatMessageLike[]): boolean {
  return messages.length > 0 && messages.every((m) => m.sender === "customer");
}

export function buildChatAutoReply(firstName: string): string {
  const hours = BUSINESS.hours.map((h) => `${h.days}: ${h.time}`).join(" · ");
  const name = firstName.trim();
  return (
    `Thanks${name ? `, ${name}` : ""}! This is an automated greeting from ${BUSINESS.name} — ` +
    `your message is in our inbox. A member of our team replies during business hours (${hours}). ` +
    `Need us sooner? Tap Call Now or WhatsApp below, or keep typing here and we'll pick it up from your message.`
  );
}

export type ChatQuickAnswer = {
  id:
    | "pricing"
    | "repair-vs-replace"
    | "timeline"
    | "insurance"
    | "wood-rot"
    | "storm-leaks"
    | "roof-washing";
  label: string;
  answer: string;
};

/**
 * The capture call-to-action: the chat start form already collected
 * the visitor's name and phone, so the answers ask for the one thing
 * the flow may still be missing — the property address (plus what the
 * roof needs) — typed right here in the chat, where it lands in the
 * lead's message thread in the CRM.
 */
const ADDRESS_CTA =
  "To schedule, type your property address here in the chat along with the best phone number or email — our team replies during business hours.";

function buildQuickAnswers(): ChatQuickAnswer[] {
  return [
    {
      id: "pricing",
      label: "How much does a roof cost?",
      answer:
        "Every roof is different — the cost depends on size, pitch, and material (shingle, tile, metal, or flat), " +
        "so we never give a blind quote without seeing the roof. The first step is a no-obligation roof inspection, " +
        `and you get a detailed written estimate. ${ADDRESS_CTA}`,
    },
    {
      id: "repair-vs-replace",
      label: "Can you just patch my leak?",
      answer:
        "We handle both repairs and full replacements. If the problem is isolated, a repair may be all you need — " +
        "our estimator inspects the roof, takes photos, and gives you honest options for both the repair and a " +
        "replacement, so you can decide with the full picture. To get started, type your property address here in " +
        "the chat and tell us where it's leaking — our team replies during business hours.",
    },
    {
      id: "timeline",
      label: "How long does a new roof take?",
      answer:
        "Once permits are approved, most shingle or flat roofs take 1–3 days. Tile or metal typically " +
        "takes 3–7 days, depending on weather and city inspections.",
    },
    {
      id: "insurance",
      label: "Does a new roof lower my insurance?",
      answer:
        "It can. A new roof built to current Florida wind codes typically qualifies for wind mitigation " +
        "credits. After the final inspection passes, you can get an updated wind mitigation inspection and " +
        "send it to your insurance carrier to apply for those credits.",
    },
    {
      id: "wood-rot",
      label: "What if there's bad wood under the roof?",
      answer:
        "If we uncover rotted wood during tear-off, we take photos to show you and replace it using " +
        "transparent per-sheet pricing that's listed right in your agreement — no surprises.",
    },
    {
      id: "storm-leaks",
      label: "I have an active leak",
      answer:
        "If water is coming in right now, don't wait — type your property address and best phone number " +
        "here in the chat right away. Active leaks are prioritized for an inspection and tarping if " +
        "needed, so we can help stop further damage.",
    },
    {
      id: "roof-washing",
      label: "My roof was washed — does that mean it won't leak?",
      answer:
        "Washing only treats the surface — it doesn't renew what's underneath. The underlayment has a " +
        "lifespan and expires with age, and leaks start under the surface, so a clean-looking roof can " +
        "still be near the end of its underlayment's life. That's why an inspection looks at the roof's " +
        "real condition, not just its face.",
    },
  ];
}

export const CHAT_QUICK_ANSWERS: ChatQuickAnswer[] = buildQuickAnswers();

export function quickAnswer(id: ChatQuickAnswer["id"]): ChatQuickAnswer {
  const found = CHAT_QUICK_ANSWERS.find((q) => q.id === id);
  if (!found) throw new Error(`Unknown chat quick answer: ${id}`);
  return found;
}
