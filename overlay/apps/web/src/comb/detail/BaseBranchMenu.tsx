/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { trimAsciiWhitespace } from "@t3tools/contracts/baseSchemas";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import { useState } from "react";

import { shouldIncludeBranchPickerItem } from "../../components/BranchToolbar.logic";
import {
  MenuItem,
  MenuItemDetail,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSearchInput,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "../../components/ui/menu";
import { usePaginatedBranches } from "../../state/queries";
import type { LiveLaunchWorkspace } from "../launch/useLaunchWorkspace";

interface BaseBranchMenuProps {
  readonly target: LiveLaunchWorkspace["branchesTarget"];
  readonly selected: string | null;
  readonly onSelect: (branch: string) => void;
}

const count = (value: number) => value.toLocaleString("en-US");

/** Mounted only while its menu is open, so closing it drops the search and its query. */
function BaseBranchChoices({ target, selected, onSelect }: BaseBranchMenuProps) {
  const [search, setSearch] = useState("");
  const query = sanitizeNewRefName(search);
  // Without a search this is the request the default branch already reads, not a second one.
  const branches = usePaginatedBranches({
    environmentId: target?.environmentId ?? null,
    cwd: target?.cwd ?? null,
    query,
  });
  const loading =
    target !== null &&
    (branches.isLoadingFirstPage || (branches.data === null && branches.error === null));
  // The last rows stay until the answer arrives, so drop those the new search rules out.
  const normalizedQuery = trimAsciiWhitespace(search).toLowerCase();
  const matches = branches.refs
    .map((ref) => ref.name)
    .filter((itemValue) =>
      shouldIncludeBranchPickerItem({
        itemValue,
        normalizedQuery,
        createBranchItemValue: null,
        checkoutPullRequestItemValue: null,
      }),
    );
  const names =
    query === "" && selected !== null && !matches.includes(selected)
      ? [selected, ...matches]
      : matches;

  const status = () => {
    if (target === null) return "Connect to this environment to see its branches.";
    if (branches.error !== null) return branches.error;
    if (loading) return query === "" ? "Loading branches…" : "Searching…";
    if (matches.length === 0) return query === "" ? "No branches found" : "No matching branches";
    if (branches.data?.nextCursor == null) return null;
    if (branches.isFetchingNextPage) return "Loading more…";
    return `Showing ${count(names.length)} of ${count(branches.data.totalCount)} ${query === "" ? "branches" : "matches"}`;
  };

  return (
    <>
      <MenuSearchInput
        autoFocus
        render={<MenuPrimitive.Input />}
        busy={loading}
        dir="ltr"
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
        placeholder="Search branches"
        aria-label="Search branches"
      />
      <MenuPrimitive.List>
        <div className="max-h-56 overflow-y-auto overscroll-contain">
          <MenuRadioGroup value={selected ?? ""} onValueChange={(value: string) => onSelect(value)}>
            {names.map((name) => (
              <MenuRadioItem key={name} value={name} closeOnClick>
                <span dir="ltr" className="block truncate">
                  {name}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
          {!loading && branches.data?.nextCursor != null ? (
            <MenuItem closeOnClick={false} onClick={branches.loadNext}>
              Load more
            </MenuItem>
          ) : null}
        </div>
      </MenuPrimitive.List>
      <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground empty:hidden">
        {status()}
      </p>
    </>
  );
}

export function BaseBranchMenu(props: BaseBranchMenuProps) {
  return (
    <MenuPrimitive.FilterProvider filter={null} autoHighlight>
      <MenuSub closeParentOnEsc>
        <MenuSubTrigger>
          <span className="shrink-0">Base branch</span>
          <MenuItemDetail>
            <span dir="ltr" className="block max-w-32 truncate">
              {props.selected ?? "Pick one"}
            </span>
          </MenuItemDetail>
        </MenuSubTrigger>
        <MenuSubPopup className="w-72">
          <BaseBranchChoices {...props} />
        </MenuSubPopup>
      </MenuSub>
    </MenuPrimitive.FilterProvider>
  );
}
