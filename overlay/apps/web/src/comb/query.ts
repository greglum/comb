import { normalizeSearchText } from "@t3tools/shared/searchRanking";

import { STATE_LABELS } from "./labels";
import {
  COMB_STATES,
  type CombDimension,
  type CombFacet,
  type CombFilter,
  type CombState,
  type LiveState,
  type PulseState,
} from "./types";

export const searchable = (text: string) =>
  text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** What a typed filter value is matched against. Keys made of ids would match by accident. */
export const facetTexts = (dimension: CombDimension, { key, label }: CombFacet) =>
  dimension === "project" || dimension === "account" || dimension === "environment"
    ? [label]
    : [label, key];

export const facetMatches = (dimension: CombDimension, facet: CombFacet, needle: string) =>
  facetTexts(dimension, facet).some((text) => searchable(text).includes(needle));

const QUERY_PREFIXES: Readonly<Record<string, CombDimension>> = {
  proj: "project",
  project: "project",
  acct: "account",
  account: "account",
  provider: "provider",
  model: "model",
  state: "state",
  pr: "pr",
  tag: "tag",
  age: "recency",
  env: "environment",
};

export const stateNeedle = (text: string) => searchable(text).replace(/[\s_-]+/gu, "");

export const STATE_ALIASES: ReadonlyMap<string, CombState> = new Map(
  COMB_STATES.flatMap((state): Array<[string, CombState]> => [
    [stateNeedle(state), state],
    [stateNeedle(STATE_LABELS[state]), state],
  ]),
);

interface ParsedQuery {
  readonly tokens: ReadonlyMap<CombDimension, ReadonlyArray<string>>;
  readonly words: ReadonlyArray<string>;
}

interface QueryToken {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly value: string;
  readonly quoted: boolean;
}

export function tokenizeQuery(query: string): ReadonlyArray<QueryToken> {
  const parts: QueryToken[] = [];
  let i = 0;
  const len = query.length;
  while (i < len) {
    while (i < len && /\s/u.test(query[i]!)) i += 1;
    if (i >= len) break;
    const start = i;
    let raw = "";
    let value = "";
    let quoted = false;
    while (i < len && !/\s/u.test(query[i]!)) {
      const ch = query[i]!;
      if (ch === '"') {
        quoted = true;
        raw += ch;
        i += 1;
        while (i < len && query[i] !== '"') {
          raw += query[i]!;
          value += query[i]!;
          i += 1;
        }
        if (i < len && query[i] === '"') {
          raw += '"';
          i += 1;
        }
      } else {
        raw += ch;
        value += ch;
        i += 1;
      }
    }
    parts.push({ start, end: i, raw, value, quoted });
  }
  return parts;
}

/** What a token filters by, such as `proj:app`. Null for a word and for a quoted phrase. */
export function typedFilter({
  raw,
  value,
}: QueryToken): { readonly dimension: CombDimension; readonly needle: string } | null {
  const colon = value.indexOf(":");
  const prefix = value.slice(0, Math.max(colon, 0)).toLowerCase();
  if (raw.startsWith('"') || !Object.hasOwn(QUERY_PREFIXES, prefix)) return null;
  return { dimension: QUERY_PREFIXES[prefix]!, needle: value.slice(colon + 1) };
}

export function parseQuery(query: string): ParsedQuery {
  const tokens = new Map<CombDimension, string[]>();
  const words: string[] = [];
  for (const token of tokenizeQuery(query)) {
    const filter = typedFilter(token);
    const text = (filter?.needle ?? token.value).trim();
    if (text.length === 0) continue;
    if (filter === null) words.push(text);
    else tokens.set(filter.dimension, [...(tokens.get(filter.dimension) ?? []), text]);
  }
  return { tokens, words };
}

/**
 * The states `state:` tokens ask for, matching a whole name first and then the start of one.
 * Null when there are none. A value that names no state asks for none, so it matches nothing.
 */
export function queriedStates(values: ReadonlyArray<string>): ReadonlySet<CombState> | null {
  const needles = values.map(stateNeedle).filter(Boolean);
  if (needles.length === 0) return null;
  const wanted = new Set<CombState>();
  for (const needle of needles) {
    const exact = STATE_ALIASES.get(needle);
    if (exact !== undefined) {
      wanted.add(exact);
      continue;
    }
    for (const [alias, state] of STATE_ALIASES) {
      if (alias.startsWith(needle)) wanted.add(state);
    }
  }
  return wanted;
}

