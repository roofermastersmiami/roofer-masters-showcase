import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FileText, Mail, MessageSquare, Pencil, Phone, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PIPELINE_STAGES, PIPELINE_LABELS, stageOf } from "@/lib/crm-foundation";
import { fillUiText, pipelineLabel } from "@/lib/ui-language";
import { parseLeadContactField, type LeadContactField } from "@/lib/lead-schema";
import { ensureCustomerForLead } from "@/lib/customers.functions";
import { SERVICE_OPTIONS } from "@/lib/site";
import { cn } from "@/lib/utils";
import { useUiLanguage } from "./CrmContext";
import { useMoveStage } from "./foundation-data";
import { CustomerActivity } from "./CustomerActivity";
import { WhatsAppIcon } from "@/components/site/SocialIcons";
import { formatWhen, useUpdateLead, type Lead, type LeadContactPatch } from "./data";
import { DeleteLeadDialog } from "./DeleteRecord";
import { SourceBadge, StatusBadge } from "./StatusBadge";
import { instantInputSchema, qualifyRoofLead } from "@/lib/instant-estimate-schema";
import { ClientPortalShare } from "./ClientPortalShare";
import { formatMeasurementAddress, isSamePropertyAddress } from "@/lib/roof-address-display";

function waLink(phone: string) {
  let digits = phone.replace(/\D/g, "");
  if (digits.length === 10) digits = "1" + digits;
  return `https://wa.me/${digits}`;
}

