import { z } from "zod";
import { isSafeRoofMediaPath } from "./roof-media";

/**
 * Job photos that file themselves (CRM improvement #4).
 *
 * Photos have always lived on the job row itself: `roof_jobs.photos`
 * is a jsonb list and the files sit in the `roof-job-photos` storage
 * bucket under `${jobId}/${uuid}.${ext}`. This module is the one
 * place that knows the stored shape, so the job view — and later any
 * proposal or report surface — reads and files photos the same way.
 *
 * What "automatic" means here, honestly: a photo added to a job is
 * filed under that job (and through it, the job's house) with the
 * date it was taken, and its stage starts as a guess from the job's
 * own progress. Nothing in this module looks at the picture itself —
 * no image-content classification. The stage guess is one tap to fix.
 */

export const JOB_PHOTO_STAGES = [
  "tear_off",
  "underlayment",
  "installation",
  "finished",
  "other",
] as const;
export type JobPhotoStage = (typeof JOB_PHOTO_STAGES)[number];

export const JOB_PHOTO_STAGE_LABELS: Record<JobPhotoStage, string> = {
  tear_off: "Tear-off",
  underlayment: "Underlayment",
  installation: "Installation",
  finished: "Finished roof",
  other: "Other",
};

export type JobPhoto = {
  path: string;
  name: string;
  /** Stage of work the photo shows; "other" when nobody has said. */
  stage: JobPhotoStage;
  /**
   * ISO timestamp for when the photo was taken — the camera's EXIF
   * date when the file carries one, otherwise the moment it was
   * added. Null only for photos stored before dates were recorded.
   */
  captured_at: string | null;
};

const jobPhotoEntrySchema = z.object({
  path: z.string().min(1).max(300),
  name: z.string().max(200),
  stage: z.string().max(40).optional(),
  captured_at: z.string().max(40).optional().nullable(),
});

function isJobPhotoStage(value: string | undefined): value is JobPhotoStage {
  return JOB_PHOTO_STAGES.includes(value as JobPhotoStage);
}

/**
 * Storage path for a new photo on a job — the bucket's standing
 * convention, kept identical to what the job view has always used.
 */
export function jobPhotoStoragePath(jobId: string, extension: string): string {
  return `${jobId}/${crypto.randomUUID()}.${extension}`;
}

/**
 * Restore the stored jsonb list into typed photos. Legacy entries
 * (`{path, name}` only, or a bare path string) gain the honest
 * defaults: stage "other", no recorded date. Entries that are
 * malformed, unsafe, or filed under a different job's folder are
 * dropped — a job only ever shows photos stored under its own id,
 * which is what keeps one company's (or one job's) photos from
 * surfacing inside another job.
 */
export function parseJobPhotos(value: unknown, jobId?: string): JobPhoto[] {
  if (!Array.isArray(value)) return [];
  const photos: JobPhoto[] = [];
  for (const raw of value) {
    const entry = typeof raw === "string" ? { path: raw, name: raw.split("/").pop() ?? raw } : raw;
    const parsed = jobPhotoEntrySchema.safeParse(entry);
    if (!parsed.success) continue;
    const { path, name, stage, captured_at } = parsed.data;
    if (!isSafeRoofMediaPath(path)) continue;
    if (jobId && path.split("/")[0] !== jobId) continue;
    const captured =
      typeof captured_at === "string" && !Number.isNaN(Date.parse(captured_at))
        ? captured_at
        : null;
    photos.push({
      path,
      name,
      stage: isJobPhotoStage(stage) ? stage : "other",
      captured_at: captured,
    });
  }
  return photos;
}

/** Chronological by the date taken; undated photos keep their stored order, last. */
export function sortJobPhotos(photos: JobPhoto[]): JobPhoto[] {
  return photos
    .map((photo, index) => ({ photo, index }))
    .sort((a, b) => {
      const aTime = a.photo.captured_at ? Date.parse(a.photo.captured_at) : null;
      const bTime = b.photo.captured_at ? Date.parse(b.photo.captured_at) : null;
      if (aTime !== null && bTime !== null) return aTime - bTime || a.index - b.index;
      if (aTime !== null) return -1;
      if (bTime !== null) return 1;
      return a.index - b.index;
    })
    .map(({ photo }) => photo);
}

/** The consumer pull: this job's photos for one stage, in date order. */
export function jobPhotosForStage(photos: JobPhoto[], stage: JobPhotoStage): JobPhoto[] {
  return sortJobPhotos(photos.filter((photo) => photo.stage === stage));
}

/** Every stage in working order, each with its photos — the browse-by-stage view. */
export function groupJobPhotosByStage(
  photos: JobPhoto[],
): { stage: JobPhotoStage; label: string; photos: JobPhoto[] }[] {
  return JOB_PHOTO_STAGES.map((stage) => ({
    stage,
    label: JOB_PHOTO_STAGE_LABELS[stage],
    photos: jobPhotosForStage(photos, stage),
  }));
}

/**
 * Checklist milestones that say where a job has got to, latest
 * first, with the photo stage a photo taken now most likely shows.
 * Titles come from CHECKLIST in src/lib/crm-schema.ts.
 */