/**
 * The part of a search that is not `project:` or another filter, with its quotes kept, since the
 * native search takes a fully quoted query as an exact phrase. Empty when only filters are typed.
 */
export function freeTextOf(query: string): string {
  return tokenizeQuery(query)
    .filter((token) => typedFilter(token) === null && searchable(token.value).trim().length > 0)
    .map(({ raw }) => raw)
    .join(" ");
}

const withoutStateTokens = (query: string): string =>
  tokenizeQuery(query)
    .filter((token) => typedFilter(token)?.dimension !== "state")
    .map(({ raw }) => raw)
    .join(" ");

/**
 * The picked status and the search that show only `state`, or every state when `lift` is set.
 * Quiet has no place in the title bar, so it is typed as a `state:` token instead of picked.
 */
export function narrowToState(
  query: string,
  state: PulseState,
  lift: boolean,
): { readonly state: LiveState | null; readonly query: string } {
  const rest = withoutStateTokens(query);
  if (lift) return { state: null, query: rest };
  // The token goes first, since a quote left open in the rest would take it in.
  if (state === "quiet") return { state: null, query: `state:quiet ${rest}`.trim() };
  return { state, query: rest };
}

export interface NaturalFacetCandidate {
  readonly key: string;
  readonly label: string;
  readonly searchValue?: string;
}

export interface NaturalFacetIndex {
  readonly providers: ReadonlyArray<NaturalFacetCandidate>;
  readonly accounts: ReadonlyArray<NaturalFacetCandidate>;
  readonly projects: ReadonlyArray<NaturalFacetCandidate>;
  readonly models: ReadonlyArray<NaturalFacetCandidate>;
}

export interface NaturalFilterSuggestion {
  readonly label: string;
  readonly state: LiveState | null;
  readonly filters: ReadonlyArray<CombFilter>;
  readonly remainingQuery: string;
}

const NL_STATE_PHRASES: ReadonlyArray<readonly [ReadonlyArray<string>, LiveState]> = [
  [["needs", "you"], "needsYou"],
  [["need", "you"], "needsYou"],
  [["needsyou"], "needsYou"],
  [["to", "read"], "unread"],
  [["toread"], "unread"],
  [["unread"], "unread"],
  [["failed"], "failed"],
  [["blocked"], "failed"],
  [["working"], "working"],
];

const NL_PR_PHRASES: ReadonlyArray<readonly [ReadonlyArray<string>, "yes" | "no"]> = [
  [["with", "pull", "request"], "yes"],
  [["with", "pull", "requests"], "yes"],
  [["has", "pull", "request"], "yes"],
  [["has", "pull", "requests"], "yes"],
  [["without", "pull", "request"], "no"],
  [["without", "pull", "requests"], "no"],
  [["no", "pull", "request"], "no"],
  [["no", "pull", "requests"], "no"],
  [["with", "pr"], "yes"],
  [["with", "prs"], "yes"],
  [["has", "pr"], "yes"],
  [["has", "prs"], "yes"],
  [["without", "pr"], "no"],
  [["without", "prs"], "no"],
  [["no", "pr"], "no"],
  [["no", "prs"], "no"],
];

const NL_STOP_WORDS = new Set([
  "with",
  "without",
  "has",
  "no",
  "in",
  "on",
  "for",
  "of",
  "the",
  "a",
]);

const NL_NEGATORS = new Set(["without", "no", "not", "except", "excluding", "minus"]);

const isPlainWord = (token: QueryToken): boolean => !token.quoted && typedFilter(token) === null;

const wordsOf = (text: string): ReadonlyArray<string> =>
  normalizeSearchText(text)
    .split(/[\s·\-_/]+/u)
    .filter(Boolean);

