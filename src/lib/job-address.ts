/**
 * Which house a job is at (CRM audit #9). Jobs link to a property
 * (crm_properties) and to the lead that produced them, and both
 * records carry the address in whatever spelling it was stored in.
 * This resolves the one display line for job surfaces — the linked
 * property is the house of record, the lead address is the fallback —
 * through the canonical short-form picker every other surface uses,
 * so the board, the cards and the job detail all show
 * "18100 SW 139th Ct, Miami, FL 33177", never the long geocoder form,
 * and never a second spelling of the same house.
 */
import { pickDisplayAddress } from "./roof-address-display";

export function jobDisplayAddress(
  propertyAddress?: string | null,
  leadAddress?: string | null,
): string | null {
  const picked = pickDisplayAddress([propertyAddress, leadAddress]);
  return picked || null;
}
