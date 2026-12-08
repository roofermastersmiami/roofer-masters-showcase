import { Check, Ruler, Users, X } from "lucide-react";
import { formatMeasurementAllowance, type PlanDefinition } from "@/lib/subscription";

/**
 * The per-plan contents list rendered identically on the public pricing
 * cards and the in-CRM Plan & billing page, straight from PLAN_CATALOG in
 * src/lib/subscription.ts — the one definition both surfaces share.
 *
 * The allowance line leads, then seats/workspaces, then the included
 * checklist, then the headline items the plan leaves out (the visible
 * reasons to move up a tier).
 */
export function PlanChecklist({ plan }: { plan: PlanDefinition }) {
  return (
    <div>
      <p className="flex items-start gap-2 text-sm font-semibold text-foreground">
        <Ruler className="mt-0.5 size-4 shrink-0 text-primary" />
        {formatMeasurementAllowance(plan)}
      </p>
      <p className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
        <Users className="mt-0.5 size-4 shrink-0" />
        {plan.seatsLabel} · {plan.workspacesLabel}
      </p>
      <ul className="mt-4 space-y-2">
        {plan.includes.map((item) => (
          <li key={item} className="flex items-start gap-2 text-sm text-foreground">
            <Check className="mt-0.5 size-4 shrink-0 text-primary" />
            {item}
          </li>
        ))}
      </ul>
      {plan.notIncluded.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-border pt-3">
          {plan.notIncluded.map((item) => (
            <li key={item} className="flex items-start gap-2 text-sm text-muted-foreground">
              <X className="mt-0.5 size-4 shrink-0" />
              {item}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
