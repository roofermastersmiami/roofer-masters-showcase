import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Building, Building2, Home, MapPin, Plus, Ruler } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { createRoofOrder } from "@/lib/roof-orders.functions";
import { deriveTrialState, trialMeasurementMeter } from "@/lib/subscription";
import { trialStatusQuery } from "./trial-status-data";
import { AWAITING_PIPELINE_NOTE, refreshFieldsOf } from "@/lib/report-refresh";
import { lookupRoofAddress } from "@/lib/roof-address.functions";
import { roofOrderSchema } from "@/lib/roof-order-schema";
import { customersQuery } from "./foundation-data";
import { drawingsQuery } from "./roof-data";
import { roofOrdersQuery } from "./roof-orders-data";
import { RoofMeasurements } from "./RoofMeasurements";
import { LocateProgressIndicator, useLocateProgress } from "./LocateProgress";
import { useAutoFinishReports } from "./use-auto-finish";
import { AutoFinishStatus } from "./AutoFinishStatus";
import { DeleteRoofReportButton } from "./DeleteRoofReport";
import { SwipeToDelete } from "./SwipeToDelete";
import { EditSketchButton } from "./EditSketchButton";
import {
  SATELLITE_DEFAULT_ZOOM,
  SATELLITE_MAX_VIEW_ZOOM,
  SATELLITE_MIN_ZOOM,
  type LatLon,
} from "@/lib/satellite-map";
import { BUILDING_TYPES, composeRoofOrderNotes, type BuildingType } from "@/lib/roof-order-notes";
import { formatMeasurementAddress, isSamePropertyAddress } from "@/lib/roof-address-display";
import {
  CENSUS_GEOCODE_SOURCE,
  evaluatePinVerification,
  isCensusGeocodeSource,
  locateBuildingPin,
  locateAddressByService,
  roofDetectionApiBase,
} from "@/lib/roof-analysis";
import { SatelliteMap, type SatelliteMapPin } from "./SatelliteMap";
import { Empty, Field, SectionHeading } from "./CrmControls";

type LocatedAddress = { matchedAddress: string; lat: number; lon: number };

