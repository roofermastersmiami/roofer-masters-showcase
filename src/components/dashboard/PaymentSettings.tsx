import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  getMyPaymentSettings,
  updateMyPaymentSettings,
} from "@/lib/payments/payment-settings.functions";
import { availableRails, railBlocker, type CompanyPaymentSettings } from "@/lib/payments/provider";

/**
 * "Getting paid" — the company's own payment providers (payment
 * layer, migration 0102). This is money the company COLLECTS from
 * its customers, kept strictly separate from the plan above (money
 * the company pays for the CRM — which isn't live and charges
 * nothing).
 *
 * Honesty rules, enforced by the payment layer itself rather than
 * this page: a rail is offered to customers only when it is switched
 * on here AND the provider behind it is actually connected. The
 * toggles record the company's choices; the status line under each
 * rail says plainly whether it is live for customers and, when it
 * isn't, why not. There is no fake "connect" button: connecting a
 * GoCardless account is a real account step, and until it exists the
 * page says so.
 */
export function PaymentSettings() {
  const qc = useQueryClient();
  const load = useServerFn(getMyPaymentSettings);
  const save = useServerFn(updateMyPaymentSettings);
  const query = useQuery({
    queryKey: ["my-payment-settings"],
    queryFn: () => load(),
  });
  const [draft, setDraft] = useState<CompanyPaymentSettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (query.data && draft === null) setDraft(query.data.settings);
  }, [query.data, draft]);

  if (query.isPending) return <p className="mt-10">Loading payment settings…</p>;
  if (query.error || !query.data || !draft)
    return (
      <p role="alert" className="mt-10 text-destructive">
        Payment settings could not be loaded. Reload to try again.
      </p>
    );

  const view = query.data;
  const liveConnections = {
    cardConnected: view.cardConnectedLive,
    achConnected: view.achConnectedLive,
  };
  const rails = availableRails(draft, liveConnections);
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.settings);

  async function onSave() {
    if (!draft) return;
    setSaving(true);
    try {
      await save({
        data: {
          card_enabled: draft.cardEnabled,
          ach_provider: draft.achProvider,
          ach_enabled: draft.achEnabled,
          tap_to_pay_enabled: draft.tapToPayEnabled,
        },
      });
      await qc.invalidateQueries({ queryKey: ["my-payment-settings"] });
      setDraft(null);
      toast.success("Payment settings saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save payment settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-12">
      <h3 className="text-lg font-semibold">Getting paid — your payment methods</h3>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        These are the ways YOUR customers pay YOU. Each connects to your own provider account and
        settles to your own bank — the CRM never holds your money or sees a card or bank number.
      </p>

      <div className="mt-5 grid max-w-4xl gap-3">
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Card payments — Stripe</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {railBlocker("card", draft, liveConnections) ??
                  "Live: customers can pay invoices by card."}
              </p>
            </div>
            <Switch
              aria-label="Card payments"
              checked={draft.cardEnabled}
              onCheckedChange={(checked) => setDraft({ ...draft, cardEnabled: checked })}
            />
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Bank payments (ACH) — GoCardless</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {railBlocker("ach", draft, liveConnections) ??
                  "Live: customers can pay invoices from their bank account."}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                A bank payment costs about $5 flat on a roof-sized invoice, versus a percentage on
                cards. Customers approve it on GoCardless's secure page.
              </p>
            </div>
            <Switch
              aria-label="Bank payments"
              checked={draft.achEnabled && draft.achProvider !== null}
              onCheckedChange={(checked) =>
                setDraft({
                  ...draft,
                  achProvider: checked ? "gocardless" : draft.achProvider,
                  achEnabled: checked,
                })
              }
            />
          </div>
        </div>

        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="font-semibold">Tap to pay on phones</p>
              <p className="mt-1 text-sm text-muted-foreground">
                {railBlocker("tap_to_pay", draft, liveConnections) ??
                  "On: your team can collect card payments by tapping the customer's card or phone on a crew phone (iPhone or Android) through Stripe Terminal."}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                The tap itself runs in the phone app through Stripe Terminal; this switch records
                that your company uses it, and tap payments are matched to their invoice here.
              </p>
            </div>
            <Switch
              aria-label="Tap to pay"
              checked={draft.tapToPayEnabled}
              onCheckedChange={(checked) => setDraft({ ...draft, tapToPayEnabled: checked })}
            />
          </div>
        </div>
      </div>

      <p className="mt-4 max-w-2xl text-sm text-muted-foreground">
        Live for your customers right now:{" "}
        {rails.length
          ? rails
              .map((rail) => (rail === "ach" ? "bank (ACH)" : rail.replaceAll("_", " ")))
              .join(", ")
          : "none"}
        .
      </p>
      <Button className="mt-4" disabled={!dirty || saving} onClick={() => void onSave()}>
        {saving ? "Saving…" : "Save payment settings"}
      </Button>
    </section>
  );
}
