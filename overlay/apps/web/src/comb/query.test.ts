import { describe, expect, it } from "vite-plus/test";

import {
  buildFacetIndex,
  buildSuggestions,
  trailingFilterToken,
} from "./controls/queueSuggestions";
import { KNOWN_CUTS } from "./cuts";
import { detectNaturalFilters, type NaturalFacetIndex } from "./query";

type Facets = ReadonlyArray<{ key: string; label: string }>;

const index = (accounts: Facets, projects: Facets = []): NaturalFacetIndex => ({
  providers: [],
  accounts,
  projects,
  models: [],
});

describe("detectNaturalFilters", () => {
  it("prefers the one exact name over longer names that start with it", () => {
    const suggestion = detectNaturalFilters(
      "failed codex",
      index([
        { key: "codex", label: "Codex" },
        { key: "codex-work", label: "Codex Work" },
      ]),
    );
    expect(suggestion?.state).toBe("failed");
    expect(suggestion?.filters).toEqual([{ dimension: "account", keys: ["codex"] }]);
  });

  it("takes Blocked and Failed for the stopped state, in a phrase and after state:", () => {
    const claude = index([], [{ key: "claude", label: "Claude" }]);
    expect(detectNaturalFilters("blocked claude", claude)?.state).toBe("failed");
    const cut = KNOWN_CUTS[0]!;
    const facetIndex = buildFacetIndex([], 0, cut);
    const statesFor = (query: string) =>
      buildSuggestions({
        facetIndex,
        cut,
        activeState: null,
        query,
        token: trailingFilterToken(query),
      }).flatMap((item) => (item.kind === "state" ? [item.state] : []));
    expect(detectNaturalFilters("failed claude", claude)?.state).toBe("failed");
    for (const name of ["blocked", "failed", "fail"]) {
      expect(statesFor(`state:${name}`)).toEqual(["failed"]);
      expect(statesFor(name)).toEqual(["failed"]);
    }
  });

  it("does not guess between two exact names", () => {
    const suggestion = detectNaturalFilters(
      "failed codex",
      index([
        { key: "laptop:codex", label: "Codex" },
        { key: "server:codex", label: "Codex" },
      ]),
    );
    expect(suggestion).toBeNull();
  });

  it.each([
    "failed without codex",
    "unread not claude",
    "failed no claude",
    "failed except the codex",
    "failed excluding codex work",
    "failed codex minus claude",
    "claude not failed",
    "failed claude not with pr",
  ])("offers no filter for what %j rules out", (query) => {
    const facets = {
      ...index([{ key: "codex-work", label: "Codex Work" }], [{ key: "notes", label: "Notes" }]),
      providers: [
        { key: "codex", label: "Codex" },
        { key: "claude", label: "Claude" },
      ],
    };
    expect(detectNaturalFilters(query, facets)).toBeNull();
  });

  it("still reads a missing pull request, and a negation of ordinary words", () => {
    const claude = index([], [{ key: "claude", label: "Claude" }]);
    for (const query of ["failed claude without pr", "failed claude no pr"]) {
      expect(detectNaturalFilters(query, claude)).toMatchObject({
        state: "failed",
        filters: [
          { dimension: "project", keys: ["claude"] },
          { dimension: "pr", keys: ["no"] },
        ],
        remainingQuery: "",
      });
    }
    expect(detectNaturalFilters("failed claude not found", claude)?.remainingQuery).toBe(
      "not found",
    );
  });

  it("leaves joining words out of the search, but keeps quoted ones", () => {
    const projects = index([], [{ key: "lancedb", label: "LanceDB" }]);
    expect(detectNaturalFilters("failed in lancedb", projects)).toMatchObject({
      state: "failed",
      filters: [{ dimension: "project", keys: ["lancedb"] }],
      remainingQuery: "",
    });
    expect(detectNaturalFilters('failed "in" lancedb auth', projects)?.remainingQuery).toBe(
      '"in" auth',
    );
  });
});
