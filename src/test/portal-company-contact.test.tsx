import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CompanyCallButton, CompanyContactFooter } from "@/components/site/CompanyContact";
import { loadCompanyIdentity, type CompanyIdentityDb } from "@/lib/company-identity";

const ROOT = resolve(__dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const ACME_ID = "11111111-1111-4111-8111-111111111111";
const NO_PHONE_ID = "22222222-2222-4222-8222-222222222222";
const OPERATOR_ID = "33333333-3333-4333-8333-333333333333";

const ACME = { name: "Acme Roofing", phone: "(407) 555-0142" };
const OPERATOR_DETAILS = ["305-942-3093", "3059423093", "roofermasters@gmail.com"];

afterEach(cleanup);

describe("CompanyCallButton", () => {
  it("renders the portal company's own phone as the call target", () => {
    render(<CompanyCallButton company={ACME} />);
    const link = screen.getByRole("link", { name: /407.*555-0142/ });
    expect(link.getAttribute("href")).toBe("tel:4075550142");
    for (const detail of OPERATOR_DETAILS) expect(document.body.textContent).not.toContain(detail);
  });
  it("renders no call button when the company has no phone on file", () => {
    const { container } = render(
      <CompanyCallButton company={{ name: "Acme Roofing", phone: null }} />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("renders no call button when the company is unknown — no platform fallback", () => {
    const { container } = render(<CompanyCallButton company={null} />);
    expect(container.firstChild).toBeNull();
  });
  it("renders the operator's number only when it is the operator's own profile value", () => {
    render(<CompanyCallButton company={{ name: "Roofer Masters", phone: "305-942-3093" }} />);
    const link = screen.getByRole("link", { name: /305-942-3093/ });
    expect(link.getAttribute("href")).toBe("tel:3059423093");
  });
});

describe("CompanyContactFooter", () => {
  it("prints the company's name and its own phone, never the operator's email", () => {
    render(<CompanyContactFooter company={ACME} className="footer" />);
    expect(screen.getByText(/Acme Roofing/)).toBeTruthy();
    const link = screen.getByRole("link", { name: /407.*555-0142/ });
    expect(link.getAttribute("href")).toBe("tel:4075550142");
    for (const detail of OPERATOR_DETAILS) expect(document.body.textContent).not.toContain(detail);
  });
  it("prints the name alone when the company has no phone on file", () => {
    render(
      <CompanyContactFooter company={{ name: "Acme Roofing", phone: null }} className="footer" />,
    );
    expect(screen.getByText("Acme Roofing")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("renders nothing when the company is unknown", () => {
    const { container } = render(<CompanyContactFooter company={null} className="footer" />);
    expect(container.firstChild).toBeNull();
  });
});

/** A fake identity db over three companies' own rows. */
function fakeIdentityDb(): CompanyIdentityDb {
  const companies: Record<string, { name: string }> = {
    [ACME_ID]: { name: "Acme Roofing" },
    [NO_PHONE_ID]: { name: "Bayou Roof Co" },
    [OPERATOR_ID]: { name: "Roofer Masters" },
  };
  const profiles: Record<string, { phone: string }> = {
    [ACME_ID]: { phone: "(407) 555-0142" },
    [OPERATOR_ID]: { phone: "305-942-3093" },
  };
  return {
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, value: string) => ({
          maybeSingle: async () => {
            if (table === "crm_companies") return { data: companies[value] ?? null, error: null };
            if (table === "crm_company_profiles")
              return { data: profiles[value] ?? null, error: null };
            return { data: null, error: new Error(`unexpected table ${table}`) };
          },
        }),
      }),
    }),
  } as CompanyIdentityDb;
}

describe("loadCompanyIdentity — the portal payload's phone source", () => {
  it("resolves the fixture company's own name and phone", async () => {
    await expect(loadCompanyIdentity(fakeIdentityDb(), ACME_ID)).resolves.toEqual({
      name: "Acme Roofing",
      phone: "(407) 555-0142",
    });
  });
  it("yields a null phone for a company with no profile phone — never a substitute", async () => {
    await expect(loadCompanyIdentity(fakeIdentityDb(), NO_PHONE_ID)).resolves.toEqual({
      name: "Bayou Roof Co",
      phone: null,
    });
  });
  it("returns the operator's number only from the operator's own rows", async () => {
    await expect(loadCompanyIdentity(fakeIdentityDb(), OPERATOR_ID)).resolves.toEqual({
      name: "Roofer Masters",
      phone: "305-942-3093",
    });
  });
});

describe("portal surfaces carry no baked-in operator contact details — source pins", () => {
  const routes = ["src/routes/client-portal.$token.tsx", "src/routes/job-portal.$token.tsx"];
  it.each(routes)("%s renders the company contact components", (route) => {
    const source = read(route);
    expect(source).toContain("CompanyCallButton");
    expect(source).toContain("CompanyContactFooter");
  });
  it.each(routes)("%s contains no hardcoded operator phone or email", (route) => {
    const source = read(route);
    for (const detail of OPERATOR_DETAILS) expect(source).not.toContain(detail);
    expect(source).not.toContain("mailto:");
  });
  const getters = ["src/lib/client-portal.functions.ts", "src/lib/homeowner-portal.functions.ts"];
  it.each(getters)("%s resolves the issuing company's identity into the payload", (file) => {
    expect(read(file)).toContain("loadCompanyIdentity");
  });
});