function phraseMatchesCandidate(
  phrase: string,
  phraseWords: ReadonlyArray<string>,
  candidate: NaturalFacetCandidate,
): "exact" | "prefix" | "word" | null {
  const value = candidate.searchValue ?? normalizeSearchText(candidate.label);
  if (!value) return null;
  if (value === phrase) return "exact";
  if (phraseWords.length === 1) {
    const word = phraseWords[0]!;
    if (word.length < 2 || NL_STOP_WORDS.has(word)) return null;
    const candidateWords = wordsOf(value);
    if (candidateWords.some((entry) => entry === word)) return "word";
    if (value.startsWith(word) || candidateWords.some((entry) => entry.startsWith(word))) {
      return "prefix";
    }
    return null;
  }
  const candidateWords = wordsOf(value);
  if (phraseWords.every((pw, idx) => candidateWords[idx]?.startsWith(pw))) {
    return "prefix";
  }
  for (let start = 0; start <= candidateWords.length - phraseWords.length; start += 1) {
    if (phraseWords.every((pw, offset) => candidateWords[start + offset]?.startsWith(pw))) {
      return "word";
    }
  }
  return null;
}

function uniqueMatch(
  phrase: string,
  phraseWords: ReadonlyArray<string>,
  candidates: ReadonlyArray<NaturalFacetCandidate>,
): {
  readonly candidate: NaturalFacetCandidate;
  readonly kind: "exact" | "prefix" | "word";
} | null {
  const matches: Array<{
    readonly candidate: NaturalFacetCandidate;
    readonly kind: "exact" | "prefix" | "word";
  }> = [];
  for (const candidate of candidates) {
    const kind = phraseMatchesCandidate(phrase, phraseWords, candidate);
    if (kind !== null) matches.push({ candidate, kind });
  }
  if (matches.length === 1) return matches[0]!;
  // "codex" means the one named Codex even beside "Codex Work"; two named Codex stay ambiguous.
  const exact = matches.filter((match) => match.kind === "exact");
  return exact.length === 1 ? exact[0]! : null;
}

function matchFacetSpan(
  phraseWords: ReadonlyArray<string>,
  facetIndex: NaturalFacetIndex,
  usedDimensions: ReadonlySet<CombDimension>,
): { readonly dimension: CombDimension; readonly candidate: NaturalFacetCandidate } | null {
  const phrase = phraseWords.join(" ");
  if (phraseWords.length === 1 && (phrase.length < 2 || NL_STOP_WORDS.has(phrase))) {
    return null;
  }

  // Generic provider terms like "claude" or "codex" resolve to the provider product rather than
  // picking an individual account; account-specific names like "claude work" miss providerMatch.
  const providerMatch = usedDimensions.has("provider")
    ? null
    : uniqueMatch(phrase, phraseWords, facetIndex.providers);
  if (providerMatch !== null) {
    return { dimension: "provider", candidate: providerMatch.candidate };
  }

  const accountMatch = usedDimensions.has("account")
    ? null
    : uniqueMatch(phrase, phraseWords, facetIndex.accounts);
  if (accountMatch !== null) {
    const looksLikeProvider = facetIndex.providers.some(
      (provider) => phraseMatchesCandidate(phrase, phraseWords, provider) !== null,
    );
    if (!looksLikeProvider) {
      return { dimension: "account", candidate: accountMatch.candidate };
    }
  }

  if (!usedDimensions.has("project")) {
    const projectMatch = uniqueMatch(phrase, phraseWords, facetIndex.projects);
    if (projectMatch !== null) {
      return { dimension: "project", candidate: projectMatch.candidate };
    }
  }

  if (!usedDimensions.has("model")) {
    const modelMatch = uniqueMatch(phrase, phraseWords, facetIndex.models);
    if (modelMatch !== null) {
      return { dimension: "model", candidate: modelMatch.candidate };
    }
  }

  return null;
}

const matchesWordsPrefix = (
  tokens: ReadonlyArray<string>,
  index: number,
  expected: ReadonlyArray<string>,
): boolean => {
  if (index + expected.length > tokens.length) return false;
  return expected.every((word, offset) => tokens[index + offset] === word);
};

/** Whether the negator at `index` rules out something a filter could name, as in "not claude". */
function negatesFilter(
  words: ReadonlyArray<string>,
  index: number,
  facetIndex: NaturalFacetIndex,
): boolean {
  if (!NL_NEGATORS.has(words[index]!)) return false;
  for (let start = index + 1; start < words.length; start += 1) {
    if (
      [...NL_STATE_PHRASES, ...NL_PR_PHRASES].some(([phrase]) =>
        matchesWordsPrefix(words, start, phrase),
      ) ||
      [3, 2, 1].some(
        (span) =>
          start + span <= words.length &&
          matchFacetSpan(words.slice(start, start + span), facetIndex, new Set()) !== null,
      )
    ) {
      return true;
    }
    if (!NL_STOP_WORDS.has(words[start]!)) return false;
  }
  return false;
}

