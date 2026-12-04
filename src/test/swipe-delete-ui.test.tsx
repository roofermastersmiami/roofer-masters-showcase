import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SwipeToDelete } from "@/components/dashboard/SwipeToDelete";
import { DeletePropertyDialog } from "@/components/dashboard/DeleteRecord";

const deletePropertyMock = vi.fn(async (_input: { data: { id: string } }) => ({ id: "prop-1" }));
vi.mock("@/lib/record-delete.functions", () => ({
  deleteProperty: (input: { data: { id: string } }) => deletePropertyMock(input),
  deleteLead: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));

afterEach(() => {
  cleanup();
  deletePropertyMock.mockClear();
});

function swipe(target: Element, from: [number, number], to: [number, number]) {
  fireEvent.touchStart(target, { touches: [{ clientX: from[0], clientY: from[1] }] });
  fireEvent.touchEnd(target, { changedTouches: [{ clientX: to[0], clientY: to[1] }] });
}

function renderRow(onOpen = vi.fn(), onDelete = vi.fn()) {
  const view = render(
    <SwipeToDelete action={<button onClick={onDelete}>Delete lead Ana</button>}>
      <button onClick={onOpen}>Ana Perez</button>
    </SwipeToDelete>,
  );
  return { root: view.container.firstElementChild as HTMLElement, onOpen, onDelete };
}

describe("swipe left to reveal delete", () => {
  it("opens on a left swipe and closes on a right swipe", () => {
    const { root } = renderRow();
    expect(root.dataset["swipeOpen"]).toBe("false");
    swipe(root, [300, 100], [200, 104]);
    expect(root.dataset["swipeOpen"]).toBe("true");
    swipe(root, [200, 100], [300, 100]);
    expect(root.dataset["swipeOpen"]).toBe("false");
  });

  it("ignores vertical scrolling and short drags", () => {
    const { root } = renderRow();
    swipe(root, [300, 100], [230, 260]);
    swipe(root, [300, 100], [270, 100]);
    expect(root.dataset["swipeOpen"]).toBe("false");
  });

  it("opens the record on a normal tap, but a tap on an opened row only closes it", () => {
    const { root, onOpen } = renderRow();
    fireEvent.click(screen.getByText("Ana Perez"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    swipe(root, [300, 100], [200, 100]);
    fireEvent.click(screen.getByText("Ana Perez"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(root.dataset["swipeOpen"]).toBe("false");
  });

  it("does not delete by swiping; the revealed button must be pressed", () => {
    const { root, onDelete } = renderRow();
    swipe(root, [300, 100], [200, 100]);
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Delete lead Ana"));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});

describe("property delete confirmation", () => {
  const property = { id: "prop-1", label: "Primary property", address: "12 Palm Ave, Homestead" };
  function renderDialog(onClose = vi.fn()) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <DeletePropertyDialog property={property} onClose={onClose} />
      </QueryClientProvider>,
    );
    return onClose;
  }

  it("names the property and deletes nothing until confirmed", () => {
    renderDialog();
    expect(screen.getByText(/12 Palm Ave, Homestead/)).toBeTruthy();
    expect(deletePropertyMock).not.toHaveBeenCalled();
  });

  it("cancels without deleting", () => {
    const onClose = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(deletePropertyMock).not.toHaveBeenCalled();
  });

  it("deletes the confirmed property and closes", async () => {
    const onClose = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: /Delete property/ }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(deletePropertyMock).toHaveBeenCalledWith({ data: { id: "prop-1" } });
  });

  it("shows why a linked property was kept and stays open", async () => {
    deletePropertyMock.mockRejectedValueOnce(
      new Error(
        "This property still has 1 roof report. Remove or reassign those first — nothing was deleted.",
      ),
    );
    const onClose = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: /Delete property/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/still has 1 roof report/);
    expect(onClose).not.toHaveBeenCalled();
  });
});
