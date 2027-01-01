/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { XIcon } from "lucide-react";
import type { MouseEvent } from "react";

import { Button } from "../../components/ui/button";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { textDirection } from "../../textDirection";
import { buildFacetIndex } from "../controls/queueSuggestions";
import { BUILT_IN_CUTS } from "../cuts";
import type { CombData } from "../host";
import { DIMENSION_LABELS } from "../labels";
import { CombFacetIcon } from "../marks";

/** Filtering removes the pressed button. A keyboard user stays in the pane it was in. */
function keepFocusInPane({ currentTarget }: MouseEvent<HTMLElement>) {
  if (currentTarget !== document.activeElement) return;
  currentTarget.closest<HTMLElement>('[data-comb-column="detail"]')?.focus({ preventScroll: true });
}

function PickedFilter({
  dimension,
  keys,
  providers,
  labelOf,
  onLift,
}: {
  readonly dimension: "account" | "project";
  readonly keys: ReadonlyArray<string>;
  readonly providers?: CombData["providers"];
  readonly labelOf: (key: string) => string;
  /** Lifts a key that is picked alone, and would narrow to it among several. */
  readonly onLift: (key: string) => void;
}) {
  const [only] = keys;
  if (only === undefined) return null;
  const text = keys.map(labelOf).join(", ");
  const body = (
    <>
      <span className="text-muted-foreground">{DIMENSION_LABELS[dimension]}</span>
      {keys.length === 1 ? (
        <CombFacetIcon dimension={dimension} value={only} providers={providers} />
      ) : null}
      <SharedTooltipTrigger
        label={text}
        side="bottom"
        render={<span dir={textDirection(text)} className="max-w-48 truncate" />}
      >
        {text}
      </SharedTooltipTrigger>
    </>
  );
  if (keys.length > 1) {
    return <span className="flex min-w-0 items-center gap-1.5 px-1 text-foreground">{body}</span>;
  }
  return (
    <Button
      size="xs"
      variant="secondary"
      aria-label={`Remove filter ${DIMENSION_LABELS[dimension]}: ${text}`}
      onClick={(event) => {
        keepFocusInPane(event);
        onLift(only);
      }}
    >
      {body}
      <XIcon aria-hidden />
    </Button>
  );
}

/** Names what narrows the Overview, also when no card has a row left to unpick. */
export function OverviewFilters({
  data,
  activeAccounts,
  activeProjects,
  totalActive,
  onFilterAccount,
  onFilterProject,
  onClear,
}: {
  readonly data: CombData;
  readonly activeAccounts: ReadonlyArray<string>;
  readonly activeProjects: ReadonlyArray<string>;
  readonly totalActive: number;
  readonly onFilterAccount: (accountKey: string) => void;
  readonly onFilterProject: (projectKey: string) => void;
  readonly onClear: () => void;
}) {
  // Any cut will do: it only matters to the labels of agent families.
  const { labelsByDimension } = buildFacetIndex(
    data.threads,
    data.now,
    BUILT_IN_CUTS[0]!,
    data.availableAccounts,
  );
  return (
    <div
      role="group"
      aria-label="Overview filters"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground"
    >
      <span className="tabular-nums">Filtered view · {totalActive} active</span>
      <PickedFilter
        dimension="account"
        keys={activeAccounts}
        providers={data.providers}
        labelOf={(key) => labelsByDimension.get("account")?.get(key) ?? "not loaded"}
        onLift={onFilterAccount}
      />
      <PickedFilter
        dimension="project"
        keys={activeProjects}
        labelOf={(key) =>
          labelsByDimension.get("project")?.get(key) ??
          data.projectsByKey.get(key)?.title ??
          "not loaded"
        }
        onLift={onFilterProject}
      />
      <div className="ms-auto">
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={(event) => {
            keepFocusInPane(event);
            onClear();
          }}
        >
          Clear filters
        </Button>
      </div>
    </div>
  );
}
