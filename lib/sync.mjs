import { existsSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { APP, BUILDS, CLONE, CURRENT, LOGS, SEAM_FILES } from "./config.mjs";
import { askOrigin, buildComb, requireClone } from "./build.mjs";
import { writeJson } from "./files.mjs";
import { loadOverlay } from "./overlay.mjs";
import { isPublishedWhole, publish } from "./publish.mjs";
import { StepError, capture, inProcess, note, notify, probe, requireTool } from "./run.mjs";
import {
  buildId,
  buildInfo,
  installedVersion,
  isStringArray,
  pruneBuilds,
  readBuildInfo,
  readState,
  stagedBuilds,
  updateState,
  versionOf,
} from "./state.mjs";
import { verifyBuild } from "./verify.mjs";
import { compareVersions, newestVersion, parseVersion } from "./version.mjs";

const HOUR = 3_600_000;
/** The same input fails the same way here, so the background run waits before it tries again. */
const REPEATABLE = new Set(["overlay", "routes", "check", "test", "browser-test", "build", "verify", "seams"]);
const RETRY_AFTER = 6 * HOUR;

const VALID_SEAM_HOW = new Set(["patch", "fallback", "none"]);
const VALID_SEAM_FILES = new Set(SEAM_FILES);

export const isValidSeams = (seams) =>
  Boolean(
    seams &&
      typeof seams === "object" &&
      !Array.isArray(seams) &&
      VALID_SEAM_HOW.has(seams.how) &&
      Array.isArray(seams.missing) &&
      seams.missing.every((item) => typeof item === "string" && VALID_SEAM_FILES.has(item)),
  );

export const hasMissingSeams = (seams) =>
  !(isValidSeams(seams) && seams.how !== "none" && seams.missing.length === 0);

const noNightlyApp = () =>
  `${existsSync(APP) ? `${APP} is not a T3 Code Nightly app, or it is updating now` : `There is no app at ${APP}`}. Comb needs T3 Code Nightly. Install it there, or set T3_COMB_APP to where it is.`;

/**
 * Builds if needed, then publishes. `auto` is the background run: it respects a rollback
 * and does not repeat a failure that would only fail again. `browserTests` is for a release: the
 * build must have passed the browser tests, so one made without them is built again.
 */
export function sync({ version: wanted, stageOnly = false, force = false, auto = false, browserTests = false } = {}) {
  if (wanted && !parseVersion(wanted)) throw new Error(`Not a nightly version: ${wanted}`);
  const version = wanted ?? installedVersion();
  if (!version) {
    // The background run can meet the app halfway through an update, which is not an error.
    if (!auto) throw new Error(noNightlyApp());
    note("No nightly version to read from the app. It may be updating now. Try again later.");
    return;
  }
  const overlay = loadOverlay();
  const id = buildId(version, overlay.hash);
  const state = readState();

  const refused = state.refused.includes(id);
  const passed = (dir) => {
    const info = readBuildInfo(dir);
    // A release by an older Comb could pass without the sidebar edits.
    return !refused && info?.browserTests === true && !hasMissingSeams(info.seams);
  };

  if (!force && !stageOnly && isLive(state, id) && (!browserTests || passed(CURRENT))) {
    return void (auto || note(`${id} is already published.`));
  }

  const staged = isUsable(id, version);
  const untested = browserTests && !passed(join(BUILDS, id));

  if (!force) {
    if (stageOnly && staged && !untested) return void (auto || note(`${id} is already staged.`));
    // Building a refused one ahead would only end in "builds again", and it would still not be published.
    if (auto && (refused || (!stageOnly && state.held.includes(id)))) return;
    const failure = state.failures[id];
    if (
      auto &&
      failure?.repeatable &&
      (!staged || failure.step === "seams") &&
      Date.now() - Date.parse(failure.at) < RETRY_AFTER
    ) {
      return;
    }
  }

  try {
    let builtSeams = null;
    if (!staged || force || untested) {
      requireClone();
      for (const tool of ["node", "pnpm"]) requireTool(tool);
      note(`Building ${id}`);
      builtSeams = buildComb({ version, id, overlay, browserTests });
    }
    if (browserTests) updateState({ refused: state.refused.filter((entry) => entry !== id) });
    const { seams } = buildInfo(join(BUILDS, id));
    const seamsMissing = hasMissingSeams(seams);
    // The app can update during a build. Then this build is for the wrong version.
    const appVersion = stageOnly || wanted !== undefined ? version : installedVersion();
    const live = !stageOnly && appVersion === version;
    if (live && auto && seamsMissing) {
      const missing = Array.isArray(seams?.missing) && seams.missing.length ? seams.missing.join(", ") : "unknown";
      throw new StepError(
        "seams",
        `${id} was staged with incomplete seams (how: ${seams?.how ?? "unknown"}, missing: ${missing}). Automatic publication was skipped so the last good build stays live.`,
      );
    }
    if (seamsMissing && (builtSeams || live)) {
      const names = (seams.missing.length ? seams.missing : SEAM_FILES).map((path) => path.split("/").at(-1)).join(" and ");
      const warning = `${version}: built without the edits to ${names}. Comb may have no way in from the sidebar.`;
      // Whoever publishes an earlier build by hand is looking at the terminal.
      if (builtSeams) notify(warning);
      else note(`Warning: ${warning}`);
    } else if (builtSeams?.how === "fallback") {
      note("  The sidebar patch is out of date; the fallback edits worked. Rebase the Comb branch and save.");
    }
    if (live) {
      if (wanted !== undefined) noteOtherVersion(version);
      publishBuild(id);
    } else {
      note(`Staged ${id}`);
      if (appVersion !== version) {
        const now = appVersion ? `is now ${appVersion}` : "cannot be read right now";
        // A release may have refused the build for the new version. Status names the right command.
        const command = browserTests ? "Run `bin/comb sync --browser-tests` again." : "Run `bin/comb status` to see what to run next.";
        const next = auto ? "The background run will try again." : command;
        note(`Not published: the app changed version during the build. It was ${version} and ${now}. ${next}`);
      }
    }
    recordSuccess(version, live);
  } catch (error) {
    if (error.step === "browser-test" && !error.cancelled) refuse(id);
    recordFailure(id, version, error);
    error.recorded = true;
    throw error;
  }
  pruneBuilds(id);
}

/** Disk trouble or a stray cleanup can damage a build that waited here. Then it is built again. */
export const isPublishableInfo = (info) =>
  Boolean(
    info &&
      typeof info.version === "string" &&
      info.version &&
      typeof info.hash === "string" &&
      info.hash &&
      isValidSeams(info.seams),
  );

function isUsable(id, version) {
  if (!stagedBuilds().includes(id)) return false;
  const info = readBuildInfo(join(BUILDS, id));
  if (!isPublishableInfo(info) || info.id !== id || info.version !== version) {
    note(`${id} is damaged. Missing or invalid comb-build.json.`);
    return false;
  }
  try {
    verifyBuild(join(BUILDS, id), version);
    return true;
  } catch (error) {
    note(`${id} is damaged. ${error.message}`);
    return false;
  }
}

const liveId = () => readBuildInfo(CURRENT)?.id ?? null;

const isLive = (state, id) =>
  state.published?.id === id && liveId() === id && isPublishedWhole(CURRENT, id);

/** Kept apart from the failures, which any later run of this build replaces or clears. */
function refuse(id) {
  updateState({ refused: [...new Set([...readState().refused, id])] });
  // The files still work, but an earlier pass no longer counts, also once a publish by hand clears the above.
  const info = readBuildInfo(join(BUILDS, id));
  if (info?.browserTests) writeJson(join(BUILDS, id, "comb-build.json"), { ...info, browserTests: false });
}

function publishBuild(id) {
  // Before the files go live, so that nothing after that can swallow it.
  if (readState().refused.includes(id)) {
    note(`Warning: ${id} failed the browser tests of a release. Publishing it because you asked for it.`);
  }
  const { version, hash, seams } = inProcess("publish", () => {
    const info = buildInfo(join(BUILDS, id));
    if (!isPublishableInfo(info)) {
      throw new Error(`${id} has invalid build metadata in comb-build.json.`);
    }
    const { leftovers } = publish(join(BUILDS, id), CURRENT, id);
    if (leftovers) note(`Warning: old files in ${CURRENT} could not be removed. The next publish tries again. ${leftovers.message}`);
    return info;
  });
  const { history, held, refused } = readState();
  updateState({
    published: {
      id,
      version,
      hash,
      seams: seams.how,
      missingSeams: seams.missing,
      at: new Date().toISOString(),
    },
    history: [id, ...history.filter((entry) => entry !== id)],
    held: held.filter((entry) => entry !== id),
    refused: refused.filter((entry) => entry !== id),
  });
  note(`Published ${id} to ${CURRENT}`);
}

function recordFailure(id, version, error) {
  const step = error.step ?? "unexpected";
  const { failures } = readState();
  // By build, because changed source is a new try. Every step counts, so two that alternate stay quiet.
  const old = failures[id];
  const before = isStringArray(old?.notified) ? old.notified : old ? [old.step] : [];
  const known = before.includes(step);
  const lastFailure = {
    version,
    step,
    at: new Date().toISOString(),
    log: error.log ?? null,
    repeatable: REPEATABLE.has(step) && !error.interrupted,
    notified: known ? before : [...before, step],
  };
  updateState({ lastFailure, failures: { ...failures, [id]: lastFailure } });
  if (!known) notify(`${version} failed at ${step}. The last good build stays. Run bin/comb status.`);
}

/** Settles failures of this version. Older ones only end once this build is the live one. */
function recordSuccess(version, live) {
  const { failures } = readState();
  const open = Object.entries(failures).filter(([, old]) => {
    const order = compareVersions(old.version, version);
    return order > 0 || (order < 0 && !live);
  });
  if (open.length === Object.keys(failures).length) return;
  updateState({ failures: Object.fromEntries(open), lastFailure: open.at(-1)?.[1] ?? null });
  notify(`${version} builds again.`);
}

export function rollback() {
  const state = readState();
  // The folder knows best: a run that stopped halfway can have left the history behind.
  const live = liveId() ?? state.published?.id ?? null;
  const earlier = state.history.filter((id) => id !== live);
  const target = earlier.find((id) => isUsable(id, versionOf(id)));
  if (!target) {
    throw new Error("No earlier build is kept. Use View > Restore Bundled Frontend in the app.");
  }
  // Held first: if the run dies after the switch, the background run would publish the build that was left.
  updateState({ held: [...new Set([...state.held, live])].filter(Boolean) });
  try {
    publishBuild(target);
  } catch (error) {
    // Nothing was switched, and a hold would keep the background run from repairing the build that is still live.
    if (error.step === "publish") updateState({ held: state.held });
    throw error;
  }
  updateState({ history: earlier.slice(earlier.indexOf(target)) });
  if (live) {
    // A sync builds the source as it is now, which may no longer be this build. Status knows which one.
    note(`The background run will not publish ${live} again. Before you sync, run \`bin/comb status\` to see what that publishes.`);
    note("Only that build is held. A newer Nightly or changed Comb source makes a new build, which is published.");
  }
  noteOtherVersion(versionOf(target));
}

function noteOtherVersion(version) {
  const installed = installedVersion();
  if (installed && installed !== version) note(`Note: this build is for ${version} and the app is ${installed}.`);
}

export function prebuild({ auto = false } = {}) {
  requireClone();
  const newest = newestVersion(
    askOrigin("the Nightly tags", ["the clone has no origin, or you cannot read it."], () =>
      capture("list tags", "git", ["-C", CLONE, "ls-remote", "--tags", "origin", "v*nightly*"], { remote: true }),
    ),
  );
  const installed = installedVersion();
  if (!newest || !installed) {
    if (!auto) note(`Nothing to build. ${installed ? `The origin of ${CLONE} has no nightly tags.` : noNightlyApp()}`);
    return;
  }
  if (compareVersions(newest, installed) <= 0) {
    if (!auto) note(`${installed} is the newest nightly.`);
    return;
  }
  sync({ version: newest, stageOnly: true, auto });
}

/** What launchd calls. A failed version must not stop the prebuild of the one that fixes it. */
export async function watchRun() {
  const agentLog = join(LOGS, "agent.log");
  if (existsSync(agentLog) && statSync(agentLog).size > 1_000_000) truncateSync(agentLog);
  const failed = new Set();
  const attempt = (task, work) => {
    const { [task]: known, ...others } = readState().problems;
    try {
      work();
      // The app can update after a failure, and then the next try is for another version.
      failed.delete(task);
      if (known) updateState({ problems: others });
    } catch (error) {
      failed.add(task);
      console.error(error.message);
      // A failed build already has its own record and its own message, and it got past the known problem.
      if (error.recorded) return void (known && updateState({ problems: others }));
      if (known?.message === error.message) return;
      updateState({ problems: { ...others, [task]: { at: new Date().toISOString(), message: error.message } } });
      // The update and the early build read the same source, so both can meet one problem.
      const isAnnounced = known || Object.values(others).some(({ message }) => message === error.message);
      if (!isAnnounced) notify(`Comb's ${task} did not work. Run bin/comb status.`);
    }
  };
  // The updater swaps the app in seconds, and the watch may not fire again when it is done.
  for (let tries = 0; !installedVersion() && tries < 12; tries += 1) await sleep(5_000);
  if (!installedVersion()) return;
  let version;
  const update = () => {
    while (installedVersion() && installedVersion() !== version) {
      version = installedVersion();
      attempt("update", () => sync({ auto: true }));
    }
  };
  update();
  if (probe("/usr/bin/pmset", ["-g", "ps"])?.includes("AC Power")) attempt("early build", () => prebuild({ auto: true }));
  // The app can also update during the early build, and that one is often for the new version.
  update();
  if (failed.size) process.exitCode = 1;
}
