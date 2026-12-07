import { describe, expect, it } from "vitest";
import {
  JOB_PHOTO_STAGE_LABELS,
  defaultJobPhotoStage,
  exifDateFromJpeg,
  groupJobPhotosByStage,
  jobPhotoStoragePath,
  jobPhotosForStage,
  parseJobPhotos,
  sortJobPhotos,
  type JobPhoto,
} from "@/lib/job-photos";
import { isSafeRoofMediaPath } from "@/lib/roof-media";

const JOB_ID = "ef6676c7-e0e9-4350-865a-6499a14b140d";
const OTHER_JOB_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function photo(partial: Partial<JobPhoto>): JobPhoto {
  return {
    path: `${JOB_ID}/a.jpg`,
    name: "a.jpg",
    stage: "other",
    captured_at: null,
    ...partial,
  };
}

/** Build a minimal JPEG carrying one EXIF DateTimeOriginal, in either TIFF byte order. */
function jpegWithExif(dateText: string, littleEndian: boolean): Uint8Array {
  const tiff = new Uint8Array(64);
  const tv = new DataView(tiff.buffer);
  const u16 = (at: number, v: number) => tv.setUint16(at, v, littleEndian);
  const u32 = (at: number, v: number) => tv.setUint32(at, v, littleEndian);
  tiff[0] = littleEndian ? 0x49 : 0x4d;
  tiff[1] = littleEndian ? 0x49 : 0x4d;
  u16(2, 42);
  u32(4, 8); // IFD0 at 8
  u16(8, 1); // one entry
  u16(10, 0x8769); // ExifIFD pointer
  u16(12, 4); // LONG
  u32(14, 1);
  u32(18, 26); // ExifIFD at 26
  u16(26, 1);
  u16(28, 0x9003); // DateTimeOriginal
  u16(30, 2); // ASCII
  u32(32, dateText.length + 1);
  u32(36, 44); // string at 44
  for (let i = 0; i < dateText.length; i++) tiff[44 + i] = dateText.charCodeAt(i);
  tiff[44 + dateText.length] = 0;

  const app1Length = 2 + 6 + tiff.length;
  const jpeg = new Uint8Array(2 + 2 + app1Length);
  jpeg[0] = 0xff;
  jpeg[1] = 0xd8;
  jpeg[2] = 0xff;
  jpeg[3] = 0xe1;
  new DataView(jpeg.buffer).setUint16(4, app1Length);
  jpeg.set([0x45, 0x78, 0x69, 0x66, 0, 0], 6); // "Exif\0\0"
  jpeg.set(tiff, 12);
  return jpeg;
}

describe("parseJobPhotos", () => {
  it("files legacy {path, name} entries with the honest defaults", () => {
    const parsed = parseJobPhotos([{ path: `${JOB_ID}/old.jpg`, name: "old.jpg" }], JOB_ID);
    expect(parsed).toEqual([
      { path: `${JOB_ID}/old.jpg`, name: "old.jpg", stage: "other", captured_at: null },
    ]);
  });

  it("accepts a bare path string and names it by its file name", () => {
    const parsed = parseJobPhotos([`${JOB_ID}/drone.jpg`], JOB_ID);
    expect(parsed).toEqual([
      { path: `${JOB_ID}/drone.jpg`, name: "drone.jpg", stage: "other", captured_at: null },
    ]);
  });

  it("keeps a stored stage and captured date", () => {
    const parsed = parseJobPhotos(
      [
        {
          path: `${JOB_ID}/done.jpg`,
          name: "done.jpg",
          stage: "finished",
          captured_at: "2026-11-20T14:30:00.000Z",
        },
      ],
      JOB_ID,
    );
    expect(parsed[0]?.stage).toBe("finished");
    expect(parsed[0]?.captured_at).toBe("2026-11-20T14:30:00.000Z");
  });

  it("coerces an unknown stage to other and an unparseable date to null", () => {
    const parsed = parseJobPhotos(
      [{ path: `${JOB_ID}/x.jpg`, name: "x.jpg", stage: "drone", captured_at: "not a date" }],
      JOB_ID,
    );
    expect(parsed[0]?.stage).toBe("other");
    expect(parsed[0]?.captured_at).toBeNull();
  });

  it("drops malformed and traversal entries", () => {
    const parsed = parseJobPhotos(
      [
        { path: `${JOB_ID}/../secret.jpg`, name: "secret.jpg" },
        { name: "no-path.jpg" },
        "not a path at all",
        null,
        { path: `${JOB_ID}/good.jpg`, name: "good.jpg" },
      ],
      JOB_ID,
    );
    expect(parsed.map((p) => p.name)).toEqual(["good.jpg"]);
  });

  it("never surfaces another job's photos under this job (tenant isolation)", () => {
    const parsed = parseJobPhotos(
      [
        { path: `${OTHER_JOB_ID}/theirs.jpg`, name: "theirs.jpg" },
        { path: `${JOB_ID}/mine.jpg`, name: "mine.jpg" },
      ],
      JOB_ID,
    );
    expect(parsed.map((p) => p.name)).toEqual(["mine.jpg"]);
  });

  it("returns [] for non-array values", () => {
    expect(parseJobPhotos(null)).toEqual([]);
    expect(parseJobPhotos("nope")).toEqual([]);
    expect(parseJobPhotos(undefined, JOB_ID)).toEqual([]);
  });
});

