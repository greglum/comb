import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { readJob } from "./agent.mjs";
import {
  AGENT_LABEL,
  CURRENT,
  GITHUB_INBOX_STATE_FILE,
  GITHUB_PROFILE_STATE_FILE,
  INBOX_AGENT_LABEL,
  IS_TRIAL,
  PROFILE_AGENT_LABEL,
  REPO,
  SIDEBAR_FILE,
  SOURCE,
  USERDATA,
} from "./config.mjs";
import { canonicalPath } from "./files.mjs";
import { readJson } from "./github-inbox.mjs";
import { loadOverlay } from "./overlay.mjs";
import { isPublishedWhole } from "./publish.mjs";
import { buildId, installedVersion, isStringArray, readBuildInfo, readState, stagedBuilds } from "./state.mjs";

/**
 * launchd reports the last finished run, so the code of a running job belongs to the run before it.
 * Only the job's own line counts, indented by one tab. A job that never exited, or that a signal
 * ended, has no number here.
 */
function lastExit(job) {
  const code = Number(/^\tlast exit code = (\d+)/m.exec(job)?.[1] ?? 0);
  if (code === 0) return "";
  return /^\tstate = running$/m.test(job)
    ? `. Running now. The run before this one exited with code ${code}`
    : `. WARNING: the last run exited with code ${code}`;
}

const JOB_ACTIONS = { "install-agent": "watch-run", "install-inbox-agent": "github-inbox", "install-profile-agent": "github-profile" };

/**
 * The values in one block of `launchctl print`, without its indent and otherwise exact. The full name
 * is matched, because "environment" also ends two other names.
 */
function jobBlock(job, name) {
  const [, indent, body] = new RegExp(`^(\\t*)${name} = \\{\\n([\\s\\S]*?)^\\1\\}$`, "m").exec(job) ?? [];
  return body ? body.split("\n").slice(0, -1).map((line) => line.slice(indent.length + 1)) : [];
}

/**
 * The updater's install command with the settings that are in force here. Without them it would replace
 * another job, or store another source or app. Those two belong to the trial when this is one.
 */
