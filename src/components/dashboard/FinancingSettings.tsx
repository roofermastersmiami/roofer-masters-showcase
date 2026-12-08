import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getMyFinancingSettings, updateMyFinancingSettings } from "@/lib/financing.functions";
import { FINANCING_LENDER_NAME_MAX, FINANCING_TERMS_MAX } from "@/lib/financing";

/**
 * "Financing" — the display slot (WS7, migration 0117). The company
 * names its own lender and writes the terms it offers, in its own
 * words; proposals then carry one line with exactly that text. There
 * is no lender integration behind this and the CRM never computes or
 * suggests a rate or a monthly amount — if a figure appears on a
 * proposal, the company typed it here. Leaving either field blank
 * turns the line off completely: proposals render as before.
 */
export function FinancingSettings() {
  const qc = useQueryClient();
  const load = useServerFn(getMyFinancingSettings);
  const save = useServerFn(updateMyFinancingSettings);
  const query = useQuery({ queryKey: ["my-financing-settings"], queryFn: () => load() });
  const [lenderName, setLenderName] = useState("");
  const [termsText, setTermsText] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (query.data) {
      setLenderName(query.data.lenderName);
      setTermsText(query.data.termsText);
    }
  }, [query.data]);

  const configured = Boolean(lenderName.trim() && termsText.trim());

  async function onSave() {
    setSaving(true);
    try {
      await save({ data: { lenderName: lenderName.trim(), termsText: termsText.trim() } });
      await qc.invalidateQueries({ queryKey: ["my-financing-settings"] });
      toast.success(configured ? "Financing line saved" : "Financing line turned off");
    } catch {
      toast.error("Could not save financing settings");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-10">
      <h3 className="text-lg font-bold">Financing</h3>
      <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
        If your company offers financing through a lender, name the lender and write the terms in
        your own words. Your proposals will show one line — the lender's name and your terms,
        exactly as written. The CRM does not connect to any lender and never works out a rate or a
        monthly amount for you. Leave either field blank and no financing line appears anywhere.
      </p>
      {query.error ? (
        <p className="mt-4 text-destructive">Could not load financing settings.</p>
      ) : query.isLoading ? (
        <p className="mt-4">Loading…</p>
      ) : (
        <div className="mt-4 grid max-w-2xl gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="financing-lender">Lender name</Label>
            <Input
              id="financing-lender"
              value={lenderName}
              onChange={(e) => setLenderName(e.target.value)}
              maxLength={FINANCING_LENDER_NAME_MAX}
              placeholder="Your lender's name"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="financing-terms">Terms, in your words</Label>
            <Textarea
              id="financing-terms"
              value={termsText}
              onChange={(e) => setTermsText(e.target.value)}
              maxLength={FINANCING_TERMS_MAX}
              rows={3}
              placeholder="The terms your lender offers, written the way you want homeowners to read them"
            />
          </div>
          {configured && (
            <p className="rounded-lg border border-border bg-card p-3 text-sm">
              <span className="font-semibold">On your proposals:</span> Financing available through{" "}
              {lenderName.trim()}: {termsText.trim()}
            </p>
          )}
          <div>
            <Button onClick={() => void onSave()} disabled={saving}>
              {saving ? "Saving…" : "Save financing settings"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
