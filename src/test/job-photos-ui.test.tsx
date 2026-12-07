import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Jobs } from "@/components/dashboard/Jobs";
import { RolesContext } from "@/components/dashboard/RolesContext";
import type { Lead } from "@/components/dashboard/data";
import type { Job } from "@/components/dashboard/operations-data";

// CRM improvement #4: photos added to a job file themselves under the
// job (and its house), dated by when they were taken, with a stage
// that starts as a guess from the job's progress and is one tap to fix.

const JOB_ID = "ef6676c7-e0e9-4350-865a-6499a14b140d";

const jobRow = {
  budget_cents: 0,
  checklist: [
    { done: true, title: "Pre-job inspection" },
    { done: true, title: "Permit verified" },
    { done: true, title: "Materials delivered" },
    { done: true, title: "Tear-off complete" },
    { done: true, title: "Dry-in inspection" },
    { done: false, title: "Roof installation" },
    { done: false, title: "Final inspection" },
    { done: false, title: "Site cleanup" },
  ],
  company_id: "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1",
  crew: "",
  drawing_id: null,
  id: JOB_ID,
  inspection_at: null,
  lead_id: "9cd4c25c-2e5e-41d7-928c-0a39c0a047f5",
  material_order: null,
  notes: "",
  permit_status: "not_started",
  photos: [
    // Stored before stages and dates existed: honest defaults apply.
    { path: `${JOB_ID}/legacy.jpg`, name: "legacy.jpg" },
    {
      path: `${JOB_ID}/finished.jpg`,
      name: "finished.jpg",
      stage: "finished",
      captured_at: "2026-11-20T14:30:00.000Z",
    },
    // Filed under a different job's folder: must never surface here.
    { path: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/theirs.jpg", name: "theirs.jpg" },
  ],
  property_id: null,
  proposal_id: null,
  start_date: null,
  status: "in_progress",
  title: "TEST Job Photos Filing",
  created_at: "2026-12-05T02:48:00.000Z",
  assigned_user_ids: [],
  estimate_id: null,
} as unknown as Job;

const lead = {
  id: "9cd4c25c-2e5e-41d7-928c-0a39c0a047f5",
  name: "TEST Job Photos",
  email: "test@example.com",
  company_id: "b54b9973-66bc-4cc9-aa33-5020d6f8a7e1",
} as Lead;

const updates: { table: string; value: Record<string, unknown> }[] = [];
const uploads: { bucket: string; path: string }[] = [];

function thenableChain(table: string) {
  const result =
    table === "roof_jobs" ? { data: [jobRow], error: null } : { data: [], error: null };
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "in", "insert", "delete", "neq"]) {
    chain[method] = () => chain;
  }
  chain["update"] = (value: Record<string, unknown>) => {
    updates.push({ table, value });
    return chain;
  };
  chain["single"] = async () => result;
  chain["maybeSingle"] = async () => result;
  chain["then"] = (resolve: (value: unknown) => void) => resolve(result);
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => thenableChain(table),
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async () => ({
          data: { signedUrl: "https://example.com/photo.jpg" },
          error: null,
        }),
        upload: async (path: string) => {
          uploads.push({ bucket, path });
          return { error: null };
        },
        remove: async () => ({ error: null }),
      }),
    },
  },
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
  createMiddleware: () => ({ server: (fn: unknown) => fn }),
  getRequest: () => undefined,
  createServerFn: () => {
    const chain: Record<string, unknown> = {};
    chain["middleware"] = () => chain;
    chain["inputValidator"] = () => chain;
    chain["handler"] = (fn: unknown) => fn;
    return chain;
  },
}));

afterEach(() => {
  cleanup();
  updates.length = 0;
  uploads.length = 0;
  vi.restoreAllMocks();
});

