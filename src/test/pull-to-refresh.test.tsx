import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PullToRefresh } from "@/components/dashboard/PullToRefresh";

afterEach(() => {
  cleanup();
});

function renderPtr(onRefresh: () => Promise<void> | void) {
  const utils = render(
    <PullToRefresh onRefresh={onRefresh}>
      <p>Dashboard content</p>
    </PullToRefresh>,
  );
  const surface = utils.container.firstElementChild as HTMLElement;
  return { ...utils, surface };
}

function pull(surface: HTMLElement, rawTravelPx: number) {
  fireEvent.touchStart(surface, { touches: [{ clientX: 100, clientY: 100 }] });
  fireEvent.touchMove(surface, { touches: [{ clientX: 100, clientY: 100 + rawTravelPx }] });
}

describe("PullToRefresh", () => {
  it("shows the pull hint, then the release prompt once past the threshold", () => {
    const { surface } = renderPtr(vi.fn());
    pull(surface, 40); // 40 raw px * 0.5 resistance = 20px — below the 70px threshold
    expect(screen.getByText("Pull to refresh")).toBeTruthy();
    fireEvent.touchMove(surface, { touches: [{ clientX: 100, clientY: 100 + 200 }] });
    expect(screen.getByText("Release to refresh")).toBeTruthy();
    fireEvent.touchEnd(surface);
  });

  it("runs the refresh once when released past the threshold", async () => {
    // A ref object, not a bare `let`: tsc narrows the closure-assigned
    // `let` to `never` at the call site below, so the settle callback
    // lives on a property instead.
    const settleRef: { fn: (() => void) | null } = { fn: null };
    const onRefresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settleRef.fn = resolve;
        }),
    );
    const { surface } = renderPtr(onRefresh);
    pull(surface, 200);
    fireEvent.touchEnd(surface);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Refreshing…")).toBeTruthy();
    settleRef.fn?.();
    await waitFor(() => expect(screen.queryByText("Refreshing…")).toBeNull());
  });

  it("does not refresh when released below the threshold", () => {
    const onRefresh = vi.fn();
    const { surface } = renderPtr(onRefresh);
    pull(surface, 60); // 30 resisted px — short of the threshold
    fireEvent.touchEnd(surface);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(screen.queryByText("Pull to refresh")).toBeNull();
  });

  it("ignores horizontal-dominant gestures", () => {
    const onRefresh = vi.fn();
    const { surface } = renderPtr(onRefresh);
    fireEvent.touchStart(surface, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(surface, { touches: [{ clientX: 260, clientY: 130 }] });
    expect(screen.queryByText("Pull to refresh")).toBeNull();
    fireEvent.touchEnd(surface);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("ignores touches that start inside a dialog", () => {
    const onRefresh = vi.fn();
    const utils = render(
      <PullToRefresh onRefresh={onRefresh}>
        <div role="dialog">
          <p>Editor dialog</p>
        </div>
      </PullToRefresh>,
    );
    const dialog = screen.getByRole("dialog");
    fireEvent.touchStart(dialog, { touches: [{ clientX: 100, clientY: 100 }] });
    fireEvent.touchMove(dialog, { touches: [{ clientX: 100, clientY: 300 }] });
    expect(screen.queryByText("Pull to refresh")).toBeNull();
    fireEvent.touchEnd(dialog);
    expect(onRefresh).not.toHaveBeenCalled();
    utils.unmount();
  });

  it("disables the browser overscroll pull while mounted", () => {
    const before = document.documentElement.style.overscrollBehaviorY;
    const { unmount } = renderPtr(vi.fn());
    expect(document.documentElement.style.overscrollBehaviorY).toBe("none");
    unmount();
    expect(document.documentElement.style.overscrollBehaviorY).toBe(before);
  });
});