export function LeadSheet({
  lead,
  onClose,
  onOpenChat,
  onOpenProposals,
}: {
  lead: Lead | null;
  onClose: () => void;
  onOpenChat?: (id: string) => void;
  onOpenProposals?: (id: string) => void;
}) {
  const { language, t } = useUiLanguage();
  const update = useUpdateLead();
  const move = useMoveStage();
  const qc = useQueryClient();
  const ensureCustomer = useServerFn(ensureCustomerForLead);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notes, setNotes] = useState("");
  const [savingField, setSavingField] = useState<LeadContactField | null>(null);
  const qualification = instantInputSchema.safeParse(lead?.qualification);

  // Contact fields save one at a time, in place. The lead is the
  // contact source of truth, so a successful save re-runs the customer
  // guarantee (the Jobs pattern): blank fields on the linked CRM
  // customer are completed from the lead, values the customer already
  // has are never overwritten. Best-effort — the lead save stands even
  // if the ensure hiccups; sync self-heals on the next ensure trigger.
  function saveContact(field: LeadContactField, value: string) {
    if (!lead) return;
    const vars: { id: string } & LeadContactPatch = { id: lead.id };
    vars[field] = value;
    setSavingField(field);
    update.mutate(vars, {
      onSuccess: async () => {
        toast.success(t("leadContactSaved"));
        try {
          await ensureCustomer({ data: { leadId: lead.id } });
          await qc.invalidateQueries({ queryKey: ["crm-customers"] });
        } catch {
          // The customer record is re-ensured on the next signing or
          // job event.
        }
      },
      onSettled: () => setSavingField(null),
    });
  }
  // Call / WhatsApp / Email share one row; its columns follow how many
  // actions this lead actually has, so a lone Email button is full
  // width instead of squeezed into a third of the row.
  const actionCount = lead ? (lead.phone ? 2 : 0) + (lead.email ? 1 : 0) : 0;

  useEffect(() => setNotes(lead?.notes ?? ""), [lead?.id, lead?.notes]);

  return (
    <Sheet open={!!lead} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        {lead && (
          <>
            <SheetHeader>
              <SheetTitle className="font-display text-2xl font-black">
                {/* Auto-created leads are named with the property
                    address itself; show it once, in its short form,
                    instead of the raw long spelling. The name itself
                    stays editable in place — renaming an address-only
                    lead to the customer is the completion flow. */}
                <EditableTitle
                  value={lead.name}
                  displayValue={
                    lead.address && isSamePropertyAddress(lead.name, lead.address)
                      ? formatMeasurementAddress(lead.address)
                      : lead.name
                  }
                  addLabel={t("leadAddName")}
                  editLabel={fillUiText(t("leadEditField"), { label: "Name" })}
                  saving={savingField === "name"}
                  onSave={saveContact}
                />
              </SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-2">
                <StatusBadge status={lead.status} /> <SourceBadge source={lead.source} />
                <span className="text-xs">{formatWhen(lead.created_at)}</span>
              </SheetDescription>
            </SheetHeader>

            {actionCount > 0 && (
              <div
                className={`mt-6 grid gap-2 ${actionCount === 1 ? "grid-cols-1" : actionCount === 2 ? "grid-cols-2" : "grid-cols-3"}`}
              >
                {lead.phone && (
                  <Button asChild variant="call" className="h-12 rounded-xl">
                    <a href={`tel:${lead.phone}`}>
                      <Phone /> Call
                    </a>
                  </Button>
                )}
                {lead.phone && (
                  <Button asChild variant="whatsapp" className="h-12 rounded-xl">
                    <a href={waLink(lead.phone)} target="_blank" rel="noopener noreferrer">
                      <WhatsAppIcon /> WhatsApp
                    </a>
                  </Button>
                )}
                {lead.email && (
                  <Button asChild variant="outline" className="h-12 rounded-xl">
                    <a href={`mailto:${lead.email}`}>
                      <Mail /> Email
                    </a>
                  </Button>
                )}
              </div>
            )}

            <dl className="mt-6 grid gap-3 rounded-2xl border border-border bg-muted/40 p-4 text-sm">
              <EditableRow
                label="Phone"
                field="phone"
                value={lead.phone}
                addLabel={t("leadAddPhone")}
                editLabel={fillUiText(t("leadEditField"), { label: "Phone" })}
                type="tel"
                maxLength={30}
                autoComplete="tel"
                saving={savingField === "phone"}
                onSave={saveContact}
              />
              <EditableRow
                label="Email"
                field="email"
                value={lead.email}
                addLabel={t("leadAddEmail")}
                editLabel={fillUiText(t("leadEditField"), { label: "Email" })}
                type="email"
                maxLength={255}
                autoComplete="email"
                saving={savingField === "email"}
                onSave={saveContact}
              />
              {/* When the lead's name IS the address, the title above
                  already shows it — don't print it a second time. */}
              {!(lead.address && isSamePropertyAddress(lead.name, lead.address)) && (
                <EditableRow
                  label="Address"
                  field="address"
                  value={lead.address}
                  displayValue={
                    lead.address ? formatMeasurementAddress(lead.address) : undefined
                  }
                  addLabel={t("leadAddAddress")}
                  editLabel={fillUiText(t("leadEditField"), { label: "Address" })}
                  maxLength={250}
                  autoComplete="street-address"
                  saving={savingField === "address"}
                  onSave={saveContact}
                />
              )}
              <EditableServiceRow
                value={lead.service}
                addLabel={t("leadAddService")}
                editLabel={fillUiText(t("leadEditField"), { label: "Service" })}
                noneLabel={t("leadServiceNone")}
                saving={savingField === "service"}
                onSave={saveContact}
              />
              <Row label="From page" value={lead.page} />
              {qualification.success && (
                <>
                  <Row
                    label="Qualification"
                    value={qualifyRoofLead(qualification.data).replaceAll("_", " ")}
                  />
                  <Row label="Roof area" value={`${qualification.data.sqft} sq ft`} />
                  <Row label="Timeline" value={qualification.data.timeline} />
                  <Row
                    label="Language"
                    value={qualification.data.language === "es" ? "Spanish" : "English"}
                  />
                </>
              )}
              <div>
                <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Message
                </dt>
                <dd className="mt-1 whitespace-pre-wrap text-foreground">{lead.message || "—"}</dd>
              </div>
            </dl>

            {lead.source === "chat" && onOpenChat && (
              <Button variant="outline" className="mt-4 w-full" onClick={() => onOpenChat(lead.id)}>
                <MessageSquare /> Open chat conversation
              </Button>
            )}
            {onOpenProposals && (
              <Button
                variant="navy"
                className="mt-4 w-full"
                onClick={() => onOpenProposals(lead.id)}
              >
                <FileText /> Roofing proposals
              </Button>
            )}

            <ClientPortalShare leadId={lead.id} email={lead.email} />

            <div className="mt-6 grid gap-2">
              <label className="text-sm font-bold text-foreground">Pipeline stage</label>
              <Select
                value={stageOf(lead)}
                onValueChange={(v) => {
                  const stage = PIPELINE_STAGES.find((s) => s === v);
                  if (stage)
                    move.mutate(
                      { id: lead.id, stage },
                      { onSuccess: () => toast.success(`Sales stage: ${PIPELINE_LABELS[stage]}`) },
                    );
                }}
              >
                <SelectTrigger className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PIPELINE_STAGES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {pipelineLabel(s, language)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="mt-6 grid gap-2">
              <label htmlFor="lead-notes" className="text-sm font-bold text-foreground">
                Private notes
              </label>
              <Textarea
                id="lead-notes"
                rows={5}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Estimate amount, roof details, follow-up date…"
              />
              <Button
                variant="navy"
                disabled={notes === (lead.notes ?? "") || update.isPending}
                onClick={() =>
                  update.mutate(
                    { id: lead.id, notes },
                    { onSuccess: () => toast.success("Notes saved") },
                  )
                }
              >
                Save notes
              </Button>
            </div>

            <CustomerActivity leadId={lead.id} />

            <Button
              variant="ghost"
              className="mt-8 w-full text-destructive hover:bg-destructive/10 hover:text-destructive"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 /> Delete lead
            </Button>
            <DeleteLeadDialog
              lead={confirmDelete ? lead : null}
              onClose={() => setConfirmDelete(false)}
              onDeleted={onClose}
            />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium text-foreground">{value || "—"}</dd>
    </div>
  );
}

/**
 * One-field inline edit session, shared by the contact editors below:
 * Enter saves, blur saves, Esc cancels. A value that fails the
 * creation-mirroring field rules (leadContactEditSchema) never saves —
 * Enter keeps the editor open and flags it, blur quietly reverts.
 */
function useInlineEdit(
  field: LeadContactField,
  value: string | null,
  onSave: (field: LeadContactField, value: string) => void,
) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const settled = useRef(false);

  function start() {
    settled.current = false;
    setInvalid(false);
    setDraft(value ?? "");
    setEditing(true);
  }

  function settle(next: string | null) {
    if (settled.current) return;
    settled.current = true;
    setEditing(false);
    if (next !== null) onSave(field, next);
  }

  function commit(viaEnter: boolean) {
    const trimmed = draft.trim();
    if (trimmed === (value ?? "").trim()) return settle(null);
    if (!parseLeadContactField(field, trimmed).success) {
      if (viaEnter) {
        setInvalid(true);
        return;
      }
      return settle(null);
    }
    settle(trimmed);
  }

  function keyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      commit(true);
    } else if (event.key === "Escape") {
      settle(null);
    }
  }

  return { editing, draft, setDraft, invalid, start, commit, keyDown };
}