const MILESTONE_STAGES: [string, JobPhotoStage][] = [
  ["Site cleanup", "finished"],
  ["Final inspection", "finished"],
  ["Roof installation", "installation"],
  ["Dry-in inspection", "underlayment"],
  ["Tear-off complete", "tear_off"],
];

const checklistEntrySchema = z.object({ title: z.string(), done: z.boolean() });

/**
 * The stage a new photo on this job starts with, from what the CRM
 * already knows: a completed job's photos are the finished roof;
 * otherwise the furthest-done checklist milestone; a job under way
 * with nothing checked yet is at its first physical stage; a job
 * that hasn't started gets "other". Always a guess, always one tap
 * to change — the UI says so.
 */
export function defaultJobPhotoStage(job: { status: string; checklist: unknown }): JobPhotoStage {
  if (job.status === "completed") return "finished";
  const entries = Array.isArray(job.checklist)
    ? job.checklist.flatMap((item) => {
        const parsed = checklistEntrySchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
  const done = new Set(entries.filter((entry) => entry.done).map((entry) => entry.title));
  for (const [title, stage] of MILESTONE_STAGES) {
    if (done.has(title)) return stage;
  }
  return job.status === "in_progress" ? "tear_off" : "other";
}

/**
 * The date a JPEG says it was taken: EXIF DateTimeOriginal, falling
 * back to the file's DateTime. EXIF carries no timezone, so the
 * camera's wall-clock time is read as local time. Returns null for
 * anything that isn't a JPEG with a readable, sane EXIF date —
 * callers fall back to the upload date. Pure and total: malformed
 * input yields null, never a throw.
 */
export function exifDateFromJpeg(input: ArrayBuffer | Uint8Array): string | null {
  try {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    return parseExifDate(bytes);
  } catch {
    return null;
  }
}

/** Read a photo file's taken-date (JPEG EXIF), or null when it has none. */
export async function readPhotoCapturedAt(file: Blob): Promise<string | null> {
  try {
    return exifDateFromJpeg(await file.arrayBuffer());
  } catch {
    return null;
  }
}

function parseExifDate(bytes: Uint8Array): string | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) return null; // scan data / end of image
    const length = view.getUint16(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) return null;
    if (marker === 0xe1) {
      const start = offset + 4;
      // "Exif\0\0"
      if (
        length >= 8 &&
        bytes[start] === 0x45 &&
        bytes[start + 1] === 0x78 &&
        bytes[start + 2] === 0x69 &&
        bytes[start + 3] === 0x66 &&
        bytes[start + 4] === 0 &&
        bytes[start + 5] === 0
      ) {
        return readTiffDate(bytes, start + 6);
      }
    }
    offset += 2 + length;
  }
  return null;
}

function readTiffDate(bytes: Uint8Array, tiffStart: number): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (tiffStart + 8 > bytes.length) return null;
  const littleEndian =
    bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49
      ? true
      : bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d
        ? false
        : null;
  if (littleEndian === null) return null;
  const u16 = (at: number) => view.getUint16(at, littleEndian);
  const u32 = (at: number) => view.getUint32(at, littleEndian);
  if (u16(tiffStart + 2) !== 42) return null;
  const ifd0 = tiffStart + u32(tiffStart + 4);

  const readIfd = (at: number): Map<number, { type: number; count: number; valueAt: number }> => {
    const entries = new Map<number, { type: number; count: number; valueAt: number }>();
    if (at + 2 > bytes.length) return entries;
    const count = u16(at);
    for (let i = 0; i < count; i++) {
      const entryAt = at + 2 + i * 12;
      if (entryAt + 12 > bytes.length) break;
      entries.set(u16(entryAt), {
        type: u16(entryAt + 2),
        count: u32(entryAt + 4),
        valueAt: entryAt + 8,
      });
    }
    return entries;
  };
  const asciiValue = (entry: { type: number; count: number; valueAt: number }): string | null => {
    if (entry.type !== 2 || entry.count === 0) return null;
    const start = entry.count <= 4 ? entry.valueAt : tiffStart + u32(entry.valueAt);
    if (start < 0 || start + entry.count > bytes.length) return null;
    let text = "";
    for (let i = 0; i < entry.count; i++) {
      const code = bytes[start + i];
      if (code === 0) break;
      text += String.fromCharCode(code);
    }
    return text;
  };

  const ifd0Entries = readIfd(ifd0);
  const exifPointer = ifd0Entries.get(0x8769);
  if (exifPointer) {
    const original = readIfd(tiffStart + u32(exifPointer.valueAt)).get(0x9003);
    if (original) {
      const parsed = asciiValue(original);
      const date = parsed ? parseExifDateText(parsed) : null;
      if (date) return date;
    }
  }
  const fileDate = ifd0Entries.get(0x0132);
  if (fileDate) {
    const parsed = asciiValue(fileDate);
    return parsed ? parseExifDateText(parsed) : null;
  }
  return null;
}

function parseExifDateText(text: string): string | null {
  const match = /^(\d{4}):(\d{2}):(\d{2})[ ](\d{2}):(\d{2}):(\d{2})/.exec(text.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match.map(Number);
  if (
    year < 1990 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 60
  ) {
    return null;
  }
  const date = new Date(year, month - 1, day, hour, minute, second);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
