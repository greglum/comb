import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { environmentThreadDetails } from "../../state/threads";
import { makeCombThread, mountComb, CombProviders } from "../combHarness.browser";
import type { CombActions } from "../useCombActions";
import { AttentionSection } from "./PulseCards";

const THREADS = [
  makeCombThread("deploy", { state: "needsYou", attentionReason: "approval" }),
  makeCombThread("schema", { state: "needsYou", attentionReason: "question" }),
];
const REQUESTS: Readonly<Record<string, PendingThreadRequests>> = {
  deploy: {
    approvals: [
      {
        requestId: RuntimeRequestId.make("approve"),
        requestKind: "command",
        createdAt: "2026-01-01T00:00:00.000Z",
        detail: "rm -rf build",
        responseCapability: "live",
      },
    ],
    userInputs: [],
  },
  schema: {
    approvals: [],
    userInputs: [
      {
        requestId: RuntimeRequestId.make("ask"),
        createdAt: "2026-01-01T00:00:00.000Z",
        questions: [
          {
            id: "db",
            header: "Database",
            question: "Which database?",
            options: [{ label: "SQLite", description: "One file" }],
            multiSelect: false,
          },
        ],
        responseCapability: "live",
        dismissible: false,
      },
    ],
  },
};

it("subscribes only to the expanded thread and offers no decision", async () => {
  const live = new Set<string>();
  using details = vi
    .spyOn(environmentThreadDetails, "pendingRequestsAtom")
    .mockImplementation((ref) => atoms[ref.threadId]!);
  const atoms = Object.fromEntries(
    Object.entries(REQUESTS).map(([id, value]) => [
      id,
      Atom.make((get): PendingThreadRequests | null => {
        live.add(id);
        get.addFinalizer(() => live.delete(id));
        return value;
      }).pipe(Atom.setIdleTTL(0)),
    ]),
  );
  const onOpen = vi.fn();
  await using screen = await render(
    <CombProviders>
      <AttentionSection
        title="Needs you"
        state="needsYou"
        kind="needsYou"
        threads={THREADS}
        nowMs={0}
        onOpen={onOpen}
        onShowAll={() => {}}
      />
    </CombProviders>,
  );
  const approval = screen.getByRole("button", { name: "Preview approval: deploy" });
  const question = screen.getByRole("button", { name: "Preview question: schema" });
  await expect.element(approval).toHaveAttribute("aria-expanded", "false");
  expect(details).not.toHaveBeenCalled();

  await userEvent.click(approval);
  await expect.element(screen.getByText("rm -rf build")).toBeVisible();
  await expect.element(approval).toHaveAttribute("aria-expanded", "true");
  expect([...live]).toEqual(["deploy"]);
  const panel = screen.getByRole("group", { name: "Waiting on you: deploy" });
  expect(panel.getByRole("button").elements()).toHaveLength(1);

  await userEvent.click(question);
  await expect.element(screen.getByText("Which database?")).toBeVisible();
  await expect.element(screen.getByText("SQLite")).toBeVisible();
  await vi.waitFor(() => expect([...live]).toEqual(["schema"]));

  await userEvent.click(screen.getByRole("button", { name: "Open thread to respond" }));
  expect(onOpen).toHaveBeenCalledOnce();
  await userEvent.click(question);
  await vi.waitFor(() => expect(live.size).toBe(0));
});

it("shows the whole box of a short question in the Overview deck", async () => {
  await using stack = new AsyncDisposableStack();
  stack
    .use(vi.spyOn(environmentThreadDetails, "pendingRequestsAtom"))
    .mockImplementation((ref) => Atom.make(REQUESTS[ref.threadId] ?? null));
  const { screen } = await mountComb(stack, {
    data: { threads: THREADS.slice(1) },
    actions: {} as CombActions,
    viewport: [1440, 700],
    className: "h-dvh",
  });
  await screen.getByRole("button", { name: "Preview question: schema" }).click();
  await expect.element(screen.getByText("Which database?")).toBeVisible();
  const bottomOf = (element: Element) => element.getBoundingClientRect().bottom;
  const panel = screen.getByRole("group", { name: "Waiting on you: schema" }).element();
  expect(bottomOf(panel)).toBeLessThan(bottomOf(panel.closest("[data-comb-panel]")!));
});
