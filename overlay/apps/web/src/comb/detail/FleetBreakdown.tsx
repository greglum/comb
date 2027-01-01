/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { cn } from "../../lib/utils";
import type { Groups, RankedGroups } from "./fleetOverview";
import type { CapacityOf } from "./fleetMapTypes";
import { stamp, type DateRange } from "./FleetDates";

/** When a row's threads were last active, scaled to its own peak. The previous period comes first. */
function Trend({
  before,
  bars,
}: {
  readonly before: readonly number[];
  readonly bars: readonly number[];
}) {
  const all = [...before, ...bars];
  const peak = Math.max(1, ...all);
  return (
    <span aria-hidden className="mt-1 flex h-4 items-end gap-px">
      {all.map((count, i) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- each place in the row is a fixed part of the dates
          key={i}
          className={cn("flex-1 rounded-t-xs bg-(--comb-capacity-ink)", count > 0 && "min-h-0.5")}
          style={{ height: `${(100 * count) / peak}%`, opacity: i < before.length ? 0.13 : 0.55 }}
        />
      ))}
    </span>
  );
}

export function FleetBreakdown({
  rows,
  groups,
  prior,
  period,
  incomplete,
  capacityOf,
  className,
  onDrill,
}: {
  readonly rows: RankedGroups;
  readonly groups: Groups;
  readonly prior: Groups | null;
  readonly period: DateRange | null;
  /** Why the prior counts may be too low, which also leaves out the change between periods. */
  readonly incomplete: string | null;
  readonly capacityOf: CapacityOf;
  readonly className: string;
  readonly onDrill: (key: string, prior: boolean) => void;
}) {
  // Out of the JSX, which React Compiler caches together with `onDrill`.
  const capacities = rows.map(({ account }) => (account && !prior ? capacityOf(account) : null));
  return (
    <div
      data-history-spot="list"
      role="group"
      aria-label="Totals"
      tabIndex={-1}
      className={cn(
        "min-h-0 flex-1 overflow-y-auto p-1 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        className,
      )}
    >
      {period ? (
        <p className="px-2 py-1 text-muted-foreground">
          Previous · {stamp(period[0])} – {stamp(period[1])}
        </p>
      ) : null}
      {incomplete ? <p className="px-2 py-1 text-foreground">{incomplete}</p> : null}
      {prior ? (
        <div className="flex justify-end gap-4 px-2 py-1 text-muted-foreground">
          <span>Selected</span>
          <span>Previous</span>
        </div>
      ) : null}
      {rows.map(({ key, label }, i) => {
        const row = groups.get(key);
        const count = row?.count ?? 0;
        const before = prior?.get(key)?.count ?? 0;
        const capacity = capacities[i];
        const earlier = prior?.get(key)?.trend;
        // A group that only one period has still leaves the other one its half of the axis.
        const empty = Array<number>((row?.trend ?? earlier ?? []).length).fill(0);
        return (
          <div key={key} className="flex items-center gap-1">
            <button
              type="button"
              data-history-spot={`group:${key}`}
              disabled={!count}
              className="min-w-0 flex-1 rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => onDrill(key, false)}
            >
              <span className="flex items-center gap-2 text-sm">
                <span className="flex-1 truncate">{label}</span>
                <span className="tabular-nums">{count.toLocaleString()}</span>
              </span>
              {prior ? (
                incomplete ? null : (
                  <span className="text-muted-foreground">
                    {count === before
                      ? "Unchanged"
                      : count > before
                        ? `Up ${count - before}`
                        : `Down ${before - count}`}
                  </span>
                )
              ) : (
                <span className="text-muted-foreground">
                  {row?.active ?? 0} live · {row?.agents ?? 0}{" "}
                  {row?.agents === 1 ? "subagent" : "subagents"}
                  {capacity ? " · " + capacity.label + " now" : ""}
                </span>
              )}
              <Trend before={prior ? (earlier ?? empty) : []} bars={row?.trend ?? empty} />
            </button>
            {prior ? (
              <button
                type="button"
                aria-label={label + " previous period, " + before + " threads"}
                data-history-spot={`prior:${key}`}
                disabled={!before}
                className="min-w-14 rounded-md px-2 py-2 text-right text-muted-foreground tabular-nums hover:bg-accent focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onDrill(key, true)}
              >
                {before.toLocaleString()}
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
