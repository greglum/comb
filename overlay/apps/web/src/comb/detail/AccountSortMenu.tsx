/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import { ArrowUpDownIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { ACCOUNT_SORT_LABELS, ACCOUNT_SORTS, type AccountSort } from "./accountSort";

/** An icon alone, because the narrowest panel has no room for the name of the order. */
export function AccountSortMenu({
  sort,
  onSortChange,
}: {
  readonly sort: AccountSort;
  readonly onSortChange: (sort: AccountSort) => void;
}) {
  const label = `Sort accounts: ${ACCOUNT_SORT_LABELS[sort]}`;
  return (
    <Menu>
      <SharedTooltipTrigger
        label={label}
        side="top"
        render={
          <MenuTrigger
            aria-label={label}
            render={
              <Button size="icon-xs" variant={sort === "default" ? "ghost-muted" : "secondary"} />
            }
          />
        }
      >
        <ArrowUpDownIcon aria-hidden />
      </SharedTooltipTrigger>
      <MenuPopup align="end" className="w-52">
        <MenuGroup>
          <MenuGroupLabel>Sort accounts</MenuGroupLabel>
          <MenuRadioGroup aria-label="Sort accounts" value={sort} onValueChange={onSortChange}>
            {ACCOUNT_SORTS.map((each) => (
              <MenuRadioItem key={each} value={each} closeOnClick>
                <span className="flex items-center justify-between gap-3">
                  <span>{ACCOUNT_SORT_LABELS[each]}</span>
                  <MenuRadioItemIndicator />
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
