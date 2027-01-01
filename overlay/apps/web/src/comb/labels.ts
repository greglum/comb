/* oxlint-disable t3code/no-untranslated-copy -- a personal overlay, in English only */
import type { CombDimension, CombSort, CombState } from "./types";

export const STATE_LABELS: Readonly<Record<CombState, string>> = {
  needsYou: "Needs you",
  failed: "Blocked",
  unread: "To read",
  working: "Working",
  quiet: "Quiet",
  snoozed: "Snoozed",
  settled: "Settled",
};

/** What Overview and the Fleet map call the same states. */
export const PULSE_LABELS: typeof STATE_LABELS = {
  ...STATE_LABELS,
  unread: "Unread",
};

export const DIMENSION_LABELS: Readonly<Record<CombDimension, string>> = {
  state: "Urgency",
  project: "Project",
  provider: "Provider",
  account: "Account",
  model: "Model",
  agent: "Family",
  group: "Thread group",
  tag: "Tag",
  branch: "Branch",
  pr: "Pull request",
  environment: "Environment",
  recency: "Last active",
};

export const SORT_LABELS: Readonly<Record<CombSort, string>> = {
  attention: "Needs attention",
  recent: "Newest activity",
  oldest: "Oldest activity",
  title: "Title",
};

/** For a thread whose project is gone. */
export const NO_PROJECT_LABEL = "No project";
