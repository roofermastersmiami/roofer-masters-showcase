import { missingSmtpConfig, sendSmtpMessage } from "@/lib/smtp.server";

/**
 * tenant-audit: reviewed — server-only new-chat-lead email alert. It
 * touches no tenant data and reads no database rows: the caller passes
 * the just-validated public chat fields, and the only side effect is
 * one email through the shared SMTP transport to the business's own
 * mailbox. SMTP secrets come from server env only and are never
 * returned to the caller.
 *
 * Email in this app is gated on the SMTP server secrets (SMTP_HOST,
 * SMTP_USER, SMTP_PASSWORD, EMAIL_FROM). When they are not set — the
 * current live configuration — this returns "not-configured" without
 * attempting a send, and the caller treats the in-CRM inbox indicator
 * as the working alert. When the secrets are set, the alert goes to
 * CHAT_ALERT_EMAIL when configured, otherwise to EMAIL_FROM (for
 * Roofer Masters that is the business Gmail mailbox itself).
 */

export type ChatLeadAlertOutcome = "sent" | "not-configured" | "failed";

export async function notifyNewChatLead(input: {
  name: string;
  phone: string | null;
  email: string | null;
  message: string;
}): Promise<ChatLeadAlertOutcome> {
  if (missingSmtpConfig().length) return "not-configured";
  const to = process.env["CHAT_ALERT_EMAIL"] || process.env["EMAIL_FROM"]!;
  const lines = [
    "A new lead just came in through the website chat.",
    "",
    `Name: ${input.name}`,
    `Phone: ${input.phone || "—"}`,
    `Email: ${input.email || "—"}`,
    "",
    "First message:",
    input.message,
    "",
    "Reply from the CRM: Customer messages inbox.",
  ];
  try {
    await sendSmtpMessage({
      to,
      subject: `New website chat lead: ${input.name}`,
      message: lines.join("\n"),
      attachments: [],
    });
    return "sent";
  } catch (error) {
    console.error("notifyNewChatLead failed", error);
    return "failed";
  }
}
