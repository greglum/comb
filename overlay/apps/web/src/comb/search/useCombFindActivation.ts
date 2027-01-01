import { MessageId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { findForMessageMatch, openThreadFindOnQuery } from "../../components/chat/threadFindStore";
import { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";
import { freeTextOf } from "../query";
import { combSearchFromUrl, combSpotFromSearch } from "../combSearch";
import type { CombSlice, CombSpot, CombThread } from "../types";
import { isCombPath } from "../useCombSidebar";
import { answersFreeText } from "./rank";

/** Where Comb is going, and the way to open a search result with Find on the message it matched. */
export function useCombFindActivation({
  cutId,
  slice,
  spot,
  query,
}: {
  readonly cutId: string;
  readonly slice: CombSlice;
  readonly spot: CombSpot;
  readonly query: string;
}) {
  const router = useRouter();
  // Counts up on every pick and navigation, so a Find that still waits for an earlier one is dropped.
  const latest = useRef(0);
  const cancel = () => {
    latest.current += 1;
  };
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks Comb mount lifetime so late async work never navigates or opens Find after unmount
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const isOnComb = () => mounted.current && isCombPath(router.latestLocation.pathname);
  // A key can land before the address it follows is drawn. Acting on the drawn thread then would
  // settle the one the user has just moved off, so this asks the router where it is going.
  const current = () => {
    const search = combSearchFromUrl(router.latestLocation.search);
    return { cut: search.cut ?? cutId, spot: combSpotFromSearch(search), query: search.q ?? "" };
  };

  /** Whether a message found the thread for an earlier text than the one now typed. */
  const isStale = ({ key }: CombThread) => {
    const { search } = slice;
    const hit = search?.snippets.get(key);
    if (search === undefined || hit === undefined) return false;
    // The address can be ahead of the results that are drawn.
    const typed = [search.freeText, freeTextOf(current().query)];
    return !typed.every((text) => answersFreeText(hit.query, text));
  };

  /**
   * `open` navigates to the thread. `force` makes it do so even when the address already names the
   * thread: every navigation closes Find as it settles, so one on its way must be waited for.
   * A stale match opens as a plain thread, since its text is not what the user looks for.
   */
  const activate = async (
    thread: CombThread,
    open: (key: string, force: boolean) => Promise<void> | void,
  ) => {
    if (isStale(thread)) return void open(thread.key, false);
    const { search } = slice;
    if (search !== undefined && search.freeText !== "") {
      useSearchQueryHistoryStore.getState().remember(search.freeText);
    }
    const hit = search?.snippets.get(thread.key);
    if (hit === undefined) return void open(thread.key, false);
    const find = findForMessageMatch(
      {
        snippet: hit.snippet,
        ...(hit.messageId === undefined ? {} : { messageId: MessageId.make(hit.messageId) }),
        ...(hit.quality === undefined ? {} : { quality: hit.quality }),
      },
      hit.query,
    );
    const from = current();
    const settled =
      spot.thread === thread.key && from.spot.thread === thread.key && from.query === query;
    const moving = open(thread.key, !settled);
    latest.current += 1;
    const mine = latest.current;
    if (!settled) {
      await Promise.resolve(moving);
      const here = current();
      if (latest.current !== mine || !isOnComb()) return;
      if (here.spot.thread !== thread.key || here.query !== from.query) return;
    }
    openThreadFindOnQuery(thread.key, find);
  };

  return { current, activate, cancel, isOnComb, isStale };
}
