/** The outline column itself, which stays mounted even when the last visible thread is settled. */
export function outlinePaneTarget(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-comb-column="outline"]');
}

/** What takes the outline's keys: its tree, or the pane while an empty list draws none. */
export function outlineFocusTarget(): HTMLElement | null {
  const pane = outlinePaneTarget();
  return pane?.querySelector<HTMLElement>("[role=tree]") ?? pane;
}
