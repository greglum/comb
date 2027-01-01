import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { APP_VERSION } from "../../branding";
import { startWorkspaceFocusIn, workspaceAreaProps } from "../../lib/workspaceFocus";
import { desktopUpdateStateAtom } from "../../state/desktopUpdate";
import { makeCombThread, mountComb, seedAtom, combOutline } from "../combHarness.browser";
import { OUTLINE_WIDTH } from "../combSettings";
import { outlinePaneTarget } from "../outline/outlineFocusTarget";
import type { CombActions } from "../useCombActions";

const NOTICE = "T3 version changed. Run bin/comb status.";
const NIGHTLY = "0.1.19-nightly.20270101.7111";
const NEXT_NIGHTLY = "0.1.19-nightly.20270102.7200";

/** Comb with its queue at its narrowest, in an app of this version. */
async function mountWith(stack: AsyncDisposableStack, currentVersion: string) {
  // The app's own focus recovery, which would send a lost focus to the queue's header.
  stack.defer(startWorkspaceFocusIn(document));
  const stateOf = (version: string) => AsyncResult.success({ currentVersion: version });
  const set = seedAtom(stack, desktopUpdateStateAtom, stateOf(currentVersion));
  // The atom's first mount in a page replaces the seed with its own initial state.
  set(stateOf(currentVersion));
  const mounted = await mountComb(stack, {
    data: { threads: [makeCombThread("one", { title: "Queue one", state: "needsYou" })] },
    stored: { widths: { threads: OUTLINE_WIDTH.min } },
    actions: {} as CombActions,
    className: "h-dvh",
    wrap: (harness) => <div {...workspaceAreaProps("comb", 1)}>{harness}</div>,
  });
  return { ...mounted, runVersion: (version: string) => set(stateOf(version)) };
}

describe("VersionNotice", () => {
  it("says nothing while the app is the version Comb was built for", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await mountWith(stack, APP_VERSION);
    await expect.element(combOutline(screen).tree).toBeVisible();
    expect(screen.getByText(NOTICE).elements()).toHaveLength(0);
  });

  it("shows its whole text in the narrowest queue, even when the text is larger", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await mountWith(stack, NIGHTLY);
    const text = screen.getByText(NOTICE);
    await expect.element(text).toBeVisible();
    const paragraph = text.element() as HTMLElement;
    const row = paragraph.parentElement!;
    const dismiss = screen.getByRole("button", { name: "Dismiss" }).element();
    const pane = outlinePaneTarget()!.getBoundingClientRect();
    expect(pane.width).toBeLessThanOrEqual(OUTLINE_WIDTH.min);
    const expectFits = () => {
      // The command stays in one piece.
      expect(paragraph.querySelector("code")!.getClientRects()).toHaveLength(1);
      expect(paragraph.scrollWidth).toBeLessThanOrEqual(paragraph.clientWidth);
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
      expect(dismiss.getBoundingClientRect().right).toBeLessThanOrEqual(pane.right);
    };
    expectFits();

    // Larger text takes another line instead of losing its end.
    paragraph.style.fontSize = "20px";
    expectFits();
    const lineHeight = Number.parseFloat(getComputedStyle(paragraph).lineHeight);
    expect(paragraph.getBoundingClientRect().height).toBeGreaterThan(lineHeight * 1.5);
  });

  it("gives both versions to screen readers, and to sighted users on hover or focus", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen } = await mountWith(stack, NIGHTLY);
    const versions = `Running T3 Code ${NIGHTLY}; Comb was built for ${APP_VERSION}.`;
    const notice = screen.getByRole("status").filter({ hasText: NOTICE });
    await expect.element(notice).toBeVisible();
    const spoken = notice.element().textContent;
    expect(spoken).toContain(versions);
    // A plain sync could undo a deliberate rollback.
    expect(spoken).not.toContain("sync");

    const tooltip = () => document.querySelector('[data-slot="tooltip-popup"][data-open]');
    expect(tooltip()).toBeNull();
    await userEvent.hover(screen.getByText(NOTICE));
    await expect.poll(() => tooltip()?.textContent).toBe(versions);
    await userEvent.hover(combOutline(screen).tree);
    await expect.poll(tooltip).toBeNull();

    await userEvent.keyboard("{Shift}");
    (screen.getByRole("button", { name: "Dismiss" }).element() as HTMLElement).focus();
    await expect.poll(() => tooltip()?.textContent).toBe(versions);
  });

  it("goes away for this version only, and leaves the focus on the queue", async () => {
    await using stack = new AsyncDisposableStack();
    const { screen, runVersion } = await mountWith(stack, NIGHTLY);
    (screen.getByRole("button", { name: "Dismiss" }).element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(combOutline(screen).tree).toHaveFocus();
    expect(screen.getByText(NOTICE).elements()).toHaveLength(0);

    runVersion(NEXT_NIGHTLY);
    await expect.element(screen.getByText(NOTICE)).toBeVisible();
  });
});
