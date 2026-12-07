import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Plus, HardHat, Save, Camera, Trash2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { CHECKLIST } from "@/lib/crm-schema";
import { JOB_STATUSES, JOB_STATUS_LABELS } from "@/lib/crm-foundation";
import { ensureCustomerForLead } from "@/lib/customers.functions";
import { ChangeOrders } from "./ChangeOrders";
import { JobsBoard } from "./JobsBoard";
import { ReviewRequest } from "./ReviewRequest";
import { NeighborMarketing } from "./NeighborMarketing";
import { MaterialOrder } from "./MaterialOrder";
import { HomeownerPortalShare } from "./HomeownerPortalShare";
import { jobsQuery, allSharesQuery, type Job } from "./operations-data";
import { propertiesQuery } from "./foundation-data";
import { jobDisplayAddress } from "@/lib/job-address";
import { isSamePropertyAddress } from "@/lib/roof-address-display";
import { proposalsQuery } from "./proposal-data";
import { SectionHeading, Choice, Field, CustomerSelect, Empty } from "./CrmControls";
import type { Lead } from "./data";
import { useRoles } from "./RolesContext";
import { seesMoney } from "@/lib/team-roles";
import {
  JOB_PHOTO_STAGES,
  JOB_PHOTO_STAGE_LABELS,
  defaultJobPhotoStage,
  groupJobPhotosByStage,
  jobPhotoStoragePath,
  jobPhotosForStage,
  parseJobPhotos,
  readPhotoCapturedAt,
  sortJobPhotos,
  type JobPhoto as JobPhotoEntry,
  type JobPhotoStage,
} from "@/lib/job-photos";
const statuses = JOB_STATUSES.map((value) => ({ value, label: JOB_STATUS_LABELS[value] }));
const permits = [
  { value: "not_started", label: "Not started" },
  { value: "submitted", label: "Submitted" },
  { value: "approved", label: "Approved" },
  { value: "not_required", label: "Not required" },
];
const checklistSchema = z.array(z.object({ title: z.string(), done: z.boolean() }));
export function Jobs({ leads }: { leads: Lead[] }) {
  const jobs = useQuery(jobsQuery);
  const properties = useQuery(propertiesQuery);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [view, setView] = useState<"board" | "cards">("board");
  const job = jobs.data?.find((j) => j.id === selected);
  const visible = (jobs.data ?? []).filter((j) => filter === "all" || j.status === filter);
  // Which house each job is at: the linked property is the house of
  // record, the lead's address the fallback — one short-form line,
  // resolved the same way on the board, the cards and the detail.
  const addressFor = (j: Job): string | null =>
    jobDisplayAddress(
      j.property_id ? properties.data?.find((p) => p.id === j.property_id)?.address : undefined,
      leads.find((l) => l.id === j.lead_id)?.address,
    );
  return (
    <div>
      <SectionHeading
        title="Roofing jobs"
        action={
          <Button onClick={() => setAdding(true)}>
            <Plus /> New job
          </Button>
        }
      />
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="max-w-xs flex-1">
          <Choice
            label="Job status"
            value={filter}
            onChange={setFilter}
            options={[{ value: "all", label: "All jobs" }, ...statuses]}
          />
        </div>
        <div className="flex gap-1" role="group" aria-label="Jobs view">
          <Button
            type="button"
            variant={view === "board" ? "default" : "outline"}
            size="sm"
            aria-pressed={view === "board"}
            onClick={() => setView("board")}
          >
            Board
          </Button>
          <Button
            type="button"
            variant={view === "cards" ? "default" : "outline"}
            size="sm"
            aria-pressed={view === "cards"}
            onClick={() => setView("cards")}
          >
            Cards
          </Button>
        </div>
      </div>
      {jobs.error && <p className="text-destructive">Could not load jobs.</p>}
      {jobs.isLoading ? (
        <p>Loading jobs…</p>
      ) : !visible.length ? (
        <Empty>No jobs found.</Empty>
      ) : view === "board" ? (
        <JobsBoard
          jobs={visible}
          leads={leads}
          onOpen={(j) => setSelected(j.id)}
          addressForJob={addressFor}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((j) => {
            const list = checklistSchema.safeParse(j.checklist);
            const customer = leads.find((l) => l.id === j.lead_id)?.name ?? "Unassigned";
            const address = addressFor(j);
            return (
              <article key={j.id} className="rounded-lg border border-border bg-card p-5">
                <div className="flex items-center justify-between gap-3">
                  <HardHat className="size-5 text-primary" />
                  <span className="text-xs font-semibold text-muted-foreground">
                    {statuses.find((s) => s.value === j.status)?.label}
                  </span>
                </div>
                <h3 className="mt-3 break-words text-lg font-bold">{j.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{customer}</p>
                {address && !isSamePropertyAddress(customer, address) && (
                  <p className="mt-1 flex items-start gap-1 text-sm text-muted-foreground">
                    <MapPin className="mt-0.5 size-3.5 shrink-0" />
                    <span className="break-words">{address}</span>
                  </p>
                )}
                <dl className="mt-4 grid grid-cols-2 gap-2 text-xs">
                  <dt className="text-muted-foreground">Crew</dt>
                  <dd className="break-words text-right">{j.crew || "Unassigned"}</dd>
                  <dt className="text-muted-foreground">Start</dt>
                  <dd className="text-right">{j.start_date || "Not scheduled"}</dd>
                  <dt className="text-muted-foreground">Permit</dt>
                  <dd className="text-right">
                    {permits.find((p) => p.value === j.permit_status)?.label}
                  </dd>
                  <dt className="text-muted-foreground">Checklist</dt>
                  <dd className="text-right">
                    {list.success
                      ? `${list.data.filter((i) => i.done).length}/${list.data.length}`
                      : "0/0"}
                  </dd>
                </dl>
                <Button className="mt-5 w-full" variant="outline" onClick={() => setSelected(j.id)}>
                  Open job
                </Button>
              </article>
            );
          })}
        </div>
      )}
      {adding && (
        <NewJob
          leads={leads}
          onClose={() => setAdding(false)}
          onCreated={(id) => {
            setAdding(false);
            setSelected(id);
          }}
        />
      )}
      {job && (
        <JobDetail
          key={job.id}
          job={job}
          leads={leads}
          address={addressFor(job)}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}
function NewJob({
  leads,
  onClose,
  onCreated,
}: {
  leads: Lead[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const proposals = useQuery(proposalsQuery);
  const shares = useQuery(allSharesQuery);
  const qc = useQueryClient();
  const ensureCustomer = useServerFn(ensureCustomerForLead);
  const [title, setTitle] = useState("Roof installation");
  const [customer, setCustomer] = useState("");
  const [proposal, setProposal] = useState("none");
  const [busy, setBusy] = useState(false);
  const accepted = (proposals.data ?? []).filter(
    (p) =>
      !p.is_template &&
      p.lead_id === customer &&
      shares.data?.some((s) => s.proposal_id === p.id && !!s.signed_at),
  );
  async function submit() {
    setBusy(true);
    try {
      const selectedProposal = accepted.find((p) => p.id === proposal);
      // The job belongs to the same company as the customer it is created for.
      const companyId = leads.find((lead) => lead.id === customer)?.company_id;
      if (!companyId) throw new Error("Could not verify customer company");
      const { data, error } = await supabase
        .from("roof_jobs")
        .insert({
          title,
          company_id: companyId,
          lead_id: customer,
          proposal_id: selectedProposal?.id ?? null,
          property_id: selectedProposal?.property_id ?? null,
          drawing_id: selectedProposal?.drawing_id ?? null,
          budget_cents:
            selectedProposal?.amount == null ? 0 : Math.round(selectedProposal.amount * 100),
          checklist: CHECKLIST.map((title) => ({ title, done: false })),
        })
        .select("id")
        .single();
      if (error || !data) throw error;
      // A job means this lead is a customer: make sure the linked CRM
      // customer record exists and is complete. Best-effort — the job is
      // already created and customer sync self-heals on the next ensure.
      try {
        await ensureCustomer({ data: { leadId: customer } });
      } catch {
        // The job stands; the customer record is re-ensured on the next
        // signing or job event.
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["roof-jobs"] }),
        qc.invalidateQueries({ queryKey: ["crm-customers"] }),
      ]);
      toast.success("Job created");
      onCreated(data.id);
    } catch {
      toast.error("Could not create job");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create job</DialogTitle>
          <DialogDescription>
            Pick the customer, then set the status, crew, permit and dates.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Field label="Job title">
            <Input
              required
              maxLength={180}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <CustomerSelect
            leads={leads}
            value={customer}
            onChange={(v) => {
              setCustomer(v);
              setProposal("none");
            }}
          />
          <Choice
            label="Accepted proposal"
            value={proposal}
            onChange={(id) => {
              setProposal(id);
              const p = accepted.find((p) => p.id === id);
              if (p) setTitle(p.title);
            }}
            options={[
              { value: "none", label: "Create without proposal" },
              ...accepted.map((p) => ({ value: p.id, label: p.title })),
            ]}
          />
          <Button type="submit" disabled={busy || !customer}>
            <HardHat /> {busy ? "Creating…" : "Create job"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}
function JobDetail({
  job,
  leads,
  address,
  onClose,
}: {
  job: Job;
  leads: Lead[];
  address: string | null;
  onClose: () => void;
}) {
  const money = seesMoney(useRoles());
  const qc = useQueryClient();
  const [title, setTitle] = useState(job.title);
  const [status, setStatus] = useState(job.status);
  const [crew, setCrew] = useState(job.crew);
  const [permit, setPermit] = useState(job.permit_status);
  const [start, setStart] = useState(job.start_date ?? "");
  const [inspection, setInspection] = useState(
    job.inspection_at ? localDateTime(job.inspection_at) : "",
  );
  const [notes, setNotes] = useState(job.notes);
  const [busy, setBusy] = useState(false);
  const [stageFilter, setStageFilter] = useState<"all" | JobPhotoStage>("all");
  const list = checklistSchema.safeParse(job.checklist);
  const check = list.success ? list.data : [];
  const images = parseJobPhotos(job.photos, job.id);
  const photoGroups = groupJobPhotosByStage(images);
  const visibleImages =
    stageFilter === "all" ? sortJobPhotos(images) : jobPhotosForStage(images, stageFilter);
  async function patch(value: Database["public"]["Tables"]["roof_jobs"]["Update"]) {
    const { error } = await supabase.from("roof_jobs").update(value).eq("id", job.id);
    if (error) throw error;
    await qc.invalidateQueries({ queryKey: ["roof-jobs"] });
  }
  async function save() {
    setBusy(true);
    try {
      await patch({
        title,
        status,
        crew,
        permit_status: permit,
        start_date: start || null,
        inspection_at: inspection ? new Date(inspection).toISOString() : null,
        notes,
      });
      toast.success("Job updated");
    } catch {
      toast.error("Could not save job");
    } finally {
      setBusy(false);
    }
  }
  async function uploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList);
    if (!files.length) return;
    // Every photo in the batch starts with the stage the job's own
    // progress suggests; each one is dated by when it was taken
    // (the camera's EXIF date when the file carries one).
    const stage = defaultJobPhotoStage(job);
    const added: JobPhotoEntry[] = [];
    const uploadedPaths: string[] = [];
    let skipped = 0;
    setBusy(true);
    try {
      for (const file of files) {
        if (
          !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
          file.size > 10 * 1024 * 1024
        ) {
          skipped++;
          continue;
        }
        const path = jobPhotoStoragePath(job.id, file.type.split("/")[1]);
        const { error } = await supabase.storage.from("roof-job-photos").upload(path, file);
        if (error) {
          skipped++;
          continue;
        }
        uploadedPaths.push(path);
        const capturedAt = (await readPhotoCapturedAt(file)) ?? new Date().toISOString();
        added.push({ path, name: file.name, stage, captured_at: capturedAt });
      }
      if (added.length) {
        try {
          await patch({ photos: [...images, ...added] });
        } catch {
          await supabase.storage.from("roof-job-photos").remove(uploadedPaths);
          toast.error("Could not add photos");
          return;
        }
        toast.success(
          added.length === 1
            ? "Photo added and filed under this job"
            : `${added.length} photos added and filed under this job`,
        );
      }
      if (skipped) {
        toast.error(
          skipped === 1
            ? "One photo was skipped — JPG, PNG or WebP under 10 MB only"
            : `${skipped} photos were skipped — JPG, PNG or WebP under 10 MB only`,
        );
      }
    } finally {
      setBusy(false);
    }
  }
  async function retagPhoto(image: JobPhotoEntry, stage: JobPhotoStage) {
    setBusy(true);
    try {
      await patch({
        photos: images.map((photo) => (photo.path === image.path ? { ...photo, stage } : photo)),
      });
    } catch {
      toast.error("Could not change the photo's stage");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{job.title}</DialogTitle>
          <DialogDescription>
            {leads.find((l) => l.id === job.lead_id)?.name ?? "Job details"}
          </DialogDescription>
        </DialogHeader>
        {address &&
          !isSamePropertyAddress(leads.find((l) => l.id === job.lead_id)?.name ?? "", address) && (
            <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <MapPin className="size-4 shrink-0" />
              <span className="break-words">{address}</span>
            </p>
          )}
        <form
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="Job title">
            <Input required value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Choice label="Status" value={status} onChange={setStatus} options={statuses} />
          <Field label="Assigned crew">
            <Input value={crew} onChange={(e) => setCrew(e.target.value)} />
          </Field>
          <Choice label="Permit status" value={permit} onChange={setPermit} options={permits} />
          <Field label="Start date">
            <Input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
          </Field>
          <Field label="Inspection date & time">
            <Input
              type="datetime-local"
              value={inspection}
              onChange={(e) => setInspection(e.target.value)}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Job notes">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>
            <Save /> Save job
          </Button>
        </form>
        <section className="border-t border-border pt-5">
          <h3 className="mb-3 font-bold">Completion checklist</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {check.map((item, index) => (
              <label key={item.title} className="flex items-center gap-3 text-sm">
                <Checkbox
                  checked={item.done}
                  disabled={busy}
                  onCheckedChange={async (value) => {
                    setBusy(true);
                    try {
                      await patch({
                        checklist: check.map((c, i) =>
                          i === index ? { ...c, done: value === true } : c,
                        ),
                      });
                    } catch {
                      toast.error("Could not update checklist");
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
                {item.title}
              </label>
            ))}
          </div>
        </section>
        <ReviewRequest job={job} lead={leads.find((l) => l.id === job.lead_id)} />
        <NeighborMarketing job={job} leads={leads} />
        <section className="border-t border-border pt-5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-bold">Progress photos</h3>
            <Button asChild variant="outline" size="sm" disabled={busy}>
              <label className="cursor-pointer">
                <Camera /> Add photos
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="sr-only"
                  disabled={busy}
                  onChange={(e) => {
                    if (e.target.files?.length) void uploadFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            </Button>
          </div>
          <p className="mb-4 text-sm text-muted-foreground">
            Photos file themselves under this job and its house, dated by when they were taken. Each
            new photo&rsquo;s stage starts as a guess from the job&rsquo;s progress — change it
            under the photo any time.
          </p>
          {images.length > 0 && (
            <div className="mb-4 flex flex-wrap gap-1" role="group" aria-label="Photo stages">
              <Button
                type="button"
                size="sm"
                variant={stageFilter === "all" ? "secondary" : "ghost"}
                aria-pressed={stageFilter === "all"}
                onClick={() => setStageFilter("all")}
              >
                All ({images.length})
              </Button>
              {photoGroups
                .filter((group) => group.photos.length > 0)
                .map((group) => (
                  <Button
                    key={group.stage}
                    type="button"
                    size="sm"
                    variant={stageFilter === group.stage ? "secondary" : "ghost"}
                    aria-pressed={stageFilter === group.stage}
                    onClick={() => setStageFilter(group.stage)}
                  >
                    {group.label} ({group.photos.length})
                  </Button>
                ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {visibleImages.map((image) => (
              <div key={image.path} className="min-w-0">
                <JobPhoto path={image.path} name={image.name} />
                <div className="mt-1 space-y-1">
                  <p className="min-w-0 truncate text-xs text-muted-foreground">{image.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {image.captured_at ? formatPhotoDate(image.captured_at) : "Date not recorded"}
                  </p>
                  <div className="flex items-center gap-1">
                    <select
                      aria-label={`Stage for ${image.name}`}
                      className="min-w-0 flex-1 rounded-md border border-input bg-background px-1.5 py-1 text-xs"
                      value={image.stage}
                      disabled={busy}
                      onChange={(e) => void retagPhoto(image, e.target.value as JobPhotoStage)}
                    >
                      {JOB_PHOTO_STAGES.map((stage) => (
                        <option key={stage} value={stage}>
                          {JOB_PHOTO_STAGE_LABELS[stage]}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Remove photo"
                      aria-label="Remove photo"
                      disabled={busy}
                      onClick={async () => {
                        if (!confirm("Remove this photo?")) return;
                        setBusy(true);
                        try {
                          await patch({ photos: images.filter((p) => p.path !== image.path) });
                          await supabase.storage.from("roof-job-photos").remove([image.path]);
                        } catch {
                          toast.error("Could not remove photo");
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
          {!images.length && <p className="text-sm text-muted-foreground">No job photos yet.</p>}
          {images.length > 0 && !visibleImages.length && (
            <p className="text-sm text-muted-foreground">
              No photos tagged {JOB_PHOTO_STAGE_LABELS[stageFilter as JobPhotoStage]} yet.
            </p>
          )}
        </section>
        <MaterialOrder jobId={job.id} title={job.title} saved={job.material_order} />
        <HomeownerPortalShare jobId={job.id} />
        {money && (
          <ChangeOrders
            jobId={job.id}
            email={leads.find((l) => l.id === job.lead_id)?.email ?? ""}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
function JobPhoto({ path, name }: { path: string; name: string }) {
  const photo = useQuery({
    queryKey: ["job-photo", path],
    queryFn: async () => {
      const { data, error } = await supabase.storage
        .from("roof-job-photos")
        .createSignedUrl(path, 300);
      if (error) throw error;
      return data.signedUrl;
    },
    staleTime: 240000,
  });
  return photo.data ? (
    <a href={photo.data} target="_blank" rel="noreferrer">
      <img src={photo.data} alt={name} className="aspect-[4/3] w-full rounded-md object-cover" />
    </a>
  ) : (
    <div className="flex aspect-[4/3] items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">
      {photo.error ? "Photo unavailable" : "Loading…"}
    </div>
  );
}
function formatPhotoDate(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Date not recorded";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function localDateTime(iso: string) {
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
