import { LIVE_STATES, type CombSpot } from "./types";

/** Comb's address: the cut, the picked status, the open thread and the search text. */
export interface CombSearch {
  readonly cut?: string;
  readonly a?: string;
  readonly t?: string;
  readonly q?: string;
}

const text = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 500 ? value : undefined;

export function combSearchFromUrl(search: Record<string, unknown>): CombSearch {
  const cut = text(search.cut);
  const a = text(search.a);
  const t = text(search.t);
  const q = text(search.q);
  return {
    ...(cut === undefined ? {} : { cut }),
    ...(a === undefined ? {} : { a }),
    ...(t === undefined ? {} : { t }),
    ...(q === undefined ? {} : { q }),
  };
}

export function combSpotFromSearch(search: CombSearch): CombSpot {
  // An address from an older version can name a group here, which opened a list that is gone.
  return {
    state: LIVE_STATES.find((state) => state === search.a) ?? null,
    thread: search.t ?? null,
  };
}

export function combSearch(cut: string, spot: CombSpot, query: string): CombSearch {
  return combSearchFromUrl({ cut, a: spot.state, t: spot.thread, q: query });
}
