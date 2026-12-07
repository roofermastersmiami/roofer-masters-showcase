import { describe, expect, it } from "vitest";
import { chatLeadsAwaitingReply, countChatsAwaitingReply } from "@/lib/chat-attention";

const leads = [
  { id: "chat-1", source: "chat" },
  { id: "chat-2", source: "chat" },
  { id: "chat-3", source: "chat" },
  { id: "form-1", source: "form" },
];

const msg = (lead_id: string, sender: string, created_at: string) => ({
  lead_id,
  sender,
  created_at,
});

describe("chatLeadsAwaitingReply", () => {
  it("flags a chat whose latest message is from the customer", () => {
    const awaiting = chatLeadsAwaitingReply(leads, [
      msg("chat-1", "customer", "2026-12-07T10:00:00Z"),
    ]);
    expect([...awaiting]).toEqual(["chat-1"]);
  });

  it("clears once the team has replied last", () => {
    const awaiting = chatLeadsAwaitingReply(leads, [
      msg("chat-1", "customer", "2026-12-07T10:00:00Z"),
      msg("chat-1", "owner", "2026-12-07T11:00:00Z"),
    ]);
    expect(awaiting.size).toBe(0);
  });

  it("flags again when the customer writes after a team reply", () => {
    const awaiting = chatLeadsAwaitingReply(leads, [
      msg("chat-1", "customer", "2026-12-07T10:00:00Z"),
      msg("chat-1", "owner", "2026-12-07T11:00:00Z"),
      msg("chat-1", "customer", "2026-12-07T12:00:00Z"),
    ]);
    expect([...awaiting]).toEqual(["chat-1"]);
  });

  it("decides by timestamp, not by row order", () => {
    const awaiting = chatLeadsAwaitingReply(leads, [
      msg("chat-1", "owner", "2026-12-07T11:00:00Z"),
      msg("chat-1", "customer", "2026-12-07T10:00:00Z"),
    ]);
    expect(awaiting.size).toBe(0);
  });

  it("ignores non-chat leads and chats with no messages", () => {
    const awaiting = chatLeadsAwaitingReply(leads, [
      msg("form-1", "customer", "2026-12-07T10:00:00Z"),
      msg("chat-2", "customer", "2026-12-07T09:00:00Z"),
    ]);
    expect([...awaiting]).toEqual(["chat-2"]);
    expect(
      countChatsAwaitingReply(leads, [msg("chat-2", "customer", "2026-12-07T09:00:00Z")]),
    ).toBe(1);
  });

  it("counts several waiting chats at once", () => {
    const messages = [
      msg("chat-1", "customer", "2026-12-07T10:00:00Z"),
      msg("chat-2", "customer", "2026-12-07T10:05:00Z"),
      msg("chat-3", "owner", "2026-12-07T10:10:00Z"),
    ];
    expect(countChatsAwaitingReply(leads, messages)).toBe(2);
  });
});