/**
 * Recognizes plain-English multi-word combinations (e.g. "failed claude with pr") and maps them
 * to a combined filter suggestion without guessing across ambiguous accounts/projects. Filters
 * cannot exclude, so a phrase that rules one out ("failed without codex") gets no suggestion.
 */
export function detectNaturalFilters(
  query: string,
  facetIndex: NaturalFacetIndex,
): NaturalFilterSuggestion | null {
  const tokens = tokenizeQuery(query);
  if (tokens.length < 2) return null;

  let matchedState: LiveState | null = null;
  let matchedPr: "yes" | "no" | null = null;
  const matchedFilters: Array<{
    readonly dimension: CombDimension;
    readonly key: string;
    readonly label: string;
  }> = [];
  const usedDimensions = new Set<CombDimension>();
  const remainingTokens: string[] = [];

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (!isPlainWord(token)) {
      remainingTokens.push(token.raw);
      i += 1;
      continue;
    }

    // Collect contiguous unquoted plain tokens so multi-word phrases stay contiguous.
    let runEnd = i;
    while (runEnd < tokens.length && isPlainWord(tokens[runEnd]!)) {
      runEnd += 1;
    }

    const runWords = tokens.slice(i, runEnd).map((entry) => normalizeSearchText(entry.value));

    let pos = 0;
    while (pos < runWords.length) {
      let consumed = 0;

      if (matchedState === null) {
        for (const [phrase, state] of NL_STATE_PHRASES) {
          if (matchesWordsPrefix(runWords, pos, phrase)) {
            matchedState = state;
            consumed = phrase.length;
            break;
          }
        }
      }

      if (consumed === 0 && matchedPr === null) {
        for (const [phrase, prValue] of NL_PR_PHRASES) {
          if (matchesWordsPrefix(runWords, pos, phrase)) {
            matchedPr = prValue;
            usedDimensions.add("pr");
            consumed = phrase.length;
            break;
          }
        }
      }

      if (consumed === 0) {
        const maxSpan = Math.min(3, runWords.length - pos);
        // Alone, "not" would match a project named "Notes".
        const minSpan = NL_NEGATORS.has(runWords[pos]!) ? 2 : 1;
        for (let span = maxSpan; span >= minSpan; span -= 1) {
          const match = matchFacetSpan(runWords.slice(pos, pos + span), facetIndex, usedDimensions);
          if (match !== null) {
            usedDimensions.add(match.dimension);
            matchedFilters.push({
              dimension: match.dimension,
              key: match.candidate.key,
              label: match.candidate.label,
            });
            consumed = span;
            break;
          }
        }
      }

      if (consumed > 0) {
        pos += consumed;
      } else if (negatesFilter(runWords, pos, facetIndex)) {
        return null;
      } else {
        // "in" only joined the filters, and the search would require every title to hold it.
        if (!NL_STOP_WORDS.has(runWords[pos]!)) remainingTokens.push(tokens[i + pos]!.raw);
        pos += 1;
      }
    }

    i = runEnd;
  }

  const filters: CombFilter[] = matchedFilters.map((entry) => ({
    dimension: entry.dimension,
    keys: [entry.key],
  }));
  if (matchedPr !== null) {
    filters.push({ dimension: "pr", keys: [matchedPr] });
  }

  const matchedCount = (matchedState !== null ? 1 : 0) + filters.length;
  if (matchedCount < 2) return null;

  const labelParts: string[] = [];
  if (matchedState !== null) {
    labelParts.push(STATE_LABELS[matchedState]);
  }
  for (const entry of matchedFilters) {
    labelParts.push(entry.label);
  }
  if (matchedPr !== null) {
    labelParts.push(matchedPr === "yes" ? "Has PR" : "No PR");
  }

  return {
    label: labelParts.join(" · "),
    state: matchedState,
    filters,
    remainingQuery: remainingTokens.join(" "),
  };
}
