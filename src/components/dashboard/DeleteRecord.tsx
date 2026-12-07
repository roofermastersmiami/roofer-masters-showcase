import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { deleteLead, deleteProperty } from "@/lib/record-delete.functions";
import { formatMeasurementAddress } from "@/lib/roof-address-display";

/** Confirmation dialog shared by the lead and property delete actions. */
function ConfirmDelete({
  open,
  title,
  children,
  confirmLabel,
  run,
  onClose,
  onDeleted,
  success,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  run: () => Promise<unknown>;
  onClose: () => void;
  onDeleted?: () => void;
  success: string;
}) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const close = () => {
    if (pending) return;
    setError("");
    onClose();
  };
  async function confirm() {
    setPending(true);
    setError("");
    try {
      await run();
      // Everything that lists or links this record re-reads it.
      await qc.invalidateQueries();
      toast.success(success);
      onClose();
      onDeleted?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete this record");
    } finally {
      setPending(false);
    }
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{children}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={pending} onClick={close}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={pending} onClick={() => void confirm()}>
            <Trash2 /> {pending ? "Deleting…" : confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteLeadDialog({
  lead,
  onClose,
  onDeleted,
}: {
  lead: { id: string; name: string } | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const remove = useServerFn(deleteLead);
  return (
    <ConfirmDelete
      open={!!lead}
      title="Delete this lead?"
      confirmLabel="Delete lead"
      success="Lead deleted"
      run={() => remove({ data: { id: lead?.id ?? "" } })}
      onClose={onClose}
      {...(onDeleted ? { onDeleted } : {})}
    >
      This permanently removes the lead for {lead?.name ?? "this person"}, together with its chat
      messages, booked appointments and client portal links. The customer record is kept. A lead
      that has projects, proposals, estimates or invoices cannot be deleted. This cannot be undone.
    </ConfirmDelete>
  );
}

export function DeletePropertyDialog({
  property,
  onClose,
  onDeleted,
}: {
  property: { id: string; label: string; address: string } | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const remove = useServerFn(deleteProperty);
  return (
    <ConfirmDelete
      open={!!property}
      title="Delete this property?"
      confirmLabel="Delete property"
      success="Property deleted"
      run={() => remove({ data: { id: property?.id ?? "" } })}
      onClose={onClose}
      {...(onDeleted ? { onDeleted } : {})}
    >
      This permanently removes the property {property?.label ?? ""} at{" "}
      {property?.address ? formatMeasurementAddress(property.address) : "this address"}. The
      customer is kept. A property that has roof reports, drawings, projects, estimates, proposals
      or invoices cannot be deleted until those are removed or reassigned. This cannot be undone.
    </ConfirmDelete>
  );
}
