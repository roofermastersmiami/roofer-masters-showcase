import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatWidget } from "@/components/site/ChatWidget";
import { BUSINESS } from "@/lib/site";

const LEAD_ID = "20000000-0000-4000-8000-000000000001";

const startChatMock = vi.fn(
  async (_input: {
    data: Record<string, unknown>;
  }): Promise<{ leadId: string; token: string }> => ({
    leadId: LEAD_ID,
    token: "test-token",
  }),
);
const getChatMessagesMock = vi.fn(
  async (_input: {
    data: Record<string, unknown>;
  }): Promise<{ id: string; sender: string; body: string; created_at: string }[]> => [
    {
      id: "m1",
      sender: "customer",
      body: "I need a new roof",
      created_at: new Date().toISOString(),
    },
  ],
);
const sendChatMessageMock = vi.fn(async (_input: { data: Record<string, unknown> }) => ({
  ok: true as const,
}));

vi.mock("@/lib/leads.functions", () => ({
  startChat: (input: { data: Record<string, unknown> }) => startChatMock(input),
  getChatMessages: (input: { data: Record<string, unknown> }) => getChatMessagesMock(input),
  sendChatMessage: (input: { data: Record<string, unknown> }) => sendChatMessageMock(input),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

beforeEach(() => {
  localStorage.clear();
  // jsdom does not implement Element.scrollTo, which the widget's
  // scroll-to-bottom effect calls.
  window.HTMLElement.prototype.scrollTo = vi.fn();
  startChatMock.mockClear();
  getChatMessagesMock.mockClear();
  sendChatMessageMock.mockClear();
});

afterEach(() => {
  cleanup();
});

async function startChat() {
  render(<ChatWidget />);
  fireEvent.click(screen.getByRole("button", { name: "Chat with us" }));
  fireEvent.change(screen.getByLabelText("Your name"), { target: { value: "Maria Lopez" } });
  fireEvent.change(screen.getByLabelText("Phone"), { target: { value: "305-555-1234" } });
  fireEvent.change(screen.getByLabelText("Your message"), {
    target: { value: "I need a new roof" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Start chat/ }));
  await waitFor(() => expect(startChatMock).toHaveBeenCalledTimes(1));
}

describe("ChatWidget upgrades", () => {
  it("fires the automated greeting the moment a chat starts", async () => {
    await startChat();
    expect(await screen.findByText("Automated greeting")).toBeTruthy();
    expect(screen.getByText(/This is an automated greeting from Roofer Masters/)).toBeTruthy();
    expect(screen.getByText(/Thanks, Maria!/)).toBeTruthy();
    expect(screen.getByText(/replies during business hours/)).toBeTruthy();
  });

  it("answers a tapped quick question instantly with Fredy's approved script", async () => {
    await startChat();
    fireEvent.click(screen.getByRole("button", { name: "How long does a new roof take?" }));
    expect(await screen.findByText("Quick answer")).toBeTruthy();
    expect(screen.getByText(/most shingle or flat roofs take 1–3 days/)).toBeTruthy();
    expect(screen.getByText(/Tile or metal typically takes 3–7 days/)).toBeTruthy();
    // Quick answers are scripted and local: nothing extra is sent to the server.
    expect(sendChatMessageMock).not.toHaveBeenCalled();
  });

  it("shows all seven of Fredy's quick-answer buttons", async () => {
    await startChat();
    for (const label of [
      "How much does a roof cost?",
      "Can you just patch my leak?",
      "How long does a new roof take?",
      "Does a new roof lower my insurance?",
      "What if there's bad wood under the roof?",
      "I have an active leak",
      "My roof was washed — does that mean it won't leak?",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  it("offers Call Now and WhatsApp as the talk-to-a-human paths", async () => {
    await startChat();
    const call = screen.getByRole("link", { name: /Call now/ });
    expect(call.getAttribute("href")).toBe("tel:+13059423093");
    const whatsapp = screen.getByRole("link", { name: /WhatsApp/ });
    expect(whatsapp.getAttribute("href")).toBe(BUSINESS.whatsappHref);
  });
});
