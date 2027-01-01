/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { cn } from "../../lib/utils";
import { STATE_LABELS } from "../labels";
import { StateMark } from "../marks";
import { LIVE_STATES, type CombCounts, type LiveState } from "../types";

/**
 * Below the width they all need, the numbers give way to the marks, so no button is cut off or
 * pushed out. Applies only inside a `@container/counts`.
 */
const NUMBERS_FROM = [
  [96, "@max-[6rem]/counts:hidden"],
  [128, "@max-[8rem]/counts:hidden"],
  [160, "@max-[10rem]/counts:hidden"],
  [Infinity, "@max-[12rem]/counts:hidden"],
] as const;

/** Close to what is drawn: each button's padding, mark and digits, and the gap after it. */
const widthOf = (count: number) => 26 + String(count).length * 7.5;

/** What is going on, live in the title bar. Pressing one shows only those; again shows all. */
export function StatusCounts({
  counts,
  states = LIVE_STATES,
  picked,
  onPick,
}: {
  counts: CombCounts;
  states?: ReadonlyArray<LiveState>;
  picked: LiveState | null;
  onPick: (state: LiveState | null) => void;
}) {
  const shown = LIVE_STATES.filter(
    (state) => states.includes(state) && (counts[state] > 0 || state === picked),
  );
  if (shown.length === 0) {
    if (states !== LIVE_STATES) return null;
    return <span className="text-xs text-sidebar-muted-foreground">All clear</span>;
  }
  const needed = shown.reduce((sum, state) => sum + widthOf(counts[state]), 0);
  const numbers = NUMBERS_FROM.find(([width]) => needed <= width)?.[1];
  // Where even the marks do not all fit, the last in line go whole, so none is cut off. The picked
  // one always shows, or nothing would say what narrows the list.
  const inLine = shown.toSorted((a, b) => Number(b === picked) - Number(a === picked));
  return (
    <ToggleGroup
      aria-label="Show only"
      variant="default"
      size="xs"
      value={picked === null ? [] : [picked]}
      onValueChange={([next]) => onPick(LIVE_STATES.find((state) => state === next) ?? null)}
    >
      {shown.map((state) => (
        <SharedTooltipTrigger
          key={state}
          label={STATE_LABELS[state]}
          side="bottom"
          render={
            <Toggle
              value={state}
              className={cn(
                inLine.indexOf(state) === 1 && "@max-[3.625rem]/counts:hidden",
                inLine.indexOf(state) === 2 && "@max-[5.5rem]/counts:hidden",
                inLine.indexOf(state) === 3 && "@max-[7.375rem]/counts:hidden",
              )}
              aria-label={`${STATE_LABELS[state]}: ${counts[state]}`}
            />
          }
        >
          <span className="flex items-center gap-0.5 text-xs tabular-nums">
            <StateMark state={state} />
            <span className={numbers}>{counts[state]}</span>
          </span>
        </SharedTooltipTrigger>
      ))}
    </ToggleGroup>
  );
}