export function RoofMeasurementsTab({
  selectedReportId,
  onSelectReport,
  initialCustomer,
  initialPropertyId,
  initialAddress = "",
  onRequestHandled,
}: {
  selectedReportId: string | null;
  onSelectReport: (reportId: string | null) => void;
  initialCustomer?: string;
  initialPropertyId?: string;
  initialAddress?: string;
  onRequestHandled: () => void;
}) {
  const orders = useQuery(roofOrdersQuery);
  const trialStatus = useQuery(trialStatusQuery);
  const drawings = useQuery(drawingsQuery);
  const customers = useQuery(customersQuery);
  const qc = useQueryClient();
  const create = useServerFn(createRoofOrder);
  const lookup = useServerFn(lookupRoofAddress);
  const [activeId, setActiveId] = useState<string | null>(selectedReportId);
  // A pending "Edit sketch" request from a measurements card: the
  // named report's workspace opens with its sketch editor already
  // open, and the workspace clears the request once it has consumed
  // it (see RoofMeasurements' startInSketchEditor), so plain
  // workspace visits never reopen the editor unasked.
  const [editSketchReportId, setEditSketchReportId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  // Visible 0–100% for the Locate step: without it the dialog sat
  // silent through the footprint lookup and looked frozen.
  const locateProgress = useLocateProgress();
  const [mapZoom, setMapZoom] = useState(SATELLITE_DEFAULT_ZOOM);
  const [locatedAddress, setLocatedAddress] = useState<LocatedAddress | null>(null);
  const [mapCenter, setMapCenter] = useState<LatLon | null>(null);
  const [pins, setPins] = useState<LatLon[]>([]);
  // Whether pin 1 sits on a building outline the detection
  // service verified for this address (the address point inside
  // the selected footprint), and whether Fredy moved a pin by hand
  // since the last Locate. A report may only be created once one
  // of the two holds: a verified pin, or a pin Fredy placed
  // himself after the form told him it could not verify one.
  // 2875 NW 4th St is why: the old Census-only lookup put the
  // pin on 2831 NW 4th St and the form let the report be created
  // without anyone noticing.
  const [pinVerified, setPinVerified] = useState(false);
  const [pinMovedByUser, setPinMovedByUser] = useState(false);
  const [pinWarning, setPinWarning] = useState("");
  // True when the detection service itself could not locate the
  // address (unreachable, timed out, or no usable answer). The
  // form then shows the failure with a retry and an explicit,
  // user-chosen Census fallback — it never demotes to the Census
  // lookup silently the way it did before Stage BQ (that silent
  // demotion put Fredy's 18100 SW 139th Ct pin on the street,
  // four houses away, while the service was merely cold).
  const [locateServiceFailed, setLocateServiceFailed] = useState(false);
  const [buildingType, setBuildingType] = useState<BuildingType>("single_family");
  const [includeOutbuilding, setIncludeOutbuilding] = useState(false);
  const [originalCrmAddress, setOriginalCrmAddress] = useState(initialAddress);
  const [addressError, setAddressError] = useState("");
  const [form, setForm] = useState({
    address: initialAddress,
    provider: "manual" as const,
  });
  const initialRequestHandled = useRef<string | null>(null);

  useEffect(() => {
    setActiveId(selectedReportId);
  }, [selectedReportId]);

  useEffect(() => {
    if (!initialAddress) {
      initialRequestHandled.current = null;
      return;
    }
    if (orders.isPending || initialRequestHandled.current === initialAddress) return;
    initialRequestHandled.current = initialAddress;
    const existing = orders.data?.find((item) =>
      initialPropertyId
        ? item.property_id === initialPropertyId
        : item.address.trim().toLowerCase() === initialAddress.trim().toLowerCase(),
    );
    if (existing) {
      setActiveId(existing.id);
      onSelectReport(existing.id);
      onRequestHandled();
      return;
    }
    setForm((current) => ({ ...current, address: initialAddress }));
    setOriginalCrmAddress(initialAddress);
    setLocatedAddress(null);
    setMapCenter(null);
    setPins([]);
    setPinVerified(false);
    setPinMovedByUser(false);
    setPinWarning("");
    setLocateServiceFailed(false);
    setAdding(true);
    onRequestHandled();
  }, [
    initialAddress,
    initialPropertyId,
    orders.data,
    orders.isPending,
    onSelectReport,
    onRequestHandled,
  ]);

  function openOrderDialog() {
    setForm({
      address: "",
      provider: "manual",
    });
    setOriginalCrmAddress("");
    setLocatedAddress(null);
    setMapCenter(null);
    setPins([]);
    setPinVerified(false);
    setPinMovedByUser(false);
    setPinWarning("");
    setLocateServiceFailed(false);
    setBuildingType("single_family");
    setIncludeOutbuilding(false);
    setMapZoom(SATELLITE_DEFAULT_ZOOM);
    setAddressError("");
    setAdding(true);
  }

  const report = orders.data?.find((item) => item.id === activeId);
  const drawing = report
    ? (drawings.data?.find((item) => item.id === report.drawing_id) ?? null)
    : null;
  // While the measurements grid is open, every still-awaiting report
  // finishes itself here too — the same hands-off chain the Roof
  // reports list runs — so a card never sits at "PDF not generated
  // yet" waiting for a click. An open workspace no longer pauses
  // this finisher: the workspace claims its own report with the
  // engine (see RoofMeasurements' useAutoFinishClaim) and hands the
  // PDF step back when its drawing save lands, so other reports
  // keep finishing in the background while Fredy works in one.
  const autoFinish = useAutoFinishReports(orders.data, drawings.data, customers.data);

  // Place the pin from a footprint the detection service itself
  // selected for the address it geocoded (see locateAddressByService),
  // and say plainly when that pin could not be verified — a
  // service-selected outline that does not contain the address point
  // can be the neighbour's roof, so the form never silently snaps
  // onto one and never lets a report be created from an unverified
  // pin Fredy has not moved himself. Verification is
  // provenance-aware (evaluatePinVerification): a county
  // address-point can corroborate a footprint its situs point sits
  // just outside of, and a Census point never verifies — not even
  // inside a footprint, because a street interpolation can land
  // inside the wrong building.
  function applyLocatedPin(
    point: { lat: number; lon: number },
    snapped: Awaited<ReturnType<typeof locateBuildingPin>>,
    geocodeSource: string | null,
  ) {
    const verification = evaluatePinVerification({ geocodeSource, footprint: snapped });
    if (snapped && verification.verified) {
      setPins([{ lat: snapped.lat, lon: snapped.lon }]);
      setPinVerified(true);
      setPinWarning("");
      return;
    }
    setPins([{ lat: point.lat, lon: point.lon }]);
    setPinVerified(false);
    if (isCensusGeocodeSource(geocodeSource)) {
      setPinWarning(
        `The pin could not be verified on the building for this address — this point came ` +
          `from the US Census street records, which place an address along the street rather ` +
          `than on its building, so it can sit houses away from the real roof. Drag the pin ` +
          `onto the correct roof before creating the report.`,
      );
    } else if (snapped) {
      const distance =
        snapped.distanceM == null ? "some metres" : `${snapped.distanceM.toFixed(1)} m`;
      setPinWarning(
        `The pin could not be verified on the building for this address — the nearest building ` +
          `outline is ${distance} away and may belong to a neighbour. Drag the pin onto the ` +
          `correct roof before creating the report.`,
      );
    } else {
      setPinWarning(
        `No building outline was found for this address — drag the pin onto the correct roof ` +
          `before creating the report.`,
      );
    }
  }

  async function locateAddress() {
    // One locate at a time: the Locate button disables itself while
    // busy, and this guard covers the address field's Enter key too.
    if (lookupBusy) return;
    const address = form.address.trim();
    if (address.length < 8) {
      setAddressError("Enter the complete street address, city, state and ZIP code.");
      return;
    }
    setLookupBusy(true);
    locateProgress.start("geocoding");
    setAddressError("");
    setLocateServiceFailed(false);
    setLocatedAddress(null);
    setPins([]);
    setPinVerified(false);
    setPinMovedByUser(false);
    setPinWarning("");
    setMapCenter(null);
    try {
      // The detection service geocodes the address (county address
      // points, then Nominatim, then its own Census leg) and
      // selects the footprint for its own point, so the pin, the
      // map and the measurement all share one geocoder. When the
      // service cannot answer, the failure is SURFACED — with a
      // retry and an explicit Census choice — never silently
      // demoted to the CRM's Census lookup: that demotion is what
      // put Fredy's 18100 SW 139th Ct pin on the street while the
      // service was merely cold (Dec 14 addendum).
      const located = await locateAddressByService(roofDetectionApiBase(), address);
      if (!located) {
        locateProgress.cancel();
        setLocateServiceFailed(true);
        setAddressError(
          "The roof-detection service could not locate this address — it may be starting " +
            "up or temporarily unreachable, so no pin was placed. Try Locate again; if it " +
            "keeps failing, you can use the Census lookup instead and confirm the pin " +
            "yourself.",
        );
        return;
      }
      setLocatedAddress({
        matchedAddress: located.matchedAddress,
        lat: located.lat,
        lon: located.lon,
      });
      setMapCenter({ lat: located.lat, lon: located.lon });
      locateProgress.advance("building");
      applyLocatedPin(
        { lat: located.lat, lon: located.lon },
        located.footprint,
        located.geocodeSource,
      );
      setMapZoom(SATELLITE_DEFAULT_ZOOM);
      setForm((current) => ({ ...current, address: located.matchedAddress }));
      locateProgress.complete();
      toast.success("Property address located");
    } catch (error) {
      locateProgress.cancel();
      setAddressError(
        error instanceof Error ? error.message : "Address lookup could not complete.",
      );
    } finally {
      setLookupBusy(false);
    }
  }

  // The Census fallback, reachable ONLY from the failure panel
  // above: the user has seen that the detection service could not
  // locate the address and explicitly chooses the weaker lookup.
  // Its point is Census street-grade by construction, so
  // applyLocatedPin gets the Census provenance and the pin can
  // never verify on this path — the user always confirms it by
  // dragging it onto the roof, exactly as the gate has required
  // since 2875 NW 4th St.
  async function locateAddressByCensusFallback() {
    if (lookupBusy) return;
    const address = form.address.trim();
    if (address.length < 8) {
      setAddressError("Enter the complete street address, city, state and ZIP code.");
      return;
    }
    setLookupBusy(true);
    locateProgress.start("geocoding");
    setAddressError("");
    setLocateServiceFailed(false);
    setLocatedAddress(null);
    setPins([]);
    setPinVerified(false);
    setPinMovedByUser(false);
    setPinWarning("");
    setMapCenter(null);
    try {
      const result = await lookup({ data: { address } });
      if ("error" in result) {
        locateProgress.cancel();
        setAddressError(result.error);
        return;
      }
      setLocatedAddress(result);
      setMapCenter({ lat: result.lat, lon: result.lon });
      locateProgress.advance("building");
      const snapped = await locateBuildingPin(
        roofDetectionApiBase(),
        { lat: result.lat, lon: result.lon },
        result.matchedAddress,
      );
      applyLocatedPin({ lat: result.lat, lon: result.lon }, snapped, CENSUS_GEOCODE_SOURCE);
      setMapZoom(SATELLITE_DEFAULT_ZOOM);
      setForm((current) => ({ ...current, address: result.matchedAddress }));
      locateProgress.complete();
      toast.success("Property address located — Census estimate, confirm the pin on the roof");
    } catch (error) {
      locateProgress.cancel();
      setAddressError(
        error instanceof Error ? error.message : "Address lookup could not complete.",
      );
    } finally {
      setLookupBusy(false);
    }
  }

  const MAX_PINS = 6;
  const mapPins: SatelliteMapPin[] = pins.map((pin, index) => ({
    id: index,
    lat: pin.lat,
    lon: pin.lon,
  }));

  function movePin(id: number, point: LatLon) {
    setPinMovedByUser(true);
    setPins((current) => current.map((pin, index) => (index === id ? point : pin)));
  }

  function addPin(point: LatLon) {
    if (pins.length >= MAX_PINS) {
      toast.error(`Up to ${MAX_PINS} buildings per order — double-click a pin to remove one first`);
      return;
    }
    setPinMovedByUser(true);
    setPins((current) => [...current, point]);
  }

  function removePin(id: number) {
    setPins((current) => current.filter((_, index) => index !== id));
  }

  async function createReport() {
    if (!locatedAddress || form.address.trim() !== locatedAddress.matchedAddress) {
      toast.error("Locate and confirm the property address before creating the report");
      return;
    }
    if (pins.length === 0) {
      toast.error("Click the map to drop a pin on at least one building first");
      return;
    }
    // Never create a report from a pin the service could not verify
    // on a building outline unless Fredy placed it himself: that
    // unverified pin is how 2875 NW 4th St was measured as 2831.
    if (!pinVerified && !pinMovedByUser) {
      toast.error(
        "The pin could not be verified on the building for this address. " +
          "Drag it onto the correct roof before creating the report.",
      );
      return;
    }
    // The form collects no client details: the report is always
    // titled by its address until a client is linked.
    const baseTitle = locatedAddress.matchedAddress;
    setBusy(true);
    const createdIds: string[] = [];
    try {
      // One report per pin, same address: each report's workspace
      // measures its own building hands-off, steered by the pin
      // recorded in its notes.
      for (let index = 0; index < pins.length; index++) {
        const parsed = roofOrderSchema.safeParse({
          ...form,
          title: pins.length > 1 ? `${baseTitle.slice(0, 165)} · Building ${index + 1}` : baseTitle,
          // Preserve the exact saved CRM address so the server reuses its property record.
          address: originalCrmAddress || locatedAddress.matchedAddress,
          // No free-text notes are collected anymore; the composed
          // notes carry only the structured header lines (building
          // type, outbuilding flag, measurement pin).
          notes: composeRoofOrderNotes({
            buildingType,
            includeOutbuilding,
            pin: pins[index]!,
            notes: "",
          }),
        });
        if (!parsed.success) {
          toast.error("Enter the complete property address");
          return;
        }
        const created = await create({ data: parsed.data });
        createdIds.push(created.id);
      }
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["roof-report-orders"] }),
        qc.invalidateQueries({ queryKey: ["crm-properties"] }),
      ]);
      setAdding(false);
      const first = createdIds[0];
      if (first) {
        setActiveId(first);
        onSelectReport(first);
      }
      toast.success(
        createdIds.length > 1
          ? `${createdIds.length} building reports created. Building 1 is open and measuring automatically; each other report also finishes automatically in Roof reports — no need to open it.`
          : "Property report created. Continue with roof measurements.",
      );
    } catch (error) {
      if (createdIds.length > 0) {
        // Keep the reports that did get created — they are saved and
        // measurable — and say plainly that the rest did not happen.
        await qc.invalidateQueries({ queryKey: ["roof-report-orders"] });
        setAdding(false);
        setActiveId(createdIds[0]!);
        onSelectReport(createdIds[0]!);
        toast.error(
          `Created ${createdIds.length} of ${pins.length} reports before an error stopped the rest. The created reports are saved.`,
        );
      } else {
        toast.error(error instanceof Error ? error.message : "Could not create roof report");
      }
    } finally {
      setBusy(false);
    }
  }

  if (activeId && report) {
    // The workspace below heads with the report's address itself,
    // shown exactly once, so this page header never prints the
    // address again: it heads with the customer when that is a real
    // person's name, else a plain label. A placeholder customer
    // named with the address itself is NOT a heading — using it
    // here printed the address a second time, above the workspace.
    const headerCustomerName = customers.data?.find(
      (customer) => customer.id === report.customer_id,
    )?.name;
    const workspaceHeading =
      headerCustomerName && !isSamePropertyAddress(headerCustomerName, report.address)
        ? headerCustomerName
        : "Roof measurement report";
    return (
      <div>
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Roof measurements · Linked report
            </p>
            <h1 className="mt-1 break-words text-lg font-bold">{workspaceHeading}</h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setEditSketchReportId(null);
                setActiveId(null);
                onSelectReport(null);
                openOrderDialog();
              }}
            >
              <Plus /> Create report by address
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setEditSketchReportId(null);
                setActiveId(null);
                onSelectReport(null);
              }}
            >
              <ArrowLeft /> All measurements
            </Button>
            <DeleteRoofReportButton
              reportId={report.id}
              address={formatMeasurementAddress(report.address)}
              onDeleted={() => {
                setActiveId(null);
                onSelectReport(null);
              }}
            />
          </div>
        </div>
        {drawings.isPending ? (
          <p>Loading saved roof drawing…</p>
        ) : drawings.error ? (
          <p role="alert" className="text-destructive">
            Saved measurements could not load. Refresh before editing.
          </p>
        ) : (
          <RoofMeasurements
            key={report.id}
            report={report}
            initialDrawing={drawing}
            startInSketchEditor={editSketchReportId === report.id}
            onSketchEditorRequestHandled={() =>
              setEditSketchReportId((current) => (current === report.id ? null : current))
            }
          />
        )}
      </div>
    );
  }

  if (activeId && orders.isPending) {
    return <p className="py-12 text-center text-muted-foreground">Loading linked roof report…</p>;
  }

  if (activeId && !report) {
    return (
      <div className="grid gap-4">
        <p role="alert" className="text-destructive">
          This roof report could not be found. Return to Roof reports and select it again.
        </p>
        <Button
          variant="outline"
          onClick={() => {
            setActiveId(null);
            onSelectReport(null);
          }}
        >
          <ArrowLeft /> All measurements
        </Button>
      </div>
    );
  }

  const rows = orders.data ?? [];
  return (
    <div>
      <SectionHeading
        title="Roof measurements"
        action={
          <Button onClick={openOrderDialog}>
            <Plus /> Create report by address
          </Button>
        }
      />
      <p className="mb-5 text-sm text-muted-foreground">
        Start with a property address: the linked workspace measures the roof automatically from
        public LiDAR data, saves the measurement PDF back to Roof reports, and builds the material
        list.
      </p>
      {(() => {
        if (!trialStatus.data) return null;
        const state = deriveTrialState(trialStatus.data.subscription);
        if (state.phase !== "active" && state.phase !== "expired") return null;
        const meter = trialMeasurementMeter(
          trialStatus.data.measurementsUsed,
          trialStatus.data.subscription.planId,
        );
        return (
          <p role="status" className="mb-5 text-sm font-medium text-foreground">
            {state.phase === "expired"
              ? "Your free trial has ended — new measurements are paused until you pick a plan. Reports you already have stay right here."
              : meter.exhausted
                ? `Trial measurements: all ${meter.limit} used. Subscribe — Pro includes 8 measurements a month — or pay per measurement at $15 each to keep measuring.`
                : `Trial measurements: ${meter.used} of ${meter.limit} used · ${meter.remaining} left.`}
          </p>
        );
      })()}
      {orders.error || drawings.error ? (
        <p role="alert" className="mb-4 text-destructive">
          Roof measurement records could not load.
        </p>
      ) : orders.isPending || drawings.isPending ? (
        <p>Loading roof measurement records…</p>
      ) : rows.length ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((row) => {
            const customer = customers.data?.find((item) => item.id === row.customer_id);
            const savedDrawing = drawings.data?.find((item) => item.id === row.drawing_id);
            const autoState = autoFinish.get(row.id);
            // The address is shown exactly once on the card, big
            // and bold, in its short form. A placeholder customer
            // named with the address itself adds no second line.
            const displayAddress = formatMeasurementAddress(row.address);
            const customerIsAddress =
              !!customer && isSamePropertyAddress(customer.name, row.address);
            return (
              <SwipeToDelete
                key={row.id}
                className="rounded-lg"
                action={
                  <DeleteRoofReportButton
                    reportId={row.id}
                    address={displayAddress || row.address}
                    iconOnly
                  />
                }
              >
                <article className="flex h-full min-w-0 flex-col rounded-lg border border-border bg-card p-5">
                  <div className="flex items-center gap-2 text-primary">
                    <Ruler className="size-5" />
                    <span className="text-xs font-semibold uppercase tracking-wide">
                      Measurement workspace
                    </span>
                  </div>
                  <h2 className="mt-3 break-words text-lg font-bold text-foreground">
                    {displayAddress || row.address}
                  </h2>
                  {customer && !customerIsAddress && (
                    <p className="mt-1 text-sm text-muted-foreground">{customer.name}</p>
                  )}
                  {!customer && (
                    <p className="mt-1 text-sm text-muted-foreground">Customer property</p>
                  )}
                  {autoState ? (
                    <AutoFinishStatus
                      state={autoState}
                      date={new Date(row.created_at).toLocaleDateString()}
                    />
                  ) : (
                    <p className="mt-3 text-xs text-muted-foreground">
                      {savedDrawing ? "Saved drawing available" : "No drawing saved yet"} ·{" "}
                      {row.file_path ? "PDF generated" : "PDF not generated"}
                    </p>
                  )}
                  {(() => {
                    // The automatic-refresh sweep's durable verdict
                    // for this report (see src/lib/report-refresh.ts)
                    // — same note the reports list shows.
                    if (autoState) return null;
                    const refreshFields = refreshFieldsOf(
                      row as unknown as Record<string, unknown>,
                    );
                    if (refreshFields.refresh_state === "current") return null;
                    const note =
                      refreshFields.refresh_note ??
                      (refreshFields.refresh_state === "awaiting_pipeline"
                        ? AWAITING_PIPELINE_NOTE
                        : null);
                    if (!note) return null;
                    return (
                      <p
                        className={`mt-2 text-xs ${
                          refreshFields.refresh_state === "kept_owner_edited"
                            ? "font-medium text-amber-600 dark:text-amber-500"
                            : "text-muted-foreground"
                        }`}
                      >
                        {note}
                      </p>
                    );
                  })()}
                  <div className="mt-5 flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      onClick={() => {
                        setEditSketchReportId(null);
                        setActiveId(row.id);
                        onSelectReport(row.id);
                      }}
                    >
                      <MapPin /> Workspace
                    </Button>
                    <EditSketchButton
                      report={row}
                      drawingRow={savedDrawing ?? null}
                      onEditSketch={(target) => {
                        setEditSketchReportId(target.id);
                        setActiveId(target.id);
                        onSelectReport(target.id);
                      }}
                    />
                    <DeleteRoofReportButton
                      reportId={row.id}
                      address={displayAddress || row.address}
                    />
                  </div>
                </article>
              </SwipeToDelete>
            );
          })}
        </div>
      ) : (
        <Empty>No roof measurement reports yet. Create one by entering the property address.</Empty>
      )}
      <Dialog
        open={adding}
        onOpenChange={(open) => {
          setAdding(open);
          if (!open) {
            locateProgress.cancel();
            setLocatedAddress(null);
            setMapCenter(null);
            setPins([]);
            setPinVerified(false);
            setPinMovedByUser(false);
            setPinWarning("");
            setLocateServiceFailed(false);
            setAddressError("");
          }
        }}
      >
        <DialogContent className="max-h-[94dvh] w-[min(96vw,980px)] max-w-[980px] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New measurement order</DialogTitle>
            <DialogDescription>
              {initialCustomer
                ? `Starting from ${customers.data?.find((customer) => customer.id === initialCustomer)?.name ?? "the selected customer"}’s saved property. `
                : ""}
              Search for an address and the pin drops on the building itself; move it if it lands on
              the wrong one. For apartment complexes or condos, click to drop multiple pins on each
              structure. Each pin will create a separate report. Double-click a pin to remove it.
              The roof is then measured automatically from public LiDAR data, the report PDF is
              generated and saved, and a material list is built from the measurement — you can
              review or adjust every result afterwards.
            </DialogDescription>
          </DialogHeader>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void createReport();
            }}
          >
            <section className="space-y-2" aria-label="Property satellite map">
              <div className="relative h-[min(64vh,560px)] min-h-[340px] overflow-hidden rounded-md border border-border bg-muted">
                {locatedAddress && mapCenter ? (
                  <SatelliteMap
                    center={mapCenter}
                    zoom={mapZoom}
                    pins={mapPins}
                    label={`Satellite map of ${locatedAddress.matchedAddress}`}
                    onZoomChange={setMapZoom}
                    onCenterChange={setMapCenter}
                    onPinMove={movePin}
                    onMapClick={addPin}
                    onPinDoubleClick={removePin}
                  />
                ) : (
                  <div className="grid h-full place-items-center p-6 text-center">
                    <div className="max-w-sm">
                      <MapPin className="mx-auto mb-2 h-8 w-8 text-muted-foreground" />
                      <p className="font-semibold">Property map</p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        Search an address and select “Locate” to load satellite imagery and drop the
                        first pin on the building.
                      </p>
                    </div>
                  </div>
                )}
                <div className="absolute inset-x-3 top-3 z-20 flex gap-2">
                  <Input
                    aria-label="Customer property address"
                    className="bg-background shadow"
                    required
                    minLength={8}
                    maxLength={250}
                    autoComplete="street-address"
                    placeholder="123 Main Street, Miami, FL 33130"
                    value={form.address}
                    onChange={(event) => {
                      setForm({ ...form, address: event.target.value });
                      setOriginalCrmAddress("");
                      setLocatedAddress(null);
                      setMapCenter(null);
                      setPins([]);
                      setPinVerified(false);
                      setPinMovedByUser(false);
                      setPinWarning("");
                      setLocateServiceFailed(false);
                      setAddressError("");
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void locateAddress();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    className="shadow"
                    disabled={lookupBusy || form.address.trim().length < 8}
                    onClick={() => void locateAddress()}
                  >
                    <MapPin /> {lookupBusy ? "Locating…" : "Locate"}
                  </Button>
                </div>
                {locateProgress.state && (
                  <div className="absolute inset-0 z-30 grid place-items-center bg-background/60 p-6">
                    <LocateProgressIndicator state={locateProgress.state} />
                  </div>
                )}
                {locatedAddress && (
                  <>
                    <div className="absolute right-3 top-[68px] z-20 flex flex-col gap-1">
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        aria-label="Zoom map in"
                        disabled={mapZoom >= SATELLITE_MAX_VIEW_ZOOM}
                        onClick={() => setMapZoom((z) => Math.min(SATELLITE_MAX_VIEW_ZOOM, z + 1))}
                      >
                        +
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        aria-label="Zoom map out"
                        disabled={mapZoom <= SATELLITE_MIN_ZOOM}
                        onClick={() => setMapZoom((z) => Math.max(SATELLITE_MIN_ZOOM, z - 1))}
                      >
                        −
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setMapZoom(SATELLITE_DEFAULT_ZOOM);
                          setMapCenter({ lat: locatedAddress.lat, lon: locatedAddress.lon });
                        }}
                      >
                        Reset
                      </Button>
                    </div>
                    <div className="absolute bottom-3 left-3 z-20 max-w-[85%] rounded bg-background/95 px-3 py-2 text-xs shadow">
                      <strong className="block">
                        {pins.length === 1 ? "1 building pin" : `${pins.length} building pins`}
                      </strong>
                      {locatedAddress.matchedAddress}
                    </div>
                    <div className="absolute bottom-3 right-3 z-20 rounded bg-background/95 px-2 py-1 text-[11px] font-medium shadow">
                      Satellite imagery · Esri
                    </div>
                  </>
                )}
              </div>
              {addressError && (
                <p role="alert" className="text-sm text-destructive">
                  {addressError}
                </p>
              )}
              {locateServiceFailed && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={lookupBusy}
                    onClick={() => void locateAddress()}
                  >
                    Retry locate
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={lookupBusy}
                    onClick={() => void locateAddressByCensusFallback()}
                  >
                    Use the Census lookup — I’ll confirm the pin myself
                  </Button>
                </div>
              )}
              {locatedAddress && (
                <div className="rounded-md border border-border bg-muted/40 p-3 text-sm">
                  <p className="font-semibold">Address matched</p>
                  <p className="mt-1">{locatedAddress.matchedAddress}</p>
                  {pins.map((pin, index) => (
                    <p key={index} className="mt-1 text-xs text-muted-foreground">
                      Pin {index + 1}: {pin.lat.toFixed(6)}, {pin.lon.toFixed(6)}
                      {index === 0 && pinVerified
                        ? " · on the building outline (verified)"
                        : index === 0
                          ? " · address point — pin not verified on a building outline"
                          : ""}
                    </p>
                  ))}
                  {pinWarning && (
                    <p role="alert" className="mt-2 text-xs font-medium text-destructive">
                      {pinWarning}
                    </p>
                  )}
                  <p className="mt-2 text-xs text-muted-foreground">
                    Drag a pin onto the correct building — each measurement uses its pin’s final
                    position. Drag the map to look around, scroll to zoom, click to add a pin for
                    another structure, and double-click a pin to remove it.
                  </p>
                </div>
              )}
            </section>
            <Field label="Select Building Type">
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Building type">
                {BUILDING_TYPES.map((type) => {
                  const Icon =
                    type.value === "single_family"
                      ? Home
                      : type.value === "multi_family"
                        ? Building2
                        : Building;
                  const selected = buildingType === type.value;
                  return (
                    <button
                      key={type.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setBuildingType(type.value)}
                      className={`flex flex-col items-center gap-2 rounded-md border px-3 py-4 text-sm font-medium ${
                        selected
                          ? "border-primary bg-primary/5 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:border-primary/50"
                      }`}
                    >
                      <Icon className="size-6" />
                      {type.label}
                    </button>
                  );
                })}
              </div>
            </Field>
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <Checkbox
                checked={includeOutbuilding}
                onCheckedChange={(checked) => setIncludeOutbuilding(checked === true)}
              />
              Include outbuilding
            </label>
            <Button
              disabled={
                busy ||
                lookupBusy ||
                !locatedAddress ||
                pins.length === 0 ||
                (!pinVerified && !pinMovedByUser) ||
                form.address.trim() !== locatedAddress.matchedAddress
              }
              type="submit"
            >
              <Plus />{" "}
              {busy
                ? "Creating…"
                : pins.length > 1
                  ? `Create ${pins.length} reports and measure roofs`
                  : "Create and measure roof"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
