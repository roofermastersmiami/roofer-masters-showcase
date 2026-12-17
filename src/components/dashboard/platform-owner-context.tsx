import { createContext, useContext } from "react";

/**
 * Stage BV: whether the signed-in company is the platform company
 * (slug 'roofer-masters'). CrmShell resolves it from the signed-in
 * company's slug (the same check that gates the Website settings nav
 * entry, Stage BM) and provides it to the dashboard sections.
 *
 * The shared pricing catalog (roof_cost_catalog, instant_roof_rates)
 * is platform reference data: migration 0127 gates its writes to
 * platform-company admins in the database. Editors for that data use
 * this context to hide their write affordances for every other
 * company while keeping the read views working. The default is
 * false — fail closed — so an editor rendered outside the shell
 * never offers a write the database would refuse.
 */
export const PlatformOwnerContext = createContext<boolean>(false);

export function usePlatformOwner(): boolean {
  return useContext(PlatformOwnerContext);
}