function EditableRow({
  label,
  field,
  value,
  displayValue,
  addLabel,
  editLabel,
  type = "text",
  maxLength,
  autoComplete,
  saving,
  onSave,
}: {
  label: string;
  field: LeadContactField;
  value: string | null;
  displayValue?: string;
  addLabel: string;
  editLabel: string;
  type?: string;
  maxLength: number;
  autoComplete?: string;
  saving: boolean;
  onSave: (field: LeadContactField, value: string) => void;
}) {
  const edit = useInlineEdit(field, value, onSave);
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      {edit.editing ? (
        <dd className="min-w-0 flex-1">
          <Input
            autoFocus
            type={type}
            maxLength={maxLength}
            autoComplete={autoComplete}
            value={edit.draft}
            disabled={saving}
            aria-label={label}
            aria-invalid={edit.invalid || undefined}
            className={cn("h-8 text-right", edit.invalid && "border-destructive")}
            onChange={(event) => edit.setDraft(event.target.value)}
            onFocus={(event) => event.target.select()}
            onBlur={() => edit.commit(false)}
            onKeyDown={edit.keyDown}
          />
        </dd>
      ) : (
        <dd className="min-w-0 text-right font-medium text-foreground">
          <button
            type="button"
            onClick={edit.start}
            aria-label={editLabel}
            className="group -mr-1 inline-flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 hover:bg-background/70"
          >
            <span className={cn("truncate", !value && "font-normal text-muted-foreground")}>
              {value ? (displayValue ?? value) : addLabel}
            </span>
            <Pencil className="size-3.5 shrink-0 text-muted-foreground opacity-50 group-hover:opacity-100" />
          </button>
        </dd>
      )}
    </div>
  );
}

