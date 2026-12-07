/**
 * Which website-chat conversations are waiting on the business.
 *
 * A chat lead needs attention when the customer's message is the latest
 * one in its thread — nobody on the team has replied since. The
 * automated greeting in the chat widget is rendered client-side only
 * and is never stored as a lead message, so it can never clear this
 * flag: only a real team reply (sender "owner") does.
 */

export type AttentionLead = { id: string; source: string };
export type AttentionMessage = { lead_id: string; sender: string; created_at: string };

export function chatLeadsAwaitingReply(
  leads: AttentionLead[],
  messages: AttentionMessage[],
): Set<string> {
  const chatIds = new Set(leads.filter((l) => l.source === "chat").map((l) => l.id));
  const latest = new Map<string, AttentionMessage>();
  for (const message of messages) {
    if (!chatIds.has(message.lead_id)) continue;
    const current = latest.get(message.lead_id);
    if (!current || message.created_at > current.created_at) {
      latest.set(message.lead_id, message);
    }
  }
  const awaiting = new Set<string>();
  for (const [leadId, message] of latest) {
    if (message.sender === "customer") awaiting.add(leadId);
  }
  return awaiting;
}

export function countChatsAwaitingReply(
  leads: AttentionLead[],
  messages: AttentionMessage[],
): number {
  return chatLeadsAwaitingReply(leads, messages).size;
}
