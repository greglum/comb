import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  claudeScopedWindowId,
  collectLimitPools,
  type LimitAccount,
} from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import { accountCapacity, capacityFromLimits } from "./accountCapacity";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const HOUR = 3_600_000;
const provider = (driver: string, usageLimits?: ServerProviderUsageLimits) =>
  ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated" },
    models: [],
    checkedAt: "2026-12-29T12:00:00.000Z",
    ...(usageLimits === undefined ? {} : { usageLimits }),
  }) as unknown as ServerProvider;
const CODEX = provider("codex");
const CLAUDE = provider("claudeAgent");

const at = (ms: number) => new Date(ms).toISOString();

function instance(
  windows: ServerProviderUsageLimits["windows"],
  extra: Partial<ServerProviderUsageLimits> = {},
) {
  return {
    kind: "instance" as const,
    limits: { checkedAt: at(NOW), windows, ...extra } as ServerProviderUsageLimits,
  };
}

const pool = (...accounts: Parameters<typeof poolOf>[1][]) => poolOf(CODEX, ...accounts);

function poolOf(
  { driver }: ServerProvider,
  ...accounts: ReadonlyArray<{ plan: string; windows: ServerProviderUsageLimits["windows"] }>
) {
  const members = accounts.map(({ plan, windows }, index): LimitAccount => ({
    key: `account-${index}`,
    driver,
    displayName: null,
    email: undefined,
    plan,
    accentColor: undefined,
    environments: [],
    sourceLabel: "Hub",
    redeem: null,
    limits: instance(windows).limits,
  }));
  return {
    kind: "pool" as const,
    windows: collectLimitPools(members, NOW).flatMap((each) => each.windows),
  };
}

describe("capacityFromLimits", () => {
  it("picks the window with the least left and words its reset", () => {
    const capacity = capacityFromLimits(
      instance([
        {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 40,
          resetsAt: at(NOW + HOUR),
        },
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 85,
          resetsAt: at(NOW + 3 * HOUR + 5 * 60_000),
        },
      ]),
      CODEX,
      NOW,
      false,
    );
    expect(capacity).toMatchObject({
      label: "15% left",
      resetsIn: "3h 5m",
      tone: "warning",
      remainingPct: 15,
    });
    expect(capacity?.detail).toBe(
      "Session: 60% left · resets in 1h 0m\nWeekly: 15% left · resets in 3h 5m",
    );
  });

  it("words used percent when the setting asks for it, but still measures what is left", () => {
    const capacity = capacityFromLimits(
      instance([{ id: "primary", kind: "session", label: "Session", usedPercent: 95 }]),
      CLAUDE,
      NOW,
      true,
    );
    expect(capacity).toMatchObject({
      label: "95% used",
      resetsIn: null,
      tone: "error",
      remainingPct: 5,
    });
  });

  it("is null for accounts with no readable limits", () => {
    expect(capacityFromLimits(null, CODEX, NOW, false)).toBeNull();
    expect(capacityFromLimits(instance([]), CODEX, NOW, false)).toBeNull();
    expect(
      capacityFromLimits(
        instance([{ id: "primary", kind: "session", label: "Session", usedPercent: 10 }], {
          unavailable: { reason: "probeFailed" },
        }),
        CODEX,
        NOW,
        false,
      ),
    ).toBeNull();
  });

  it("ignores windows whose reset has already passed", () => {
    const stale = { id: "primary", kind: "session", label: "Session", usedPercent: 99 } as const;
    expect(
      capacityFromLimits(instance([{ ...stale, resetsAt: at(NOW - HOUR) }]), CODEX, NOW, false),
    ).toBeNull();
    expect(
      capacityFromLimits(
        instance([
          { ...stale, resetsAt: at(NOW - HOUR) },
          { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 30 },
        ]),
        CODEX,
        NOW,
        false,
      ),
    ).toMatchObject({ label: "70% left", tone: "normal", resetsIn: null });
  });

  it("counts an expired pool member as refilled at its plan's weight", () => {
    const weekly = (usedPercent: number, resetsAt: number) =>
      ({
        id: "secondary",
        kind: "weekly",
        label: "Weekly",
        usedPercent,
        resetsAt: at(resetsAt),
      }) as const;
    // 1 part of 21 is 40% used and the other 20 are full again.
    const limits = pool(
      { plan: "ChatGPT Plus Subscription", windows: [weekly(40, NOW + HOUR)] },
      { plan: "ChatGPT Pro 200 Subscription", windows: [weekly(90, NOW - HOUR)] },
    );
    expect(capacityFromLimits(limits, CODEX, NOW, false)).toMatchObject({
      label: "98% left",
      resetsIn: "1h 0m",
    });
  });

  it("unblocks a pooled session once its spent week has reset", () => {
    const limits = pool({
      plan: "ChatGPT Plus Subscription",
      windows: [
        {
          id: "primary",
          kind: "session",
          label: "Session",
          usedPercent: 30,
          resetsAt: at(NOW + HOUR),
        },
        {
          id: "secondary",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 100,
          resetsAt: at(NOW - HOUR),
        },
      ],
    });
    expect(capacityFromLimits(limits, CODEX, NOW, false)).toMatchObject({ label: "70% left" });
  });
});

