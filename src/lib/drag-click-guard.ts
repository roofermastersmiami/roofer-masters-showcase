import { useRef } from "react";

/**
 * Guard for dnd-kit board cards (Pipeline, Jobs board). The
 * pointer-up that ends a drag also produces a click on the card under
 * the pointer, so without a guard every drop into a new stage
 * immediately opens the record that was just moved. The board marks
 * each drag end (and cancel); a card click inside the guard window is
 * the drop's click and is swallowed, while a genuine tap — which
 * never starts a drag — is far outside it.
 */
export function useDragClickGuard(windowMs = 300) {
  const lastDragEndAt = useRef(0);
  return {
    markDragEnd: () => {
      lastDragEndAt.current = Date.now();
    },
    shouldOpen: () => Date.now() - lastDragEndAt.current > windowMs,
  };
}
