import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";
import type { FleetFileRead } from "./useSnapshotFile";
import { type ProfileFileSource, useProfileFile } from "./useGithubProfile";

const CHECKED_AT = "2026-12-30T18:00:00.000Z";
const NOW = Date.parse(CHECKED_AT);
const POLL_MS = 5 * 60_000;
const RETRY_MS = 15_000;

function fileOf(login: string): FleetFileRead {
  const contents = JSON.stringify({
    version: 2,
    checkedAt: CHECKED_AT,
    pollIntervalSec: 900,
    staleReason: null,
    login,
    profileUrl: `https://github.com/${login}`,
    calendar: Array.from({ length: 364 }, (_, index) => ({
      date: new Date(NOW - (363 - index) * 24 * 60 * 60_000).toISOString().slice(0, 10),
      count: 0,
    })),
    stats: {
      commits: 0,
      prs: 0,
      reviews: 0,
      issues: 0,
      totalContributions: 0,
      mergedPrsTotal: 0,
      externalMergedPrs: 0,
      distinctExternalRepos: 0,
      distinctExternalReposExact: true,
      currentStreak: 0,
      bestStreak: 0,
      activeToday: false,
    },
    shipping: {
      openTotal: 0,
      openPublic: 0,
      mergedPublic: 0,
      openSampled: 0,
      openBefore: 0,
      repoCount: 0,
      weeks: Array.from({ length: 12 }, (_, index) => ({
        startDate: new Date(Date.parse("2026-10-11") + index * 7 * 24 * 60 * 60_000)
          .toISOString()
          .slice(0, 10),
        merged: 0,
        sampled: 0,
        repos: 0,
        stillOpen: 0,
      })),
      repos: [],
    },
  });
  return {
    ok: true,
    file: { contents, truncated: false },
  };
}
const FAILED: FleetFileRead = { ok: false, file: null };
const DELETED: FleetFileRead = { ok: true, file: null };

function Profile({ source }: { readonly source: ProfileFileSource }) {
  const profile = useProfileFile(source, NOW, true);
  if (profile.status === "hidden") return <output>{profile.reason}</output>;
  return (
    <>
      <output>{`${profile.snapshot.login}${profile.stale ? " stale" : ""}`}</output>
      <button type="button" onClick={() => void profile.refresh()}>
        Refresh
      </button>
    </>
  );
}

/** Each test reads a scope of its own, since the last copy outlives the hook. */
async function openProfile(firstScope: string) {
  const reads: Array<{
    readonly scope: string;
    readonly signal: AbortSignal;
    readonly resolve: (read: FleetFileRead) => void;
  }> = [];
  const onRefreshFailed = vi.fn();
  // Without permission there is no scope to read from.
  const profileIn = (scope: string | null) => (
    <Profile
      source={{
        scope,
        mayRead: () => scope !== null,
        readFile: (signal) =>
          new Promise((resolve) => reads.push({ scope: scope ?? "none", signal, resolve })),
        onRefreshFailed,
      }}
    />
  );
  await using stack = new AsyncDisposableStack();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  stack.defer(() => visibility.mockRestore());
  stack.use(fakeTimers());
  // The hook needs no route, and a router would wait on the fake timers.
  const screen = stack.use(await render(profileIn(firstScope), { router: false }));
  const owned = stack.move();
  return {
    reads,
    onRefreshFailed,
    shown: () => screen.container.querySelector("output")?.textContent,
    answer: (index: number, read: FleetFileRead) => act(() => reads[index]!.resolve(read)),
    refresh: () => act(() => screen.container.querySelector("button")!.click()),
    poll: () => act(() => void vi.advanceTimersByTime(POLL_MS)),
    retry: () => act(() => void vi.advanceTimersByTime(RETRY_MS)),
    changeScope: (scope: string | null) => screen.rerender(profileIn(scope)),
    turnPage: (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      return act(() => void document.dispatchEvent(new Event("visibilitychange")));
    },
    [Symbol.asyncDispose]: () => owned.disposeAsync(),
  };
}

