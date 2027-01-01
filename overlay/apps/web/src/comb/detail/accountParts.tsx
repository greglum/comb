import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useClientSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import type { CombData } from "../host";
import { EntryIcon } from "../marks";
import type { CombAccount } from "../types";
import { accountCapacity, type AccountCapacity } from "./accountCapacity";

function accountEntry(account: CombAccount, data: CombData) {
  const environmentId = account.environment.key;
  return data.providers.get(environmentId)?.get(account.key.slice(environmentId.length + 1));
}

export function AccountIcon({
  account,
  data,
}: {
  readonly account: CombAccount;
  readonly data: CombData;
}) {
  return <EntryIcon entry={accountEntry(account, data)} />;
}

/** Reads what is left of any account's limits, worded as the user's settings ask. */
export function useAccountCapacity(data: CombData) {
  const configs = useServerConfigs();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  return (account: CombAccount): AccountCapacity | null => {
    const environmentId = EnvironmentId.make(account.environment.key);
    const entries = data.providers.get(environmentId);
    const entry = accountEntry(account, data);
    if (entries === undefined || entry === undefined) return null;
    return accountCapacity({
      instanceId: entry.instanceId,
      providers: [...entries.values()].map((each) => each.snapshot),
      sources: configs.get(environmentId)?.usageLimitSources ?? [],
      now: data.now,
      showUsed,
    });
  };
}
