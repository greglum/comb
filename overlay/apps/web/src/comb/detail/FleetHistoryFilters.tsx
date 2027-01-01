/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { ListFilterIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuPopup,
  MenuSearchInput,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../../components/ui/menu";
import type { CombData } from "../host";
import { CombFacetIcon } from "../marks";
import type { DateRange } from "./FleetDates";
import {
  dimensions,
  toggleFilter,
  type Dimension,
  type FilterMode,
  type HistoryFilters,
  type historyResults,
} from "./fleetHistoryModel";
import {
  deleteHistoryView,
  MAX_VIEW_NAME,
  MAX_VIEWS,
  saveHistoryView,
  useHistoryViews,
} from "./fleetHistoryViews";

const LABELS: Readonly<Record<Dimension, string>> = {
  provider: "Provider",
  account: "Account",
  project: "Project",
  model: "Model",
  state: "State",
  agent: "Agent type",
  reason: "Attention reason",
  branch: "Branch",
  tag: "Tag",
  environment: "Environment",
  pr: "Pull request",
};
const SEARCH_ABOVE = 8;
const MAX_OPTIONS = 50;
const MAX_CHIPS = 6;

interface Props {
  readonly facets: ReturnType<typeof historyResults>["facets"];
  readonly providers: CombData["providers"] | undefined;
  readonly filters: HistoryFilters;
  readonly onChange: (next: HistoryFilters) => void;
  readonly range: DateRange | null;
  readonly onRange: (range: DateRange | null) => void;
}

export function FleetHistoryFilters({
  facets,
  providers,
  filters,
  onChange,
  range,
  onRange,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // The button that was pressed goes away, so focus needs somewhere to land.
  const remove = (next: HistoryFilters) => {
    trigger.current?.focus();
    onChange(next);
  };
  const chips = dimensions.flatMap((d) =>
    (["any", "none"] as const).flatMap((mode) =>
      (filters[d]?.[mode] ?? []).map((key) => ({ d, mode, key })),
    ),
  );
  const shown = expanded ? chips : chips.slice(0, MAX_CHIPS);
  return (
    <>
      <Menu>
        <MenuTrigger ref={trigger} render={<Button size="sm" variant="ghost" />}>
          <ListFilterIcon />
          Filter
        </MenuTrigger>
        <MenuPopup align="end" className="w-48">
          {dimensions.map((d) => (
            <FieldMenu key={d} field={(facets.get(d)?.size ?? 0) > SEARCH_ABOVE}>
              <MenuSubTrigger disabled={!facets.get(d)?.size}>{LABELS[d]}</MenuSubTrigger>
              <MenuSubPopup className="w-64">
                <FilterOptions
                  d={d}
                  facets={facets}
                  providers={providers}
                  filters={filters}
                  onChange={onChange}
                />
              </MenuSubPopup>
            </FieldMenu>
          ))}
          <MenuSeparator />
          <FieldMenu field>
            <MenuSubTrigger>Saved views</MenuSubTrigger>
            <MenuSubPopup className="w-64">
              <SavedViews filters={filters} onChange={onChange} range={range} onRange={onRange} />
            </MenuSubPopup>
          </FieldMenu>
        </MenuPopup>
      </Menu>
      {shown.map(({ d, mode, key }) => {
        const label = facets.get(d)?.get(key)?.label ?? LABELS[d];
        const text = `${LABELS[d]}${mode === "none" ? " is not" : ":"} ${label}`;
        return (
          <Button
            key={`${d}:${mode}:${key}`}
            aria-label={`Remove filter ${text}`}
            size="xs"
            variant="secondary"
            onClick={() => remove(toggleFilter(filters, d, key, mode))}
          >
            <CombFacetIcon dimension={d} value={key} providers={providers} />
            <span className="max-w-44 truncate">{mode === "none" ? `Not ${label}` : label}</span>
            <XIcon />
          </Button>
        );
      })}
      {chips.length > MAX_CHIPS ? (
        <Button
          aria-expanded={expanded}
          size="xs"
          variant="ghost-muted"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show fewer" : `+${chips.length - MAX_CHIPS} more`}
        </Button>
      ) : null}
      {chips.length > 1 ? (
        <Button size="xs" variant="ghost-muted" onClick={() => remove({})}>
          Clear filters
        </Button>
      ) : null}
    </>
  );
}

/** A submenu with a text field needs its own filter scope, or the keyboard cannot reach the field. */
function FieldMenu({ field, children }: { readonly field: boolean; readonly children: ReactNode }) {
  const submenu = <MenuSub>{children}</MenuSub>;
  return field ? (
    <MenuPrimitive.FilterProvider filter={null}>{submenu}</MenuPrimitive.FilterProvider>
  ) : (
    submenu
  );
}

// Mounted only while its submenu is open, so closed menus never sort their options.
function FilterOptions({
  d,
  facets,
  providers,
  filters,
  onChange,
}: Pick<Props, "facets" | "providers" | "filters" | "onChange"> & { readonly d: Dimension }) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<FilterMode>("any");
  const options = [...(facets.get(d) ?? [])].sort((a, b) => b[1].count - a[1].count);
  const text = query.trim().toLowerCase();
  const found = text
    ? options.filter(([, { label }]) => label.toLowerCase().includes(text))
    : options;
  const chosen = new Set(filters[d]?.[mode]);
  const other = new Set(filters[d]?.[mode === "any" ? "none" : "any"]);
  const visible = found.slice(0, MAX_OPTIONS);
  const choices = (
    <>
      <MenuCheckboxItem
        variant="switch"
        checked={mode === "none"}
        onCheckedChange={(exclude) => setMode(exclude ? "none" : "any")}
      >
        Exclude
      </MenuCheckboxItem>
      <MenuSeparator />
      {visible.map(([key, { label, count }]) => (
        <MenuCheckboxItem
          key={key}
          checked={chosen.has(key)}
          onCheckedChange={() => onChange(toggleFilter(filters, d, key, mode))}
        >
          <span className="flex min-w-0 items-center">
            <span className="flex min-w-0 items-center gap-2">
              <CombFacetIcon dimension={d} value={key} providers={providers} />
              <span className="truncate">{label}</span>
            </span>
            <MenuItemDetail>
              {other.has(key) ? (mode === "any" ? "Excluded" : "Included") : count.toLocaleString()}
            </MenuItemDetail>
          </span>
        </MenuCheckboxItem>
      ))}
      {found.length === 0 ? <MenuItem disabled>No matches</MenuItem> : null}
      {found.length > visible.length ? (
        <MenuItem disabled>
          {(found.length - visible.length).toLocaleString()} more, search to find them
        </MenuItem>
      ) : null}
    </>
  );
  if (options.length <= SEARCH_ABOVE) return choices;
  return (
    <>
      <MenuSearchInput
        autoFocus
        render={<MenuPrimitive.Input />}
        aria-label={`Search ${LABELS[d].toLowerCase()} options`}
        placeholder="Search…"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <MenuPrimitive.List>{choices}</MenuPrimitive.List>
    </>
  );
}

function SavedViews({ filters, onChange, range, onRange }: Omit<Props, "facets" | "providers">) {
  const views = useHistoryViews();
  const [name, setName] = useState("");
  const trimmed = name.trim();
  const replaces = views.some((view) => view.name === trimmed);
  const full = views.length >= MAX_VIEWS && !replaces;
  const save = () => {
    if (!trimmed || full) return;
    saveHistoryView({ name: trimmed, filters, range });
    setName("");
  };
  return (
    <>
      <div className="p-1">
        <Input
          autoFocus
          render={<MenuPrimitive.Input />}
          size="sm"
          aria-label="View name"
          placeholder="Name this view…"
          maxLength={MAX_VIEW_NAME}
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          onKeyDown={(event) => {
            const onItem = event.currentTarget.hasAttribute("aria-activedescendant");
            if (event.key === "Enter" && !onItem && !event.nativeEvent.isComposing) {
              event.preventDefault();
              save();
            }
          }}
        />
      </div>
      <MenuPrimitive.List>
        <MenuItem closeOnClick={false} disabled={!trimmed || full} onClick={save}>
          {full ? "Delete a view to save another" : replaces ? "Replace view" : "Save current view"}
        </MenuItem>
        {views.length ? (
          <>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>Load</MenuGroupLabel>
              {views.map((view) => (
                <MenuItem
                  key={view.name}
                  onClick={() => {
                    onChange(view.filters);
                    onRange(view.range);
                  }}
                >
                  <span className="truncate">{view.name}</span>
                </MenuItem>
              ))}
            </MenuGroup>
            <MenuSeparator />
            <MenuSub>
              <MenuSubTrigger>Delete view</MenuSubTrigger>
              <MenuSubPopup className="w-56">
                {views.map((view) => (
                  <MenuItem
                    key={view.name}
                    variant="destructive"
                    closeOnClick={false}
                    onClick={() => deleteHistoryView(view.name)}
                  >
                    <span className="truncate">{view.name}</span>
                  </MenuItem>
                ))}
              </MenuSubPopup>
            </MenuSub>
          </>
        ) : null}
      </MenuPrimitive.List>
    </>
  );
}