async function openJobDetail() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = render(
    <QueryClientProvider client={qc}>
      <RolesContext.Provider value={["admin"]}>
        <Jobs leads={[lead]} />
      </RolesContext.Provider>
    </QueryClientProvider>,
  );
  const card = await screen.findByRole("button", { name: /TEST Job Photos Filing/ });
  fireEvent.click(card);
  await waitFor(() => expect(screen.getByText("Progress photos")).toBeTruthy());
  return rendered;
}

describe("job photos that file themselves", () => {
  it("shows stored photos with stage and date, and hides another job's photo", async () => {
    await openJobDetail();
    expect(screen.getByText("All (2)")).toBeTruthy();
    expect(screen.getByText("Finished roof (1)")).toBeTruthy();
    expect(screen.getByText("Other (1)")).toBeTruthy();
    expect(screen.getByText("Nov 20, 2026")).toBeTruthy();
    expect(screen.getByText("Date not recorded")).toBeTruthy();
    expect(screen.queryByText("theirs.jpg")).toBeNull();
    const legacyStage = screen.getByLabelText("Stage for legacy.jpg") as HTMLSelectElement;
    expect(legacyStage.value).toBe("other");
    const finishedStage = screen.getByLabelText("Stage for finished.jpg") as HTMLSelectElement;
    expect(finishedStage.value).toBe("finished");
  }, 60000);

  it("filters the grid by stage", async () => {
    await openJobDetail();
    fireEvent.click(screen.getByText("Finished roof (1)"));
    await waitFor(() => expect(screen.queryByText("legacy.jpg")).toBeNull());
    expect(screen.getByText("finished.jpg")).toBeTruthy();
  }, 60000);

  it("retags a photo in one change, writing the new stage to the job", async () => {
    await openJobDetail();
    fireEvent.change(screen.getByLabelText("Stage for legacy.jpg"), {
      target: { value: "tear_off" },
    });
    await waitFor(() => {
      const write = updates.find(
        (u) => u.table === "roof_jobs" && Array.isArray(u.value["photos"]),
      );
      expect(write).toBeTruthy();
      const photos = write!.value["photos"] as { name: string; stage: string }[];
      expect(photos.find((p) => p.name === "legacy.jpg")?.stage).toBe("tear_off");
      expect(photos.find((p) => p.name === "finished.jpg")?.stage).toBe("finished");
    });
  }, 60000);

  it("files a multi-photo upload under the job with the date taken and the defaulted stage", async () => {
    await openJobDetail();
    const input = document.querySelector(
      'input[type="file"][accept="image/jpeg,image/png,image/webp"]',
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.multiple).toBe(true);
    const before = Date.now();
    const files = [
      new File([new Uint8Array([1, 2, 3])], "crew-1.jpg", { type: "image/jpeg" }),
      new File([new Uint8Array([4, 5, 6])], "crew-2.jpg", { type: "image/jpeg" }),
    ];
    fireEvent.change(input, { target: { files } });
    await waitFor(() => {
      const write = updates.find(
        (u) => u.table === "roof_jobs" && Array.isArray(u.value["photos"]),
      );
      expect(write).toBeTruthy();
      const photos = write!.value["photos"] as {
        path: string;
        name: string;
        stage: string;
        captured_at: string;
      }[];
      const added = photos.filter((p) => p.name.startsWith("crew-"));
      expect(added).toHaveLength(2);
      // Filed under this job's own folder in the job-photos bucket…
      expect(uploads).toHaveLength(2);
      for (const entry of added) {
        expect(entry.path.startsWith(`${JOB_ID}/`)).toBe(true);
        expect(uploads.some((u) => u.bucket === "roof-job-photos" && u.path === entry.path)).toBe(
          true,
        );
        // …staged from the job's progress (dry-in done → underlayment)…
        expect(entry.stage).toBe("underlayment");
        // …and dated: no EXIF in these files, so the upload moment.
        const taken = Date.parse(entry.captured_at);
        expect(taken).toBeGreaterThanOrEqual(before - 5000);
        expect(taken).toBeLessThanOrEqual(Date.now() + 5000);
      }
    });
  }, 60000);
});
