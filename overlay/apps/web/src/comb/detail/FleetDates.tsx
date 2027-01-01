/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { Slider } from "@base-ui/react/slider";
import { useState } from "react";
import { Button } from "../../components/ui/button";

export type DateRange = readonly [number, number];
const DAY = 86400000;
export function dayOf(at: number) {
  const date = new Date(at);
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
export const stamp = (day: number) => dateFormat.format(day * DAY);

export function FleetDates({
  histogram,
  children,
  min,
  max,
  range,
  onChange,
}: {
  readonly children?: React.ReactNode;
  readonly histogram?: readonly number[];
  readonly min: number;
  readonly max: number;
  readonly range: DateRange | null;
  readonly onChange: (range: DateRange | null) => void;
}) {
  const [draft, setDraft] = useState<DateRange | null>(null);
  const bounds = draft ?? range;
  const start = Math.min(max, Math.max(min, bounds?.[0] ?? min));
  const end = Math.max(min, Math.min(max, bounds?.[1] ?? max));
  // The slider ends where the history does, but the dates are the picked ones, also outside it.
  const [from, to] = bounds ?? [-Infinity, Infinity];
  const first = from === -Infinity ? Math.min(min, to) : from;
  const last = to === Infinity ? Math.max(max, from) : to;
  const peak = Math.max(1, ...(histogram ?? []));
  return (
    <div className="flex min-w-0 flex-1 basis-72 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="tabular-nums">
        {histogram ? "Last activity · " : null}
        {stamp(first)} – {stamp(last)}
      </span>
      {children}
      <Slider.Root
        aria-label="Last activity"
        className={histogram ? "order-last basis-full" : "min-w-24 flex-1"}
        value={[start, end]}
        min={min}
        max={Math.max(min + 1, max)}
        disabled={min === max}
        minStepsBetweenValues={0}
        thumbCollisionBehavior="none"
        onValueChange={(v) => setDraft([v[0]!, v[1]!])}
        onValueCommitted={(v) => {
          setDraft(null);
          onChange(
            v[0] === min && v[1] === max
              ? null
              : [v[0] === min ? -Infinity : v[0]!, v[1] === max ? Infinity : v[1]!],
          );
        }}
      >
        {histogram ? (
          <div aria-hidden className="pointer-events-none mx-2 -mb-2 flex h-7 items-end gap-px">
            {histogram.map((count, i) => (
              <span
                key={min + Math.floor((i * (max - min + 1)) / histogram.length)}
                className="flex-1 rounded-t-xs bg-(--comb-capacity-ink)"
                style={{
                  height: (100 * count) / peak + "%",
                  opacity:
                    min + ((i + 1) * (max - min + 1)) / histogram.length <= start ||
                    min + (i * (max - min + 1)) / histogram.length > end
                      ? 0.13
                      : 0.55,
                }}
              />
            ))}
          </div>
        ) : null}
        <Slider.Control className="mx-2 flex h-7 cursor-pointer touch-none items-center">
          <Slider.Track className="relative h-1 w-full rounded-full bg-muted">
            <Slider.Indicator className="rounded-full bg-(--comb-capacity-ink)" />
            {["Start date", "End date"].map((name, i) => (
              <Slider.Thumb
                key={name}
                index={i}
                aria-label={name}
                getAriaValueText={(_, n) => stamp(n)}
                className="size-3 rounded-full border border-background bg-foreground shadow-sm outline-none before:absolute before:-inset-2 focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
              />
            ))}
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>
      <Button
        size="xs"
        variant="ghost-muted"
        className="ms-auto"
        disabled={range === null}
        onClick={() => onChange(null)}
      >
        All dates
      </Button>
    </div>
  );
}
