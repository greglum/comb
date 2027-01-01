import { existsSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { BUILDS, CURRENT, INFO_PLIST, STATE_FILE } from "./config.mjs";
import { writeJson } from "./files.mjs";
import { note, probe } from "./run.mjs";
import { compareVersions, parseVersion } from "./version.mjs";

const KEEP_BUILDS = 4;
/** A finished build, or with a dot one that was being staged. Nothing else in the folder is ours. */
const OUR_BUILD = /^\.?\d+\.\d+\.\d+-nightly\.\d{8}\.\d+-[0-9a-f]{10}$/;

/**
 * history: published build ids, newest first. held: ids the user rolled back from.
 * refused: ids that failed the browser tests of a release. Only a pass or a publish by hand clears one.
 * problems: what the background run could not do, by task, so it says so once.
 * failures: what already failed, by build id, so the background run does not repeat it.
 */
const EMPTY = { published: null, lastFailure: null, history: [], held: [], refused: [], failures: {}, problems: {} };

export const isStringArray = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);
const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const hasStrings = (value, ...keys) => isRecord(value) && keys.every((key) => typeof value[key] === "string" && value[key]);

const isProblem = (value) => hasStrings(value, "at", "message");
const isFailure = (value) =>
  hasStrings(value, "version", "step", "at") &&
  parseVersion(value.version) !== null &&
  (value.log == null || typeof value.log === "string");
const keepValid = (records, isValid) => Object.fromEntries(Object.entries(records).filter(([, value]) => isValid(value)));

export function readState() {
  if (!existsSync(STATE_FILE)) return { ...EMPTY };
  const text = readFileSync(STATE_FILE, "utf8");
  try {
    const parsed = JSON.parse(text);
    const valid =
      isRecord(parsed) &&
      (parsed.published === undefined || parsed.published === null || hasStrings(parsed.published, "id", "version")) &&
      (parsed.history === undefined || isStringArray(parsed.history)) &&
      (parsed.held === undefined || isStringArray(parsed.held)) &&
      (parsed.refused === undefined || isStringArray(parsed.refused)) &&
      (parsed.failures === undefined || isRecord(parsed.failures)) &&
      (parsed.problems === undefined || isRecord(parsed.problems));
    if (!valid) throw new Error("Invalid state.json shape");
    const state = { ...EMPTY, ...parsed };
    // Dropped one by one, because recovering the whole file would forget the rollback pins.
    return {
      ...state,
      lastFailure: isFailure(state.lastFailure) ? state.lastFailure : null,
      failures: keepValid(state.failures, isFailure),
      problems: keepValid(state.problems, isProblem),
    };
  } catch (error) {
    return recoverState(error);
  }
}

/** Saved at once, or the next read would find no file and forget what is published. */
function recoverState(error) {
  const aside = `${STATE_FILE}.corrupt.${Date.now()}`;
  renameSync(STATE_FILE, aside);
  const live = readBuildInfo(CURRENT);
  const published = live && {
    id: live.id,
    version: live.version,
    hash: live.hash ?? null,
    seams: live.seams?.how ?? null,
    missingSeams: live.seams?.missing ?? [],
    at: live.at,
  };
  const state = { ...EMPTY, published, history: live ? [live.id] : [] };
  writeJson(STATE_FILE, state);
  note(`Warning: state.json was corrupt (${error.message}). Moved it to ${aside} and rebuilt it. Rollback pins, failed release checks and earlier history are lost.`);
  return state;
}

export const updateState = (change) => writeJson(STATE_FILE, { ...readState(), ...change });

/** Null while the app is missing or half replaced by its updater. */
export function installedVersion() {
  const text = probe("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", INFO_PLIST]);
  const version = text?.trim();
  return version && parseVersion(version) ? version : null;
}

export const buildId = (version, hash) => `${version}-${hash}`;
export const versionOf = (id) => id.slice(0, id.lastIndexOf("-"));

function parseBuildInfo(dir) {
  const file = join(dir, "comb-build.json");
  if (!existsSync(file)) return { ok: false, error: `Missing ${file}` };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { ok: false, error: `Invalid JSON in ${file}: ${error.message}` };
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    typeof parsed.id !== "string" ||
    !parsed.id ||
    typeof parsed.version !== "string" ||
    !parsed.version ||
    typeof parsed.at !== "string" ||
    !parsed.at
  ) {
    return { ok: false, error: `Invalid metadata in ${file}: expected string id, version, and at` };
  }
  return { ok: true, info: parsed };
}

export function readBuildInfo(dir) {
  const result = parseBuildInfo(dir);
  return result.ok ? result.info : null;
}

export function buildInfo(dir) {
  const result = parseBuildInfo(dir);
  if (!result.ok) throw new Error(result.error);
  return result.info;
}

/** Finished builds, newest first. A half-staged one still has its temporary name. */
export function stagedBuilds() {
  if (!existsSync(BUILDS)) return [];
  const entries = [];
  for (const name of readdirSync(BUILDS)) {
    if (!OUR_BUILD.test(name) || name.startsWith(".")) continue;
    const info = readBuildInfo(join(BUILDS, name));
    if (!info) continue;
    entries.push({ name, info });
  }
  return entries
    .sort((a, b) => compareVersions(versionOf(b.name), versionOf(a.name)) || b.info.at.localeCompare(a.info.at))
    .map((entry) => entry.name);
}

/** `made` is the build this run staged, which can be for an older version than the ones that wait. */
export function pruneBuilds(made) {
  const { history } = readState();
  const pinned = history.slice(0, 2);
  // Only the newest build of each version, because an older one has source that was replaced since.
  const newest = stagedBuilds().filter((id, at, all) => at === 0 || versionOf(id) !== versionOf(all[at - 1]));
  // Prebuilds arrive faster than app updates and must not push out what is live or the way back.
  const keep = new Set([made, ...newest.slice(0, KEEP_BUILDS), ...pinned]);
  if (!existsSync(BUILDS)) return;
  for (const name of readdirSync(BUILDS)) {
    if (!OUR_BUILD.test(name) || keep.has(name)) continue;
    if (!name.startsWith(".") && !readBuildInfo(join(BUILDS, name))) {
      note(`Pruning corrupt staged build ${name}: missing or invalid comb-build.json`);
    }
    rmSync(join(BUILDS, name), { recursive: true, force: true });
  }
}
