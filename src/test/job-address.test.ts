import { describe, expect, it } from "vitest";
import { jobDisplayAddress } from "@/lib/job-address";

describe("job display address (audit #9)", () => {
  it("shows the fullest stored spelling of the house, in canonical short form", () => {
    expect(
      jobDisplayAddress(
        "18100, Southwest 139th Court, Miami, Miami-Dade County",
        "18100 SW 139th Ct, Miami, FL 33177",
      ),
    ).toBe("18100 SW 139th Ct, Miami, FL 33177");
  });

  it("falls back to the lead address when the job has no property", () => {
    expect(jobDisplayAddress(null, "2602 W 71st Pl, Hialeah, FL 33016")).toBe(
      "2602 W 71st Pl, Hialeah, FL 33016",
    );
    expect(jobDisplayAddress(undefined, "2602 W 71st Pl, Hialeah, FL 33016")).toBe(
      "2602 W 71st Pl, Hialeah, FL 33016",
    );
  });

  it("returns null when neither record carries an address", () => {
    expect(jobDisplayAddress(null, null)).toBeNull();
    expect(jobDisplayAddress("", "  ")).toBeNull();
    expect(jobDisplayAddress(undefined, undefined)).toBeNull();
  });
});
