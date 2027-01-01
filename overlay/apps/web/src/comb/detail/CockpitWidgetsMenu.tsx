/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { LayoutGridIcon } from "lucide-react";
import { useId } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../../components/ui/popover";
import { Switch } from "../../components/ui/switch";
import {
  COCKPIT_WIDGETS,
  type CockpitWidgetDefinition,
  type CockpitWidgetId,
  type CockpitWidgetsState,
  hasWidgetOverrides,
  isWidgetChosen,
  resolveVisibleWidgets,
  type WidgetAvailability,
} from "./cockpitWidgets";

/** Why a widget has nothing to show. Only `missing` means its file is known not to exist. */
export type WidgetUnavailableReason = "missing" | "unavailable" | "loading";

const REASON_LABEL: Readonly<Record<WidgetUnavailableReason, string>> = {
  missing: "Collector not configured",
  unavailable: "Unavailable",
  loading: "Loading…",
};

function WidgetRow({
  widget,
  checked,
  hint,
  disabled,
  onToggle,
}: {
  readonly widget: CockpitWidgetDefinition;
  readonly checked: boolean;
  /** Takes the place of the description when the widget has nothing to show. */
  readonly hint: string | null;
  readonly disabled: boolean;
  readonly onToggle: (id: CockpitWidgetId) => void;
}) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <li>
      <label className="flex items-center justify-between gap-3 py-1.5">
        <span className="flex min-w-0 flex-col">
          <span id={labelId} className="text-xs font-medium text-foreground">
            {widget.label}
          </span>
          <span id={descriptionId} className="text-2xs text-muted-foreground">
            {hint ?? widget.description}
          </span>
        </span>
        <Switch
          size="sm"
          checked={checked}
          disabled={disabled}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          onCheckedChange={() => onToggle(widget.id)}
        />
      </label>
    </li>
  );
}

/** Chooses what the Overview deck shows. Each change applies at once. */
export function CockpitWidgetsMenu({
  widgets: { preferences, locked, toggle, reset },
  availability,
  unavailableReasons = {},
  open,
  onOpenChange,
}: {
  readonly widgets: CockpitWidgetsState;
  readonly availability: WidgetAvailability;
  /** Without a reason, a widget that cannot be shown is only called unavailable. */
  readonly unavailableReasons?: Readonly<Partial<Record<CockpitWidgetId, WidgetUnavailableReason>>>;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const customized = hasWidgetOverrides(preferences);
  const visibleCount = resolveVisibleWidgets(preferences, availability).length;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={<Button type="button" size="xs" variant="ghost-muted" />}>
        <LayoutGridIcon aria-hidden />
        Widgets
        {customized ? (
          <Badge size="sm" variant="secondary">
            <span className="tabular-nums">
              {visibleCount}
              <span className="sr-only"> shown</span>
            </span>
          </Badge>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" padding="compact">
        <div className="flex w-66 flex-col gap-1">
          <PopoverTitle>Widgets</PopoverTitle>
          {locked ? (
            <p className="text-2xs text-muted-foreground">
              These choices were saved by a newer version of Comb and cannot be changed here.
            </p>
          ) : null}
          <ul className="flex flex-col">
            {COCKPIT_WIDGETS.map((widget) => {
              const available = widget.available(availability);
              return (
                <WidgetRow
                  key={widget.id}
                  widget={widget}
                  checked={isWidgetChosen(preferences, widget)}
                  hint={
                    available ? null : REASON_LABEL[unavailableReasons[widget.id] ?? "unavailable"]
                  }
                  disabled={locked || !available}
                  onToggle={toggle}
                />
              );
            })}
          </ul>
          <div className="flex justify-end border-t border-border/40 pt-2">
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={locked || !customized}
              onClick={reset}
            >
              Reset defaults
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