function EditableTitle({
  value,
  displayValue,
  addLabel,
  editLabel,
  saving,
  onSave,
}: {
  value: string;
  displayValue: string;
  addLabel: string;
  editLabel: string;
  saving: boolean;
  onSave: (field: LeadContactField, value: string) => void;
}) {
  const edit = useInlineEdit("name", value, onSave);
  if (edit.editing) {
    return (
      <Input
        autoFocus
        maxLength={100}
        autoComplete="name"
        value={edit.draft}
        disabled={saving}
        aria-label="Name"
        aria-invalid={edit.invalid || undefined}
        className={cn(
          "h-auto px-2 py-1 font-display text-2xl font-black",
          edit.invalid && "border-destructive",
        )}
        onChange={(event) => edit.setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={() => edit.commit(false)}
        onKeyDown={edit.keyDown}
      />
    );
  }
  return (
    <span className="inline-flex max-w-full items-start gap-2">
      <span className="min-w-0">{value ? displayValue : addLabel}</span>
      <button
        type="button"
        onClick={edit.start}
        aria-label={editLabel}
        className="group mt-1.5 shrink-0 rounded p-1 hover:bg-muted"
      >
        <Pencil className="size-4 text-muted-foreground opacity-50 group-hover:opacity-100" />
      </button>
    </span>
  );
}

const NO_SERVICE = "__no_service__";

/**
 * Service edits through the same option list AddLead offers (plus the
 * lead's current value when it came from somewhere else, so opening
 * the editor can never lose it). Picking an option saves immediately.
 */
function EditableServiceRow({
  value,
  addLabel,
  editLabel,
  noneLabel,
  saving,
  onSave,
}: {
  value: string | null;
  addLabel: string;
  editLabel: string;
  noneLabel: string;
  saving: boolean;
  onSave: (field: LeadContactField, value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const current = value ?? "";
  const options =
    current && !SERVICE_OPTIONS.includes(current)
      ? [current, ...SERVICE_OPTIONS]
      : SERVICE_OPTIONS;
  return (
    <div className="flex items-center justify-between gap-4">
      <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Service</dt>
      {editing ? (
        <dd className="min-w-0 flex-1">
          <Select
            open
            value={current || NO_SERVICE}
            onOpenChange={(open) => {
              if (!open) setEditing(false);
            }}
            onValueChange={(next) => {
              setEditing(false);
              const resolved = next === NO_SERVICE ? "" : next;
              if (resolved !== current) onSave("service", resolved);
            }}
          >
            <SelectTrigger className="h-8" disabled={saving} aria-label="Service">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_SERVICE}>{noneLabel}</SelectItem>
              {options.map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </dd>
      ) : (
        <dd className="min-w-0 text-right font-medium text-foreground">
          <button
            type="button"
            onClick={() => setEditing(true)}
            aria-label={editLabel}
            className="group -mr-1 inline-flex max-w-full items-center gap-1.5 rounded px-1 py-0.5 hover:bg-background/70"
          >
            <span className={cn("truncate", !current && "font-normal text-muted-foreground")}>
              {current || addLabel}
            </span>
            <Pencil className="size-3.5 shrink-0 text-muted-foreground opacity-50 group-hover:opacity-100" />
          </button>
        </dd>
      )}
    </div>
  );
}
