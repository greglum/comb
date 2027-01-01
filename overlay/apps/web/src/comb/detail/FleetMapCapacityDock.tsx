/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ChevronUpIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { cn } from "../../lib/utils";
import type { CombAccount } from "../types";
import { type AccountCapacity, CAPACITY_FILL, CAPACITY_TONE } from "./accountCapacity";
import { clusterSwatchColor, type MapThemePalette } from "./fleetMapPalette";
import { clamp } from "./fleetMapViewport";

export interface CapacityDockAccount {
  readonly account: CombAccount;
  readonly hubId: string;
  readonly colorKey: string;
  readonly label: string;
  readonly activeCount: number;
  readonly capacity: AccountCapacity | null;
}

const FROSTED = "rounded-lg border border-border/40 bg-background/95";
const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
/** The space to the left of the dock, and between it and the zoom buttons. */
const DOCK_GAPS = 24;

function Headroom({ capacity }: { readonly capacity: AccountCapacity | null }) {
  if (capacity === null || capacity.remainingPct === null) {
    return (
      <span className="block text-2xs leading-3.5 text-muted-foreground">
        <span className="sr-only">Remaining limit: </span>
        Unknown
      </span>
    );
  }
  const { remainingPct, tone, resetsIn } = capacity;
  return (
    <span className="flex items-center gap-2 text-2xs leading-3.5 whitespace-nowrap tabular-nums">
      <span
        aria-hidden
        className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/10"
      >
        <span
          className={cn("block h-full rounded-full", CAPACITY_FILL[tone])}
          style={{ width: `${clamp(remainingPct, 0, 100)}%` }}
        />
      </span>
      <span className={CAPACITY_TONE[tone]}>
        {Math.round(remainingPct)}%<span className="sr-only"> left</span>
      </span>
      {resetsIn === null ? null : (
        <span className="text-muted-foreground">
          <span className="sr-only">, resets in </span>
          {resetsIn}
        </span>
      )}
    </span>
  );
}

function AccountPill({
  item,
  selected,
  palette,
  className,
  onSelect,
}: {
  readonly item: CapacityDockAccount;
  readonly selected: boolean;
  readonly palette: MapThemePalette;
  readonly className: string;
  readonly onSelect: () => void;
}) {
  const color = clusterSwatchColor(item.colorKey, palette);
  return (
    <SharedTooltipTrigger
      label={item.capacity === null ? item.label : `${item.label}\n${item.capacity.detail}`}
      className="whitespace-pre-line"
      side="top"
      render={
        <button
          type="button"
          aria-pressed={selected}
          onClick={onSelect}
          className={cn(
            "flex shrink-0 flex-col gap-0.5 rounded-md px-2 py-0.5 text-start hover:bg-accent/50 aria-pressed:bg-foreground/10",
            FOCUS_RING,
            className,
          )}
        />
      }
    >
      <span className="flex min-w-0 items-center gap-2 text-xs leading-4">
        <span
          aria-hidden
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
        <span className="min-w-0 flex-1 truncate text-foreground">{item.label}</span>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {item.activeCount} active
        </span>
      </span>
      <Headroom capacity={item.capacity} />
    </SharedTooltipTrigger>
  );
}

interface DockProps {
  readonly accounts: readonly CapacityDockAccount[];
  readonly selectedId: string | null;
  readonly palette: MapThemePalette;
  readonly onSelectAccount: (account: CapacityDockAccount) => void;
}

/** One button that opens the same accounts upward, for a map too narrow for the strip. */
function CompactDock({ accounts, selectedId, palette, onSelectAccount }: DockProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  /** The panel goes away, and its focus must not fall to the page. */
  const close = () => {
    triggerRef.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document pointerdown to close the compact popover on outside clicks
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open || event.key !== "Escape") return;
    // The map would clear its selection with the same key.
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  return (
    <div
      ref={containerRef}
      className="absolute bottom-3 left-3 z-10"
      onKeyDown={onKeyDown}
      onBlur={({ currentTarget, relatedTarget }) => {
        // Safari does not focus a pressed button, so no target says nothing about where it went.
        if (relatedTarget !== null && !currentTarget.contains(relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex h-8 items-center gap-2 px-3 text-xs text-foreground tabular-nums",
          FROSTED,
          FOCUS_RING,
        )}
      >
        Accounts · {accounts.length}
        <ChevronUpIcon
          aria-hidden
          className={cn("size-3 text-muted-foreground", open && "rotate-180")}
        />
      </button>
      {open ? (
        <div
          id={panelId}
          role="group"
          aria-label="Account limits"
          className={cn(
            "absolute bottom-full left-0 mb-2 flex max-h-60 w-56 flex-col gap-1 overflow-y-auto p-1",
            FROSTED,
            "border-border/50 bg-background/95 shadow-sm",
          )}
        >
          {accounts.map((item) => (
            <AccountPill
              key={item.hubId}
              item={item}
              selected={selectedId === item.hubId}
              palette={palette}
              className="w-full"
              onSelect={() => {
                close();
                onSelectAccount(item);
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** What every account has left, at the lower left of the map. */
export function FleetMapCapacityDock({
  compact,
  maxRightInset,
  accounts,
  selectedId,
  palette,
  onSelectAccount,
}: DockProps & {
  /** The map is too narrow for the strip. */
  readonly compact: boolean;
  /** The width at the right that the zoom buttons take. */
  readonly maxRightInset: number;
}) {
  if (accounts.length === 0) return null;
  if (compact) {
    return (
      <CompactDock
        accounts={accounts}
        selectedId={selectedId}
        palette={palette}
        onSelectAccount={onSelectAccount}
      />
    );
  }
  return (
    <div
      role="group"
      aria-label="Account limits"
      data-comb-dock-fade
      className={cn(
        "absolute bottom-3 left-3 z-10 flex h-11 items-center gap-1 overflow-x-auto px-1",
        // The app slims only vertical scrollbars, and a full-size one covers the limits.
        "[&::-webkit-scrollbar]:h-1.5",
        FROSTED,
      )}
      style={{ maxWidth: `calc(100% - ${maxRightInset + DOCK_GAPS}px)` }}
    >
      {accounts.map((item) => (
        <AccountPill
          key={item.hubId}
          item={item}
          selected={selectedId === item.hubId}
          palette={palette}
          className="w-[172px]"
          onSelect={() => onSelectAccount(item)}
        />
      ))}
    </div>
  );
}
