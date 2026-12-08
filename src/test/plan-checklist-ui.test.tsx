import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PlanChecklist } from "@/components/PlanChecklist";
import { planDefinition } from "@/lib/subscription";

afterEach(() => cleanup());

describe("plan checklist rendering (shared by pricing page and Plan & billing)", () => {
  it("Starter leads with its allowance and shows permitting as an upgrade item", () => {
    render(<PlanChecklist plan={planDefinition("starter")!} />);
    expect(screen.getByText(/3 measurements a month included/)).toBeTruthy();
    expect(screen.getByText(/\$15 per measurement after that/)).toBeTruthy();
    expect(screen.getByText(/Up to 2 team seats · 1 workspace/)).toBeTruthy();
    // Permitting is visibly NOT part of Starter — it is the reason to move up.
    expect(screen.getByText(/Permitting — 34 jurisdictions/)).toBeTruthy();
    expect(screen.queryByText(/Permitting for 34 jurisdictions — packets filled/)).toBeNull();
    // The Scale-only tools are named as an upgrade reason too.
    expect(
      screen.getByText(/PDF studio, supplier price watch & neighbor marketing \(Scale\)/),
    ).toBeTruthy();
  });

  it("Pro shows 8 included and permitting in the included list", () => {
    render(<PlanChecklist plan={planDefinition("pro")!} />);
    expect(screen.getByText(/8 measurements a month included/)).toBeTruthy();
    expect(screen.getByText(/Permitting for 34 jurisdictions/)).toBeTruthy();
    expect(screen.getByText(/Unlimited measurements \(Scale\)/)).toBeTruthy();
    // PDF studio, supplier price watch and neighbor marketing are Scale-only now.
    expect(
      screen.getByText(/PDF studio, supplier price watch & neighbor marketing \(Scale\)/),
    ).toBeTruthy();
    expect(screen.queryByText(/PDF studio — edit, fill & sign PDFs/)).toBeNull();
  });

  it("Scale shows unlimited measurements and leaves nothing out", () => {
    const { container } = render(<PlanChecklist plan={planDefinition("scale")!} />);
    expect(screen.getByText(/Unlimited measurements — no allowance/)).toBeTruthy();
    expect(screen.getByText(/Unlimited team seats · Multiple workspaces/)).toBeTruthy();
    expect(container.textContent).not.toContain("(Scale)");
    expect(container.textContent).not.toContain("(Pro)");
  });
});
