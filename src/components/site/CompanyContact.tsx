import { Phone } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * The issuing company's own contact details for customer-facing portal
 * pages (white-label sweep follow-up, Dec 2026): the header call button
 * and the footer contact line on the client and job portals render the
 * SUBSCRIBING company's phone — resolved server-side from that
 * company's own records (loadCompanyIdentity: crm_company_profiles)
 * into the portal payload. There is deliberately no fallback number:
 * a company with no phone on file gets no call button and no footer
 * phone, never the platform operator's number. There is also no
 * company email field in the schema, so no portal prints one.
 */
export interface CompanyContact {
  name: string;
  phone: string | null;
}

export function companyTelHref(phone: string): string {
  return `tel:${phone.replace(/[^+\d]/g, "")}`;
}

export function CompanyCallButton({ company }: { company: CompanyContact | null | undefined }) {
  if (!company?.phone) return null;
  return (
    <Button asChild variant="outline">
      <a href={companyTelHref(company.phone)}>
        <Phone /> {company.phone}
      </a>
    </Button>
  );
}

export function CompanyContactFooter({
  company,
  className,
}: {
  company: CompanyContact | null | undefined;
  className?: string;
}) {
  if (!company?.name && !company?.phone) return null;
  return (
    <footer className={className}>
      {company.name}
      {company.phone && (
        <>
          {company.name ? " · " : ""}
          <a href={companyTelHref(company.phone)} className="font-semibold text-primary">
            {company.phone}
          </a>
        </>
      )}
    </footer>
  );
}
