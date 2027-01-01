import { useState } from "react";

import type { GroupExpansion, CombSettings } from "../combSettings";
import type { CombSlice, CombSpot } from "../types";
import { cursorIndex, outlineRows, threadKeyFromRowKey, type GroupRow } from "./rows";

const NO_EXPANSION: GroupExpansion = { overrides: [] };

/** The heading of a thread that a closed group hides, so the keys stay near where they were. */
function headingOfHidden(slice: CombSlice, rowKey: string | null): string | null {
  const key = threadKeyFromRowKey(rowKey);
  if (key === null) return null;
  return slice.groups.find((group) => group.threads.some((each) => each.key === key))?.key ?? null;
}

/** Owns outline group expansion (persistent and narrowed-round) and keyboard cursor tracking. */
export function useOutlineExpansion({
  settings,
  slice,
  spot,
  query,
  narrowed,
}: {
  readonly settings: CombSettings;
  readonly slice: CombSlice;
  readonly spot: CombSpot;
  readonly query: string;
  readonly narrowed: boolean;
}) {
  const { cut } = settings;
  const round = JSON.stringify([cut.id, cut.groupBy[0], cut.filters, spot.state, query]);
  const [roundExpansion, setRoundExpansion] = useState({ round, expansion: NO_EXPANSION });
  // Also when the round ends, so the same search later starts with every group open again.
  if (roundExpansion.round !== round) setRoundExpansion({ round, expansion: NO_EXPANSION });

  const expansion = !narrowed
    ? (settings.groupExpansion ?? NO_EXPANSION)
    : roundExpansion.round === round
      ? roundExpansion.expansion
      : NO_EXPANSION;
  const rows = outlineRows(slice, { expansion, narrowed, openThread: spot.thread });
  const hasCustomExpansion = expansion.default !== undefined || expansion.overrides.length > 0;

  const [standing, setCursor] = useState<string | null>(null);
  const cursor =
    spot.thread === null && cursorIndex(rows, standing, null) < 0
      ? (headingOfHidden(slice, standing) ?? standing)
      : standing;
  const index = cursorIndex(rows, cursor, spot.thread);
  /** The row the keys are on. After regrouping, `cursor` can still name the row it had before. */
  const activeRow = rows[index]?.key ?? cursor;
  const openIndex = cursorIndex(rows, null, spot.thread);
  const [lastSeen, setLastSeen] = useState({ thread: spot.thread, index: openIndex });
  if (openIndex >= 0 && (lastSeen.thread !== spot.thread || lastSeen.index !== openIndex)) {
    setLastSeen({ thread: spot.thread, index: openIndex });
  }

  const toggleGroup = (row: GroupRow) => {
    const { key, open } = row;
    if (narrowed) {
      setRoundExpansion((last) => {
        const from = last.round === round ? last.expansion : NO_EXPANSION;
        const others = from.overrides.filter(([each]) => each !== key);
        return { round, expansion: { ...from, overrides: [...others, [key, !open] as const] } };
      });
    } else {
      settings.setGroupOpen(key, !open);
    }
    const at = rows[index];
    // The open thread stays in sight under a closed heading, and the keys stay on it.
    if (open && at?.kind === "thread" && at.parent === key && at.thread.key !== spot.thread) {
      setCursor(key);
    }
  };
  const setAllOpen = (open: boolean) => {
    if (narrowed) setRoundExpansion({ round, expansion: { default: open, overrides: [] } });
    else settings.setAllGroupsOpen(open);
  };
  const resetExpansion = () => {
    if (narrowed) setRoundExpansion({ round, expansion: NO_EXPANSION });
    else settings.resetExpansion();
  };

  return {
    rows,
    hasCustomExpansion,
    standing,
    cursor,
    setCursor,
    index,
    activeRow,
    lastSeen,
    toggleGroup,
    setAllOpen,
    resetExpansion,
  };
}
