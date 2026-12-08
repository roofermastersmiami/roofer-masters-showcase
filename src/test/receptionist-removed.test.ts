import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("AI receptionist removal", () => {
  it("the component file is deleted", () => {
    expect(existsSync(join(ROOT, "src/components/FreeAiReceptionist.tsx"))).toBe(false);
  });

  it("the public layout no longer mounts or imports it", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).not.toContain("FreeAiReceptionist");
    expect(root).not.toContain("RECEPTIONIST");
  });

  it("the CRM settings no longer advertise the dead feature", () => {
    const settings = read("src/components/dashboard/InstantEstimateSettings.tsx");
    expect(settings).not.toContain("AI receptionist");
    expect(settings).not.toContain("receptionist");
  });

  it("the upgraded chat widget is the one contact widget left in the public layout", () => {
    const root = read("src/routes/__root.tsx");
    expect(root).toContain("<ChatWidget />");
    expect(root).toContain("<MobileActionBar />");
  });
});