const installUpdater = () =>
  ["T3_COMB_AGENT_LABEL", ...(IS_TRIAL ? [] : ["T3_COMB_SOURCE", "T3_COMB_APP"])]
    .filter((name) => process.env[name] !== undefined)
    .map((name) => `${name}='${process.env[name].replaceAll("'", `'\\''`)}' `)
    .join("") + "bin/comb install-agent";

/** `lastError` is why a GitHub check failed. Runs that wait to try again exit with 0, so the exit code does not say it. */
export function formatJob(job, installCommand, lastError) {
  const updater = installCommand === "install-agent";
  const command = updater ? installUpdater() : `bin/comb ${installCommand}`;
  if (job === null) return `not loaded (${updater ? "" : "optional, "}${command})`;
  // Trial snapshots never use the live collectors, and installing a job in a trial is forbidden.
  if (IS_TRIAL && !updater) return "loaded";
  const exit = lastError ? `. WARNING: the last check failed: ${lastError}. It tries again later` : lastExit(job);
  const args = jobBlock(job, "arguments");
  const at = args.findIndex((arg) => arg.endsWith("/bin/comb"));
  // launchctl prints one value per line, so a path with a line break cannot be read back.
  if (at === -1 || /\n/.test(REPO + SOURCE)) return `loaded (checkout unknown)${exit}`;
  const script = args[at];
  const action = args.slice(at + 1).join(" ");
  const expected = updater ? REPO : SOURCE;
  const warning = (problem) => `WARNING: ${problem}. Run ${command} in ${expected}${exit}`;

  // launchd starts a job in /, so a relative path in it does not start from this checkout.
  const installed = canonicalPath(resolve("/", script));
  if (!installed || installed !== canonicalPath(join(expected, "bin/comb"))) {
    return warning(`another checkout (${script}) ${updater ? "can replace this build" : "writes GitHub data outside the Comb project"}`);
  }
  const wanted = JOB_ACTIONS[installCommand];
  if (at > 1 || (at === 1 && basename(args[0]) !== "node")) return warning("this job does not start Comb the way the installer does");
  if (action !== wanted) return warning(`this job runs ${action ? `bin/comb ${action}` : "no command"}, not ${wanted}`);
  // A trial has its own source, and the live updater is not meant to build that one.
  if (updater && !IS_TRIAL) {
    const given = jobBlock(job, "environment").find((line) => line.startsWith("T3_COMB_SOURCE => "))?.slice("T3_COMB_SOURCE => ".length);
    const source = given === undefined ? REPO : resolve("/", given);
    // Not by real path, because the build id includes the path as written.
    if (source !== SOURCE) {
      return warning(`this job builds another Comb source (${source})`);
    }
  }
  return `loaded${exit}`;
}

function savedFrontend() {
  const file = join(USERDATA, "desktop-settings.json");
  let chosen = null;
  try {
    if (existsSync(file)) chosen = JSON.parse(readFileSync(file, "utf8")).customFrontend;
  } catch {
    return `unreadable (${file})`;
  }
  if (!chosen) return "bundled. Choose View > Use Custom Frontend... to use Comb";
  const current = canonicalPath(CURRENT);
  const ours = current !== null && canonicalPath(chosen.directory) === current;
  return ours ? "Comb" : `another custom frontend (${chosen.directory ?? chosen.server})`;
}

export function formatSidebarEdits(seams, missing = []) {
  if (!seams) return null;
  if (seams === "none") return "MISSING, so the sidebar has no Comb row";
  if (missing.length > 0) {
    const names = missing.map((path) => path.split("/").at(-1)).join(" and ");
    return missing.includes(SIDEBAR_FILE)
      ? `PARTIAL (missed ${names}, so the sidebar has no Comb row)`
      : `PARTIAL (missed ${names})`;
  }
  return { patch: "in place", fallback: "in place, by the fallback" }[seams] ?? null;
}

function sidebarEditsFor(published) {
  if (!published) return null;
  // Without a readable comb-build.json, state.json says what was published.
  const info = readBuildInfo(CURRENT);
  const liveSeams = info?.id === published.id ? info.seams : null;
  const how = liveSeams?.how ?? published.seams;
  const missing = isStringArray(liveSeams?.missing)
    ? liveSeams.missing
    : isStringArray(published.missingSeams)
      ? published.missingSeams
      : [];
  return formatSidebarEdits(how, missing);
}

const RETEST = "bin/comb sync --browser-tests";

/**
 * What a sync would publish now: the installed version with this checkout's source. A plain sync
 * publishes a refused build too, so the advice names it only when the target is known not to be one.
 */
function targetFor(installed, refused) {
  let hash = null;
  let error;
  try {
    ({ hash } = loadOverlay());
  } catch (caught) {
    error = caught;
  }
  const id = installed && hash ? buildId(installed, hash) : null;
  const isRefused = refused.includes(id);
  let advice = `Run ${isRefused ? RETEST : "bin/comb sync"}`;
  if (error || (!id && refused.length > 0)) {
    advice = `Run bin/comb status again once the ${error ? "Comb source" : "app version"} is readable`;
  }
  return { id, hash, refused: isRefused, error, advice };
}

function matchFor(published, installed, held, { id, refused, advice }) {
  if (!published) return `nothing is published yet. ${advice}`;
  if (!installed) return "unknown (app version is unreadable)";
  if (published.version !== installed) {
    // After a rollback to an older Nightly a sync would undo it. The Comb source row explains that.
    const rolledBack = held.includes(id) && !refused;
    return `NO, Comb is on another version than the app${rolledBack ? "" : `. ${advice}`}`;
  }
  if (readBuildInfo(CURRENT)?.id !== published.id || !isPublishedWhole(CURRENT, published.id)) {
    return `NO, published files are missing or damaged. ${advice}`;
  }
  return "yes";
}

/**
 * Whether the published build holds this checkout's Comb source. Match is about the app version and
 * the files, and can say yes for an old overlay.
 */
function overlayFor(published, held, target) {
  if (target.error) return `unknown (this checkout's source cannot be read: ${target.error.message})`;
  // A release can be refused before anything was ever published.
  if (!published && !target.refused) return null;
  const live = readBuildInfo(CURRENT);
  // Before the rollback, whose advice would publish the refused build.
  if (target.refused) {
    const isLive = live?.id === target.id && isPublishedWhole(CURRENT, target.id);
    const state = isLive
      ? "current, but it failed the browser tests of a release."
      : `HELD, ${target.id} failed the browser tests of a release.\n               The background run skips it.`;
    return `${state} Run ${RETEST} to test it again.\n               Without --browser-tests, sync ${isLive ? "leaves it live" : "publishes it anyway"}`;
  }
  if (target.id && live?.id !== target.id && held.includes(target.id)) {
    return `HELD, you rolled back from ${target.id}.\n               The background run skips only that build. bin/comb sync publishes it again`;
  }
  if (live?.id !== published.id || typeof live.hash !== "string" || !live.hash) {
    return "unknown (the published build does not say which source it has)";
  }
  if (live.hash === target.hash) return "current";
  return `CHANGED, the published build is not from this checkout's current source. ${target.advice}`;
}

export function status() {
  const { published, lastFailure, held, refused, problems } = readState();
  const installed = installedVersion();
  const target = targetFor(installed, refused);
  const rows = {
    "App version": installed ?? "unreadable (missing, updating, or not a nightly)",
    "Comb version": published ? `${published.id}, published ${published.at}` : "none",
    Match: matchFor(published, installed, held, target),
    "Comb source": overlayFor(published, held, target),
    "Sidebar edits": sidebarEditsFor(published),
    "Saved frontend": savedFrontend(),
    "Live window": "not checked. Verify the folder in View > Use Custom Frontend…",
    "Staged builds": stagedBuilds().join("\n               ") || "none",
    "Rolled back": held.length ? `${held.join(", ")} (only these exact builds are held)` : null,
    "Background run": formatJob(readJob(AGENT_LABEL), "install-agent"),
    "GitHub inbox": formatJob(readJob(INBOX_AGENT_LABEL), "install-inbox-agent", readJson(GITHUB_INBOX_STATE_FILE)?.lastError),
    "GitHub profile": formatJob(readJob(PROFILE_AGENT_LABEL), "install-profile-agent", readJson(GITHUB_PROFILE_STATE_FILE)?.lastError),
    "Last failure": lastFailure
      ? `${lastFailure.version} at ${lastFailure.step}, ${lastFailure.at}\n               ${lastFailure.log ?? ""}`
      : "none",
    Problems: Object.entries(problems)
      .map(([task, { at, message }]) => `${task} since ${at}\n               ${message}`)
      .join("\n               "),
  };
  for (const [name, value] of Object.entries(rows)) if (value) console.log(`${name.padEnd(15)}${value}`);
}
