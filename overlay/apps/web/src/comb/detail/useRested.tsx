import { useEffect, useState } from "react";

const REST_MS = 160;

/**
 * Whether `key` has stayed the same for a moment, so arrowing past rows does not mount each one.
 * A key that was `clicked` needs no rest.
 */
export function useRested(key: string | null, clicked: string | null): boolean {
  const [restedKey, setRestedKey] = useState<string | null>(key);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer notices that the selection stopped moving
  useEffect(() => {
    const timer = setTimeout(() => setRestedKey(key), REST_MS);
    return () => clearTimeout(timer);
  }, [key]);
  return restedKey === key || clicked === key;
}
