import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HousePhotoView,
  NAIP_AERIAL_SOURCE_LABEL,
  WorkspaceViewTabs,
  defaultWorkspaceView,
  type WorkspaceView,
} from "@/components/dashboard/HousePhotoView";
import { RoofMeasurements } from "@/components/dashboard/RoofMeasurements";
import { addressPinPosition, roofPreset, type RoofDrawing } from "@/lib/roof-geometry";
import { aerialGroundPlaneSizeFt, roofCoverFraming } from "@/lib/aerial-photo";
import type { RoofOrder } from "@/components/dashboard/roof-orders-data";
import type { Database } from "@/integrations/supabase/types";

const aerialFetchMock = vi.fn();
const signedUrlMock = vi.fn();
const downloadMock = vi.fn();
const uploadMock = vi.fn();
const scenePropsMock = vi.fn();

vi.mock("@tanstack/react-start", () => ({
  useServerFn: (fn: unknown) => fn,
}));

vi.mock("@/lib/report-aerial.functions", () => ({
  loadReportAerial: (input: unknown) => aerialFetchMock(input),
}));

vi.mock("@/lib/drawing-samples.functions", () => ({
  listDrawingSamples: vi.fn(async () => []),
  saveDrawingSample: vi.fn(async () => ({})),
  deleteDrawingSample: vi.fn(async () => ({ ok: true })),
}));

vi.mock("@/lib/roof-drawing.functions", () => ({
  saveRoofDrawing: vi.fn(async () => ({ id: "drawing-2", revision: 2 })),
}));

vi.mock("@/lib/roof-orders.functions", () => ({
  attachRoofOrderPdf: vi.fn(async () => ({})),
  claimReportRefresh: vi.fn(async () => ({ claimed: true })),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: (bucket: string) =>
        bucket === "roof-job-photos"
          ? { createSignedUrl: signedUrlMock }
          : { download: downloadMock, upload: uploadMock },
    },
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    })),
  },
}));

vi.mock("@/components/dashboard/foundation-data", () => ({
  propertiesQuery: { queryKey: ["properties"], queryFn: async () => [] },
  customersQuery: { queryKey: ["customers"], queryFn: async () => [] },
}));

vi.mock("@/components/dashboard/CrmContext", () => ({
  useCrm: () => ({ go: vi.fn() }),
}));

vi.mock("@/components/dashboard/AutomatedRoofReport", () => ({
  AutomatedRoofReport: () => null,
}));

