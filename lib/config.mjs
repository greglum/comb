import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const home = homedir();
const env = process.env;

// A blank value is neither unset nor a path. A blank T3_COMB_HOME would turn off the trial guard.
for (const name of ["T3_COMB_HOME", "T3_COMB_SOURCE", "T3_COMB_APP", "T3_COMB_DEV_TREE"]) {
  if (env[name] !== undefined && !env[name].trim()) {
    throw new Error(`${name} is set but blank. Give it a path or unset it.`);
  }
  // Written back because the CLI moves to the repo folder and then starts itself again under the lock.
  if (env[name] !== undefined) env[name] = resolve(env[name]);
}
if (env.T3_COMB_AGENT_LABEL !== undefined && !env.T3_COMB_AGENT_LABEL.trim()) {
  throw new Error("T3_COMB_AGENT_LABEL is set but blank. Give it a label or unset it.");
}

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const AGENT_LABEL = env.T3_COMB_AGENT_LABEL ?? "local.t3-comb";
/** The optional GitHub inbox job. T3_COMB_AGENT_LABEL names only the update job, so it does not change this. */
export const INBOX_AGENT_LABEL = "local.t3-comb.github-inbox";
/** The optional GitHub profile job. Fixed for the same reason. */
export const PROFILE_AGENT_LABEL = "local.t3-comb.github-profile";
// Ignoring case, because the label is also the plist file name and Mac disks usually ignore case.
for (const [label, job] of [[INBOX_AGENT_LABEL, "inbox"], [PROFILE_AGENT_LABEL, "profile"]]) {
  if (AGENT_LABEL.toLowerCase() === label) {
    throw new Error(`T3_COMB_AGENT_LABEL cannot be ${label}. The GitHub ${job} job uses that label.`);
  }
}

/** Where gh keeps its sign-in, when it is not the default folder. Only paths, never a token. */
export const GH_PATHS = Object.fromEntries(
  ["GH_CONFIG_DIR", "XDG_CONFIG_HOME"].filter((name) => env[name]?.trim()).map((name) => [name, resolve(env[name])]),
);

/** Holds overlay/ and patches/. Overridden only to try another overlay. */
export const SOURCE = env.T3_COMB_SOURCE ?? REPO;
export const APP = env.T3_COMB_APP ?? "/Applications/T3 Code (Nightly).app";
export const INFO_PLIST = join(APP, "Contents/Info.plist");
export const USERDATA = join(home, ".t3/userdata");

export const CLONE = join(home, "repos/t3code");
/** Where `save` copies from. */
export const DEV_TREE = env.T3_COMB_DEV_TREE ?? join(home, "repos/.worktrees/t3code/custom-frontend");
export const BUILD_TREE = join(home, "repos/.worktrees/t3code/comb-build");

/** With T3_COMB_HOME set nothing real is published and no notification is shown. */
export const IS_TRIAL = Boolean(env.T3_COMB_HOME);
export const DATA = env.T3_COMB_HOME ?? join(home, ".local/share/t3-comb");
export const BUILDS = join(DATA, "builds");
export const CURRENT = join(DATA, "current");
export const STATE_FILE = join(DATA, "state.json");
export const LOGS = IS_TRIAL ? join(DATA, "logs") : join(home, ".local/state/t3-comb/logs");
/** Private, so git ignores it. A trial run keeps its own copy. */
export const GITHUB_INBOX_FILE = join(IS_TRIAL ? DATA : join(REPO, "agent"), "github-inbox.json");
export const GITHUB_INBOX_STATE_FILE = join(DATA, "github-inbox-state.json");
export const GITHUB_PROFILE_FILE = join(IS_TRIAL ? DATA : join(REPO, "agent"), "github-profile.json");
export const GITHUB_PROFILE_STATE_FILE = join(DATA, "github-profile-state.json");
/** Not moved by T3_COMB_HOME: every run shares the one build worktree. */
export const LOCK = join(home, ".local/state/t3-comb/lock");
export const PLIST = join(home, "Library/LaunchAgents", `${AGENT_LABEL}.plist`);
export const INBOX_PLIST = join(home, "Library/LaunchAgents", `${INBOX_AGENT_LABEL}.plist`);
export const PROFILE_PLIST = join(home, "Library/LaunchAgents", `${PROFILE_AGENT_LABEL}.plist`);

export const COMB_DIR = "apps/web/src/comb/";
export const ROUTE_FILE = "apps/web/src/routes/_chat.comb.tsx";
export const SIDEBAR_FILE = "apps/web/src/components/sidebar/SidebarChrome.tsx";
export const LOCATION_FILE = "apps/web/src/components/sidebar/mainAppLocation.ts";
export const SEAM_FILES = [SIDEBAR_FILE, LOCATION_FILE];
/** The browser tests a release must pass: keyboard triage, bulk settle with undo, and the composer. */
export const RELEASE_BROWSER_TESTS = [
  `${COMB_DIR}CombSidebar.browser.test.tsx`,
  `${COMB_DIR}CombComposer.browser.test.tsx`,
  `${COMB_DIR}outline/BulkSettle.browser.test.tsx`,
];
/** Tracked upstream, but the router plugin rewrites it on every build. */
export const GENERATED_FILES = ["apps/web/src/routeTree.gen.ts"];

export const isOverlayPath = (path) =>
  path === ROUTE_FILE || (path.startsWith(COMB_DIR) && !path.split("/").includes(".."));

const FNM_NODE_DIR = join(home, ".local/share/fnm/aliases/default/bin");
/** fnm shells have a throwaway node path, so launchd gets one of these. */
export const DURABLE_NODES = [join(FNM_NODE_DIR, "node"), "/opt/homebrew/bin/node", "/usr/local/bin/node"];
export const TOOL_PATH = [
  FNM_NODE_DIR,
  join(home, ".local/bin"),
  // Where pnpm's own installer puts it, since version 11 and before.
  join(home, "Library/pnpm/bin"),
  join(home, "Library/pnpm"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(":");
export const HEAVY_JOB = join(home, ".local/bin/heavy-job");
/** What heavy-job sets for the command it runs, and everything below that. */
export const INSIDE_HEAVY_JOB = "GREG_HEAVY_JOB_ACTIVE";
