import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { lookupMiamiDadeFolio } from "@/lib/permit-parcel.functions";

const CONFIDENCE = {
  high: "Address and ZIP match",
  medium: "Address matches, ZIP not compared",
  low: "Needs your review",
} as const;

export interface FolioUseDetails {
  ownerName?: string;
  mailingAddress?: string;
}

/** Suggests a Miami-Dade folio for an address; the user always picks and confirms it. */
export function FolioLookup({
  address,
  onUse,
}: {
  address: string;
  onUse: (folio: string, details?: FolioUseDetails) => void;
}) {
  const lookup = useServerFn(lookupMiamiDadeFolio);
  // Starts from the job's property address; editable because some jobs have none saved.
  const [value, setValue] = useState(address);
  useEffect(() => setValue(address), [address]);
  const search = useMutation({ mutationFn: () => lookup({ data: { address: value } }) });
  const result = search.data;
  return (
    <div className="mt-2 text-xs">
      <label
        className="mb-1 block font-medium text-muted-foreground"
        htmlFor="folio-lookup-address"
      >
        Property address to look up
      </label>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <Input
          id="folio-lookup-address"
          value={value}
          maxLength={250}
          placeholder="Street address, city, ZIP"
          onChange={(event) => setValue(event.target.value)}
        />
        <Button
          type="button"
          variant="outline"
          disabled={value.trim().length < 5 || search.isPending}
          onClick={() => search.mutate()}
        >
          <Search /> {search.isPending ? "Searching…" : "Look up folio"}
        </Button>
      </div>
      {search.isError && (
        <p role="alert" className="mt-2 text-destructive">
          The lookup could not run. Enter the folio by hand.
        </p>
      )}
      {result && "error" in result && (
        <p role="alert" className="mt-2 text-destructive">
          {result.error}
        </p>
      )}
      {result && "status" in result && (
        <div className="mt-2 rounded-md border border-border p-3">
          <p className="font-medium text-foreground">{result.message}</p>
          <ul className="mt-2 grid gap-2">
            {result.candidates.map((candidate) => (
              <li
                key={candidate.folio}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2"
              >
                <span className="min-w-0">
                  <span className="block font-mono text-foreground">{candidate.folio}</span>
                  <span className="block truncate text-muted-foreground">
                    {candidate.siteAddress}, {candidate.city} {candidate.zip.slice(0, 5)}
                    {candidate.condo ? " · condo unit" : ""} · {CONFIDENCE[candidate.confidence]}
                  </span>
                  {candidate.ownerName ? (
                    <span className="block truncate text-muted-foreground">
                      Owner of record: {candidate.ownerName}
                    </span>
                  ) : null}
                </span>
                <span className="flex flex-col gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={`Use folio ${candidate.folio}`}
                    onClick={() => onUse(candidate.folio)}
                  >
                    Use folio
                  </Button>
                  {candidate.ownerName || candidate.mailingAddress ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      aria-label={`Use folio ${candidate.folio} with owner and mailing address`}
                      onClick={() =>
                        onUse(candidate.folio, {
                          ...(candidate.ownerName ? { ownerName: candidate.ownerName } : {}),
                          ...(candidate.mailingAddress
                            ? { mailingAddress: candidate.mailingAddress }
                            : {}),
                        })
                      }
                    >
                      Use folio, owner &amp; mailing
                    </Button>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted-foreground">
            Source: {result.source}. A suggestion only — confirm it against the property
            appraiser&apos;s record. The legal description is not available from this source.
          </p>
        </div>
      )}
    </div>
  );
}