vi.mock("@/components/dashboard/RoofScene", () => ({
  default: (props: { view: string }) => {
    scenePropsMock(props);
    return <div data-testid="roof-scene">scene-{props.view}</div>;
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const GEO = {
  addressLatitude: 25.9802,
  addressLongitude: -80.3995,
  originLatitude: 25.9802,
  originLongitude: -80.3995,
};

function drawingWithGeo(media: unknown = []): Database["public"]["Tables"]["roof_drawings"]["Row"] {
  const geometry: RoofDrawing = { ...roofPreset("gable"), geo_reference: GEO };
  return {
    id: "drawing-1",
    geometry:
      geometry as unknown as Database["public"]["Tables"]["roof_drawings"]["Row"]["geometry"],
    media: media as Database["public"]["Tables"]["roof_drawings"]["Row"]["media"],
  } as Database["public"]["Tables"]["roof_drawings"]["Row"];
}

const report = {
  id: "report-1",
  title: "Roof measurement report",
  property_id: "property-1",
  address: "3062 SW 189th Ave, Miramar, FL 33029",
  notes: "",
  status: "received",
  created_at: "2026-11-27T12:00:00.000Z",
  customer_phone: "",
  customer_email: "",
} as unknown as RoofOrder;

function renderWorkspace(initialDrawing: ReturnType<typeof drawingWithGeo>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <RoofMeasurements report={report} initialDrawing={initialDrawing} />
    </QueryClientProvider>,
  );
}

function tabOrder() {
  return screen
    .getAllByRole("button", { name: /^(House photo|3D House|2D Plan)$/ })
    .map((button) => button.textContent);
}

beforeEach(() => {
  aerialFetchMock.mockReset();
  signedUrlMock.mockReset();
  downloadMock.mockReset();
  uploadMock.mockReset();
  scenePropsMock.mockReset();
  downloadMock.mockResolvedValue({ data: null, error: new Error("not cached") });
  uploadMock.mockResolvedValue({ error: null });
  signedUrlMock.mockResolvedValue({
    data: { signedUrl: "https://signed.example/aerial.jpg" },
    error: null,
  });
  URL.createObjectURL = vi.fn(() => "blob:aerial-photo");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("WorkspaceViewTabs", () => {
  it("renders House photo, 3D House, 2D Plan in that order and reports picks", () => {
    const onChange = vi.fn();
    let view: WorkspaceView = "photo";
    const { rerender } = render(
      <WorkspaceViewTabs
        view={view}
        onChange={(next) => {
          onChange(next);
          view = next;
          rerender(<WorkspaceViewTabs view={view} onChange={onChange} />);
        }}
      />,
    );
    expect(tabOrder()).toEqual(["House photo", "3D House", "2D Plan"]);
    expect(screen.getByRole("button", { name: "House photo" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "2D Plan" }));
    expect(onChange).toHaveBeenCalledWith("plan");
    expect(screen.getByRole("button", { name: "2D Plan" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

describe("defaultWorkspaceView", () => {
  it("opens on the house photo unless no photo is available", () => {
    expect(defaultWorkspaceView("loading")).toBe("photo");
    expect(defaultWorkspaceView("ready")).toBe("photo");
    expect(defaultWorkspaceView("unavailable")).toBe("3d");
  });
});

describe("HousePhotoView", () => {
  it("shows the photo with its source caption", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: NAIP_AERIAL_SOURCE_LABEL }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    const img = screen.getByAltText("Aerial photo of this property") as HTMLImageElement;
    expect(img.src).toContain("blob:photo");
    expect(screen.getByText(/USDA National Agriculture Imagery Program \(NAIP\)/)).toBeTruthy();
  });

  it("shows an honest empty state when no photo is available", () => {
    render(
      <HousePhotoView
        photo={{ status: "unavailable" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    expect(screen.getByText(/No aerial photo available for this property/)).toBeTruthy();
    expect(screen.queryByAltText("Aerial photo of this property")).toBeNull();
  });

  it("zooms with the toolbar zoom signal and resets on fit", () => {
    const view = (zoomKey: number, fitKey: number, direction: "in" | "out" = "in") => (
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection={direction}
        zoomKey={zoomKey}
        fitKey={fitKey}
      />
    );
    const { rerender } = render(view(0, 0));
    const img = screen.getByAltText("Aerial photo of this property");
    expect(img.style.transform).toContain("scale(1)");
    rerender(view(1, 0));
    expect(img.style.transform).toContain("scale(1.3)");
    rerender(view(1, 1));
    expect(img.style.transform).toContain("scale(1)");
  });

  it("pins zoom controls to the photo pane, driving the same scale as the toolbar", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    const img = screen.getByAltText("Aerial photo of this property");
    const zoomOut = screen.getByRole("button", { name: "Zoom out on photo" }) as HTMLButtonElement;
    const zoomIn = screen.getByRole("button", { name: "Zoom in on photo" });
    // Fitted: nowhere to zoom out to; the controls sit on the pane.
    expect(zoomOut.disabled).toBe(true);
    expect(img.parentElement?.contains(zoomIn)).toBe(true);
    fireEvent.click(zoomIn);
    expect(img.style.transform).toContain("scale(1.3)");
    expect(zoomOut.disabled).toBe(false);
    fireEvent.click(zoomIn);
    expect(img.style.transform).toContain("scale(1.69");
    fireEvent.click(zoomOut);
    expect(img.style.transform).toContain("scale(1.3)");
    fireEvent.click(screen.getByRole("button", { name: "Fit photo" }));
    expect(img.style.transform).toContain("scale(1)");
    expect(img.style.transform).toContain("translate(0px, 0px)");
  });

  it("takes over the touch gesture at every scale, so a pinch never zooms the page", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    const img = screen.getByAltText("Aerial photo of this property");
    expect(img.parentElement?.style.touchAction).toBe("none");
  });

  it("pans with one finger while zoomed, and does nothing at fit scale", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    const img = screen.getByAltText("Aerial photo of this property");
    const pane = img.parentElement as HTMLElement;
    photoPointer(pane, "pointerdown", 7, { clientX: 100, clientY: 100 });
    photoPointer(pane, "pointermove", 7, { clientX: 140, clientY: 80 });
    expect(img.style.transform).toContain("translate(0px, 0px)");
    photoPointer(pane, "pointerup", 7, { clientX: 140, clientY: 80 });
    fireEvent.click(screen.getByRole("button", { name: "Zoom in on photo" }));
    photoPointer(pane, "pointerdown", 7, { clientX: 100, clientY: 100 });
    photoPointer(pane, "pointermove", 7, { clientX: 130, clientY: 80 });
    expect(img.style.transform).toBe("translate(30px, -20px) scale(1.3)");
    photoPointer(pane, "pointerup", 7, { clientX: 130, clientY: 80 });
  });

  it("zooms with a two-finger pinch, anchored at the fingers, then hands the pan to the remaining finger without a jump", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    const img = screen.getByAltText("Aerial photo of this property");
    const pane = img.parentElement as HTMLElement;
    photoPointer(pane, "pointerdown", 1, { clientX: 300, clientY: 300 });
    photoPointer(pane, "pointerdown", 2, { clientX: 400, clientY: 300 });
    // Fingers 100px apart spread to 200px: the scale doubles.
    photoPointer(pane, "pointermove", 2, { clientX: 500, clientY: 300 });
    expect(img.style.transform).toBe("translate(-300px, -300px) scale(2)");
    // Closing to 150px eases back to 1.5, still anchored.
    photoPointer(pane, "pointermove", 2, { clientX: 450, clientY: 300 });
    expect(img.style.transform).toBe("translate(-150px, -150px) scale(1.5)");
    // Lifting one finger hands the pan to the other where it rests:
    // a (10, -5) drag moves the photo by exactly (10, -5).
    photoPointer(pane, "pointerup", 2, { clientX: 450, clientY: 300 });
    photoPointer(pane, "pointermove", 1, { clientX: 310, clientY: 295 });
    expect(img.style.transform).toBe("translate(-140px, -155px) scale(1.5)");
    photoPointer(pane, "pointerup", 1, { clientX: 310, clientY: 295 });
  });

  it("pinching back to fit scale recentres the photo", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    const img = screen.getByAltText("Aerial photo of this property");
    const pane = img.parentElement as HTMLElement;
    fireEvent.click(screen.getByRole("button", { name: "Zoom in on photo" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in on photo" }));
    photoPointer(pane, "pointerdown", 1, { clientX: 300, clientY: 300 });
    photoPointer(pane, "pointerdown", 2, { clientX: 500, clientY: 300 });
    // Fingers close from 200px to 100px: 1.69 / 2 lands under fit.
    photoPointer(pane, "pointermove", 2, { clientX: 400, clientY: 300 });
    expect(img.style.transform).toBe("translate(0px, 0px) scale(1)");
  });
});

describe("HousePhotoView house framing and pin", () => {
  // A photo window centred on the house: 42 m half extent, the
  // house a 21 m square at its centre, the pin on the house. In an
  // 800x600 pane the content square is 600px, so the house is
  // 150px fitted — the home framing zooms to 600*0.85/150 = 3.4
  // with the pin dead centre at (400, 300).
  const overlay = {
    centerLatitude: 25.98,
    centerLongitude: -80.4,
    halfExtentMeters: 42,
    pin: { latitude: 25.98, longitude: -80.4 },
    house: {
      centerLatitude: 25.98,
      centerLongitude: -80.4,
      widthMeters: 21,
      heightMeters: 21,
    },
  };
  const realRect = HTMLElement.prototype.getBoundingClientRect;

  beforeEach(() => {
    HTMLElement.prototype.getBoundingClientRect = function () {
      return {
        width: 800,
        height: 600,
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    };
  });

  afterEach(() => {
    HTMLElement.prototype.getBoundingClientRect = realRect;
  });

  const scaleOf = (img: HTMLElement) => Number(/scale\(([\d.]+)\)/.exec(img.style.transform)?.[1]);

  function renderFramed() {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source", overlay }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    return screen.getByAltText("Aerial photo of this property");
  }

  it("opens framed on the house, not the whole window, with the pin on it", () => {
    const img = renderFramed();
    expect(scaleOf(img)).toBeCloseTo(3.4, 6);
    expect(img.style.transform).toContain("translate(0px, 0px)");
    const pin = screen.getByTestId("house-photo-pin");
    expect(pin.style.left).toBe("400px");
    expect(pin.style.top).toBe("300px");
  });

  it("Fit returns to the house framing after zooming further in", () => {
    const img = renderFramed();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in on photo" }));
    expect(scaleOf(img)).toBeCloseTo(4.42, 6);
    fireEvent.click(screen.getByRole("button", { name: "Fit photo" }));
    expect(scaleOf(img)).toBeCloseTo(3.4, 6);
    expect(img.style.transform).toContain("translate(0px, 0px)");
  });

  it("keeps the pin glued to its spot on the house while panning", () => {
    const img = renderFramed();
    const pane = img.parentElement as HTMLElement;
    photoPointer(pane, "pointerdown", 7, { clientX: 300, clientY: 300 });
    photoPointer(pane, "pointermove", 7, { clientX: 330, clientY: 280 });
    expect(img.style.transform).toContain("translate(30px, -20px)");
    const pin = screen.getByTestId("house-photo-pin");
    expect(pin.style.left).toBe("430px");
    expect(pin.style.top).toBe("280px");
    photoPointer(pane, "pointerup", 7, { clientX: 330, clientY: 280 });
  });

  it("shows no pin when the photo carries no overlay", () => {
    render(
      <HousePhotoView
        photo={{ status: "ready", url: "blob:photo", source: "Test source" }}
        zoomDirection="in"
        zoomKey={0}
        fitKey={0}
      />,
    );
    expect(screen.queryByTestId("house-photo-pin")).toBeNull();
    const img = screen.getByAltText("Aerial photo of this property");
    expect(img.style.transform).toContain("scale(1)");
  });
});

/** jsdom has no PointerEvent constructor, so dispatch MouseEvents
 * under the pointer type names (React keys off the type string) and
 * pin the pointerId React reads off the native event. */
function photoPointer(el: Element, type: string, pointerId: number, init: MouseEventInit) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  fireEvent(el, event);
}

describe("RoofMeasurements workspace views", () => {
  it("opens on the House photo fetched like the report cover, and caches it with the report", async () => {
    aerialFetchMock.mockResolvedValue({
      imageBase64: btoa("fake-jpeg-bytes"),
      mime: "image/jpeg",
      source: NAIP_AERIAL_SOURCE_LABEL,
      latitude: GEO.originLatitude,
      longitude: GEO.originLongitude,
    });
    renderWorkspace(drawingWithGeo());
    expect(tabOrder()).toEqual(["House photo", "3D House", "2D Plan"]);
    const img = (await screen.findByAltText("Aerial photo of this property")) as HTMLImageElement;
    expect(img.src).toContain("blob:aerial-photo");
    expect(screen.getByRole("button", { name: "House photo" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(aerialFetchMock).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(uploadMock).toHaveBeenCalledWith(
        "roof-report/report-1/aerial-cover.jpg",
        expect.anything(),
        expect.objectContaining({ upsert: true }),
      ),
    );
    // The drawing views are one click away, in order.
    fireEvent.click(screen.getByRole("button", { name: "3D House" }));
    expect(await screen.findByTestId("roof-scene")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "2D Plan" }));
    expect(screen.getByTestId("roof-scene").textContent).toBe("scene-plan");
  });

  it("opens framed on the house with the order's measurement pin marked on the photo", async () => {
    const realRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      return {
        width: 800,
        height: 600,
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect;
    };
    try {
      aerialFetchMock.mockResolvedValue({
        imageBase64: btoa("fake-jpeg-bytes"),
        mime: "image/jpeg",
        source: NAIP_AERIAL_SOURCE_LABEL,
        latitude: GEO.originLatitude,
        longitude: GEO.originLongitude,
      });
      const pinReport = {
        ...report,
        notes: "Measurement pin: 25.980200, -80.399500",
      } as typeof report;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <RoofMeasurements report={pinReport} initialDrawing={drawingWithGeo()} />
        </QueryClientProvider>,
      );
      const img = (await screen.findByAltText("Aerial photo of this property")) as HTMLImageElement;
      expect(img.src).toContain("blob:aerial-photo");
      // The pin recorded on the order is drawn on the photo…
      expect(await screen.findByTestId("house-photo-pin")).toBeTruthy();
      // …and the view opens framed on the house (the preset roof is
      // ~12x9 m inside a 48 m window: fitted it would sit at
      // scale 1; framed it fills the pane at ~4.5x).
      const scale = Number(/scale\(([\d.]+)\)/.exec(img.style.transform)?.[1]);
      expect(scale).toBeGreaterThan(4);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = realRect;
    }
  });

  const storedNaipMedia = [
    {
      path: "roof-media/property-1/aerial.png",
      name: "Property aerial",
      category: "aerial",
      source: "USGS National Map NAIP imagery",
      latitude: GEO.originLatitude,
      longitude: GEO.originLongitude,
    },
  ];

  it("shows the cover-chain photo, not a stored NAIP aerial, when the fetch succeeds", async () => {
    aerialFetchMock.mockResolvedValue({
      imageBase64: btoa("fake-jpeg-bytes"),
      mime: "image/jpeg",
      source: "Miami-Dade County GIS",
      latitude: GEO.originLatitude,
      longitude: GEO.originLongitude,
    });
    renderWorkspace(drawingWithGeo(storedNaipMedia));
    const img = (await screen.findByAltText("Aerial photo of this property")) as HTMLImageElement;
    // The sharp cover photo wins over the stored legacy import —
    // the stored item is the fallback now, not the first choice.
    expect(img.src).toContain("blob:aerial-photo");
    expect(aerialFetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Miami-Dade County GIS/)).toBeTruthy();
  });

  it("serves the cached report cover before fetching or showing the stored aerial", async () => {
    downloadMock.mockResolvedValue({ data: new Blob(["cached-cover"]), error: null });
    renderWorkspace(drawingWithGeo(storedNaipMedia));
    const img = (await screen.findByAltText("Aerial photo of this property")) as HTMLImageElement;
    expect(img.src).toContain("blob:aerial-photo");
    expect(aerialFetchMock).not.toHaveBeenCalled();
  });

  it("falls back to the stored aerial when the cover chain yields nothing", async () => {
    aerialFetchMock.mockResolvedValue({
      error: "USGS NAIP imagery returned HTTP 404.",
      stage: "imagery",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    renderWorkspace(drawingWithGeo(storedNaipMedia));
    const img = (await screen.findByAltText("Aerial photo of this property")) as HTMLImageElement;
    expect(img.src).toBe("https://signed.example/aerial.jpg");
    // …and the 3D scene keeps the stored item's own ground path:
    // its recorded centre on the historical plane (no size passed).
    fireEvent.click(screen.getByRole("button", { name: "3D House" }));
    expect(await screen.findByTestId("roof-scene")).toBeTruthy();
    const props = scenePropsMock.mock.calls.at(-1)?.[0] as {
      aerialImageUrl?: string;
      aerialImageCenter?: [number, number, number];
      aerialImageSizeFt?: number;
    };
    expect(props.aerialImageUrl).toBe("https://signed.example/aerial.jpg");
    expect(props.aerialImageSizeFt).toBeUndefined();
    expect(props.aerialImageCenter?.[1]).toBe(0.05);
  });

  it("grounds the 3D scene on the resolved cover photo, sized to its window", async () => {
    aerialFetchMock.mockResolvedValue({
      imageBase64: btoa("fake-jpeg-bytes"),
      mime: "image/jpeg",
      source: NAIP_AERIAL_SOURCE_LABEL,
      latitude: GEO.originLatitude,
      longitude: GEO.originLongitude,
    });
    renderWorkspace(drawingWithGeo());
    const img = (await screen.findByAltText("Aerial photo of this property")) as HTMLImageElement;
    expect(img.src).toContain("blob:aerial-photo");
    fireEvent.click(screen.getByRole("button", { name: "3D House" }));
    expect(await screen.findByTestId("roof-scene")).toBeTruthy();
    const geometry: RoofDrawing = { ...roofPreset("gable"), geo_reference: GEO };
    const framing = roofCoverFraming(geometry);
    expect(framing).not.toBeNull();
    const center = addressPinPosition({
      addressLatitude: framing!.latitude,
      addressLongitude: framing!.longitude,
      originLatitude: GEO.originLatitude,
      originLongitude: GEO.originLongitude,
    });
    const props = scenePropsMock.mock.calls.at(-1)?.[0] as {
      aerialImageUrl?: string;
      aerialImageCenter?: [number, number, number];
      aerialImageSizeFt?: number;
    };
    expect(props.aerialImageUrl).toBe("blob:aerial-photo");
    expect(props.aerialImageSizeFt).toBeCloseTo(
      aerialGroundPlaneSizeFt(framing!.halfExtentMeters),
      6,
    );
    expect(props.aerialImageCenter?.[0]).toBeCloseTo(center.x, 6);
    expect(props.aerialImageCenter?.[1]).toBe(0.05);
    expect(props.aerialImageCenter?.[2]).toBeCloseTo(center.z, 6);
  });

  it("falls back to the 3D house when no aerial photo is available, and says so on the photo tab", async () => {
    aerialFetchMock.mockResolvedValue({
      error: "USGS NAIP imagery returned HTTP 404.",
      stage: "imagery",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    renderWorkspace(drawingWithGeo());
    // Default view moves off the photo on its own…
    expect(await screen.findByTestId("roof-scene")).toBeTruthy();
    expect(screen.getByRole("button", { name: "3D House" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    // …and the photo tab shows the honest empty state, never a blank box.
    fireEvent.click(screen.getByRole("button", { name: "House photo" }));
    expect(await screen.findByText(/No aerial photo available for this property/)).toBeTruthy();
  });
});