describe("model capacity", () => {
  const OPUS = "claude-opus-5-6";
  const SONNET = "claude-sonnet-5-6";
  const session = {
    id: "five_hour",
    kind: "session",
    label: "Session",
    usedPercent: 25,
    resetsAt: at(NOW + HOUR),
  } as const;
  const week = {
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    usedPercent: 40,
    resetsAt: at(NOW + 9 * HOUR),
  } as const;
  const opusWeek = {
    id: claudeScopedWindowId("Opus"),
    kind: "weekly",
    label: "Opus weekly",
    usedPercent: 100,
    resetsAt: at(NOW + 5 * HOUR),
  } as const;
  const remaining = (
    limits: ReturnType<typeof instance> | ReturnType<typeof poolOf>,
    from: ServerProvider,
    model: string | null,
  ) => capacityFromLimits(limits, from, NOW, false, model)?.remainingPct ?? null;

  it("keeps a spent single-model Claude week off its siblings and the account", () => {
    const windows = [session, week, opusWeek];
    const read = (modelSlug?: string) =>
      accountCapacity({
        instanceId: CLAUDE.instanceId,
        providers: [provider("claudeAgent", instance(windows).limits)],
        sources: [],
        now: NOW,
        showUsed: false,
        ...(modelSlug === undefined ? {} : { modelSlug }),
      });
    expect(read(OPUS)).toMatchObject({ label: "0% left", tone: "error", resetsIn: "5h 0m" });
    expect(read(SONNET)).toMatchObject({ label: "60% left", tone: "normal", resetsIn: "9h 0m" });
    expect(read()).toMatchObject({ label: "60% left", tone: "normal" });
    expect(read()?.detail).toContain("Opus weekly: 0% left");

    const pooled = poolOf(CLAUDE, { plan: "Max", windows }, { plan: "Max", windows });
    expect(remaining(pooled, CLAUDE, OPUS)).toBe(0);
    expect(remaining(pooled, CLAUDE, SONNET)).toBe(60);
    expect(remaining(pooled, CLAUDE, null)).toBe(60);
  });

  it("stops every model on a spent shared week, and stays unknown without a shared reading", () => {
    const spent = instance([session, { ...week, usedPercent: 100 }, opusWeek]);
    expect(remaining(spent, CLAUDE, SONNET)).toBe(0);
    expect(remaining(spent, CLAUDE, null)).toBe(0);
    const scopedOnly = instance([opusWeek]);
    expect(remaining(scopedOnly, CLAUDE, OPUS)).toBe(0);
    expect(remaining(scopedOnly, CLAUDE, SONNET)).toBeNull();
    expect(remaining(scopedOnly, CLAUDE, null)).toBeNull();
  });

  it("shows the last reset among spent limits, and the first among limits with room left", () => {
    const read = (usedPercent: number, model: string | null) =>
      capacityFromLimits(
        instance([
          { ...session, usedPercent },
          { ...week, usedPercent, resetsAt: at(NOW + 48 * HOUR) },
        ]),
        CLAUDE,
        NOW,
        false,
        model,
      );
    for (const model of [null, SONNET]) {
      expect(read(100, model)).toMatchObject({ label: "0% left", resetsIn: "2d 0h" });
      expect(read(60, model)).toMatchObject({ label: "40% left", resetsIn: "1h 0m" });
    }
  });

  it("reads Antigravity's separate Gemini and Claude/GPT buckets by model", () => {
    const antigravity = provider("antigravity");
    const limits = instance([
      { id: "gemini-weekly", kind: "weekly", label: "Weekly", usedPercent: 30 },
      { id: "3p-weekly", kind: "weekly", label: "Claude and GPT Weekly", usedPercent: 100 },
    ]);
    expect(remaining(limits, antigravity, "gemini-4-neon")).toBe(70);
    expect(remaining(limits, antigravity, SONNET)).toBe(0);
    expect(remaining(limits, antigravity, null)).toBe(70);
  });

  it("keeps Cursor's own models open until both of its pools are spent", () => {
    const cursor = provider("cursor");
    const limits = instance([
      { id: "autoPercentUsed", kind: "monthly", label: "Cursor Models", usedPercent: 35 },
      { id: "apiPercentUsed", kind: "monthly", label: "Other Models", usedPercent: 100 },
    ]);
    expect(remaining(limits, cursor, "grok-4.7")).toBe(65);
    expect(remaining(limits, cursor, "claude-4-sonnet")).toBe(0);
  });
});