describe("useProfileFile", () => {
  it("ignores a read that ends after its project was left", async () => {
    await using profile = await openProfile("/scope-a");
    await profile.changeScope("/scope-b");
    expect(profile.reads.map(({ scope }) => scope)).toEqual(["/scope-a", "/scope-b"]);
    expect(profile.reads[0]?.signal.aborted).toBe(true);

    await profile.answer(0, fileOf("from-a"));
    expect(profile.shown()).toBe("loading");
    await profile.answer(1, fileOf("from-b"));
    expect(profile.shown()).toBe("from-b");

    // Nor was the late copy kept for the next time that project is on screen.
    await profile.changeScope("/scope-a");
    expect(profile.shown()).toBe("loading");
  });

  it("reads only while the page is visible", async () => {
    await using profile = await openProfile("/visibility");
    await profile.answer(0, fileOf("first"));
    await profile.poll();
    expect(profile.reads).toHaveLength(2);

    await profile.turnPage("hidden");
    expect(profile.reads[1]?.signal.aborted).toBe(true);
    await profile.answer(1, fileOf("too-late"));
    await profile.poll();
    expect(profile.reads).toHaveLength(2);
    expect(profile.shown()).toBe("first");

    await profile.turnPage("visible");
    await profile.answer(2, fileOf("second"));
    expect(profile.shown()).toBe("second");
    await profile.poll();
    expect(profile.reads).toHaveLength(4);
  });

  it("keeps the last copy as stale until a retry works, and drops it with its file", async () => {
    await using profile = await openProfile("/failures");
    await profile.answer(0, fileOf("kept"));
    await profile.poll();
    await profile.answer(1, FAILED);
    expect(profile.shown()).toBe("kept stale");

    await profile.retry();
    await profile.answer(2, fileOf("recovered"));
    expect(profile.shown()).toBe("recovered");

    await profile.poll();
    await profile.answer(3, { ok: true, file: { contents: "{", truncated: false } });
    expect(profile.shown()).toBe("recovered stale");

    await profile.retry();
    await profile.answer(4, DELETED);
    expect(profile.shown()).toBe("missing");
    await profile.poll();
    await profile.answer(5, FAILED);
    expect(profile.shown()).toBe("unavailable");
  });

  it("reports a failed refresh, unless a newer read took its place", async () => {
    await using profile = await openProfile("/refresh");
    await profile.answer(0, fileOf("kept"));
    await profile.refresh();
    await profile.poll();
    await profile.answer(1, FAILED);
    await profile.answer(2, fileOf("newer"));
    expect(profile.shown()).toBe("newer");
    expect(profile.onRefreshFailed).not.toHaveBeenCalled();

    await profile.refresh();
    await profile.answer(3, FAILED);
    expect(profile.shown()).toBe("newer stale");
    expect(profile.onRefreshFailed).toHaveBeenCalledOnce();
  });

  it("forgets its copy with the permission to read it", async () => {
    await using profile = await openProfile("/permission");
    await profile.answer(0, fileOf("private"));
    await profile.poll();
    await profile.changeScope(null);
    expect(profile.shown()).toBe("unavailable");
    await profile.answer(1, fileOf("private"));
    expect(profile.shown()).toBe("unavailable");

    await profile.changeScope("/permission");
    expect(profile.shown()).toBe("loading");
  });

  it("revalidates from loading when Overview remounts, even for the same scope", async () => {
    {
      await using first = await openProfile("/return");
      await first.answer(0, fileOf("kept"));
      expect(first.shown()).toBe("kept");
    }
    // Even if permission was revoked and restored while unmounted, nothing stale is shown before revalidation.
    await using second = await openProfile("/return");
    expect(second.shown()).toBe("loading");
    expect(second.reads).toHaveLength(1);
    await second.answer(0, fileOf("fresh"));
    expect(second.shown()).toBe("fresh");
  });
});
