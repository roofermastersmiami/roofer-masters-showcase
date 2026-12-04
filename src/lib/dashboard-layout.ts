/** Move `from` to the position of `to`; unknown ids leave the order untouched. */
export function moveItem<T>(order: readonly T[], from: T, to: T): T[] {
  const next = [...order];
  const fromIndex = next.indexOf(from);
  const toIndex = next.indexOf(to);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return next;
  next.splice(fromIndex, 1);
  next.splice(toIndex, 0, from);
  return next;
}

/** Step an item past its nearest visible neighbour, keeping hidden items in the order. */
export function moveVisibleBy<T>(
  order: readonly T[],
  hidden: readonly T[],
  id: T,
  offset: -1 | 1,
): T[] {
  const visible = order.filter((item) => !hidden.includes(item));
  const target = visible[visible.indexOf(id) + offset];
  if (!visible.includes(id) || target === undefined) return [...order];
  return moveItem(order, id, target);
}

/** Saved order restricted to known ids, de-duplicated, with new ids appended. */
export function restoreOrder<T extends string>(saved: unknown, allowed: readonly T[]): T[] {
  const kept: T[] = [];
  if (Array.isArray(saved))
    for (const item of saved)
      if (allowed.includes(item as T) && !kept.includes(item as T)) kept.push(item as T);
  return [...kept, ...allowed.filter((item) => !kept.includes(item))];
}

export const LEGACY_DASHBOARD_LAYOUT_KEY = "crm-dashboard-layout";
/** Each signed-in account keeps its own layout in the browser. */
export function dashboardLayoutKey(userId: string | null | undefined) {
  return userId ? `${LEGACY_DASHBOARD_LAYOUT_KEY}:${userId}` : LEGACY_DASHBOARD_LAYOUT_KEY;
}