describe("defaultJobPhotoStage", () => {
  const checklist = (doneTitles: string[]) =>
    [
      "Pre-job inspection",
      "Permit verified",
      "Materials delivered",
      "Tear-off complete",
      "Dry-in inspection",
      "Roof installation",
      "Final inspection",
      "Site cleanup",
    ].map((title) => ({ title, done: doneTitles.includes(title) }));

  it("calls a completed job's photos the finished roof", () => {
    expect(defaultJobPhotoStage({ status: "completed", checklist: checklist([]) })).toBe(
      "finished",
    );
  });

  it("follows the furthest-done checklist milestone", () => {
    expect(defaultJobPhotoStage({ status: "in_progress", checklist: checklist([]) })).toBe(
      "tear_off",
    );
    expect(
      defaultJobPhotoStage({ status: "in_progress", checklist: checklist(["Tear-off complete"]) }),
    ).toBe("tear_off");
    expect(
      defaultJobPhotoStage({
        status: "in_progress",
        checklist: checklist(["Tear-off complete", "Dry-in inspection"]),
      }),
    ).toBe("underlayment");
    expect(
      defaultJobPhotoStage({
        status: "in_progress",
        checklist: checklist(["Tear-off complete", "Dry-in inspection", "Roof installation"]),
      }),
    ).toBe("installation");
    expect(
      defaultJobPhotoStage({ status: "in_progress", checklist: checklist(["Final inspection"]) }),
    ).toBe("finished");
  });

  it("uses other before work starts, and tolerates a missing checklist", () => {
    expect(defaultJobPhotoStage({ status: "scheduled", checklist: checklist([]) })).toBe("other");
    expect(defaultJobPhotoStage({ status: "on_hold", checklist: null })).toBe("other");
    expect(defaultJobPhotoStage({ status: "in_progress", checklist: "junk" })).toBe("tear_off");
  });
});

describe("stage pulls for proposal and report surfaces", () => {
  const photos: JobPhoto[] = [
    photo({
      path: `${JOB_ID}/1.jpg`,
      name: "1.jpg",
      stage: "tear_off",
      captured_at: "2026-11-18T09:00:00.000Z",
    }),
    photo({
      path: `${JOB_ID}/2.jpg`,
      name: "2.jpg",
      stage: "finished",
      captured_at: "2026-11-21T09:00:00.000Z",
    }),
    photo({
      path: `${JOB_ID}/3.jpg`,
      name: "3.jpg",
      stage: "finished",
      captured_at: "2026-11-20T09:00:00.000Z",
    }),
    photo({ path: `${JOB_ID}/4.jpg`, name: "4.jpg", stage: "underlayment", captured_at: null }),
  ];

  it("returns exactly the finished-roof set, oldest first", () => {
    expect(jobPhotosForStage(photos, "finished").map((p) => p.name)).toEqual(["3.jpg", "2.jpg"]);
  });

  it("groups every stage in working order with labels", () => {
    const groups = groupJobPhotosByStage(photos);
    expect(groups.map((g) => g.stage)).toEqual([
      "tear_off",
      "underlayment",
      "installation",
      "finished",
      "other",
    ]);
    expect(groups.find((g) => g.stage === "finished")?.label).toBe(JOB_PHOTO_STAGE_LABELS.finished);
    expect(groups.find((g) => g.stage === "installation")?.photos).toEqual([]);
  });

  it("sorts undated photos last, keeping their stored order", () => {
    const sorted = sortJobPhotos([
      photo({ name: "undated-1", captured_at: null }),
      photo({ name: "dated", captured_at: "2026-11-19T09:00:00.000Z" }),
      photo({ name: "undated-2", captured_at: null }),
    ]);
    expect(sorted.map((p) => p.name)).toEqual(["dated", "undated-1", "undated-2"]);
  });
});

describe("jobPhotoStoragePath", () => {
  it("files under the job's own folder with a safe bucket path", () => {
    const path = jobPhotoStoragePath(JOB_ID, "jpeg");
    expect(path.startsWith(`${JOB_ID}/`)).toBe(true);
    expect(path.endsWith(".jpeg")).toBe(true);
    expect(isSafeRoofMediaPath(path)).toBe(true);
  });
});

describe("exifDateFromJpeg", () => {
  it("reads DateTimeOriginal from a little-endian EXIF block", () => {
    const parsed = exifDateFromJpeg(jpegWithExif("2026:11:20 09:15:30", true));
    expect(parsed).toBe(new Date(2026, 10, 20, 9, 15, 30).toISOString());
  });

  it("reads DateTimeOriginal from a big-endian EXIF block", () => {
    const parsed = exifDateFromJpeg(jpegWithExif("2025:06:01 17:45:05", false));
    expect(parsed).toBe(new Date(2025, 5, 1, 17, 45, 5).toISOString());
  });

  it("returns null for a JPEG without EXIF and for non-JPEG bytes", () => {
    expect(exifDateFromJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    expect(exifDateFromJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(exifDateFromJpeg(new Uint8Array([]))).toBeNull();
  });

  it("returns null for an EXIF block with a nonsense date", () => {
    expect(exifDateFromJpeg(jpegWithExif("0000:00:00 00:00:00", true))).toBeNull();
  });
});
