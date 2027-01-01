import { spawnSync } from "node:child_process";
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { HEAVY_JOB, INSIDE_HEAVY_JOB, IS_TRIAL, LOCK, LOGS, TOOL_PATH } from "./config.mjs";

const KEEP_LOGS = 20;
const TAIL_LINES = 30;
const MINUTE = 60_000;
const MAX_OUTPUT = 64 * 1024 * 1024;
/** What lockf answers when another run has the lock. */
const LOCK_BUSY = 75;

export class StepError extends Error {
  constructor(step, detail, { log = null, interrupted = false, cancelled = false } = {}) {
    super(`${step} failed${log ? ` (log: ${log})` : ""}\n${detail}`);
    this.step = step;
    this.detail = detail;
    this.log = log;
    this.interrupted = interrupted;
    this.cancelled = cancelled;
  }
}

// A terminal inside T3 Code carries T3CODE_* and VITE_* values that would be baked into the bundle.
// Without the proxy, git and pnpm fail here on a network where the user's own clone worked.
const PROXIES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap((name) => [name, name.toLowerCase()]);
const PASSED_THROUGH = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "LANG", ...PROXIES, INSIDE_HEAVY_JOB];
/** Where every subprocess looks for tools. The Node that runs Comb comes first, so a build never mixes two. */
export const RUN_PATH = [dirname(process.execPath), TOOL_PATH].join(delimiter);
const cleanEnv = {
  ...Object.fromEntries(
    PASSED_THROUGH.filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
  ),
  PATH: RUN_PATH,
  CI: "1",
  GIT_TERMINAL_PROMPT: "0",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
};
/** Only git may use the SSH agent, for a clone whose `origin` is an SSH address. No package or build script sees it. */
const envOf = (command) =>
  command === "git" && process.env.SSH_AUTH_SOCK ? { ...cleanEnv, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : cleanEnv;

let logFile = null;

/** Opened by the first step, so runs with nothing to do leave no log behind. */
function openLog() {
  if (logFile) return logFile;
  mkdirSync(LOGS, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  logFile = join(LOGS, `run-${stamp}.log`);
  writeFileSync(logFile, `$ comb ${process.argv.slice(2).join(" ")}\n`);
  const runs = readdirSync(LOGS)
    .filter((name) => /^run-.*\.log$/.test(name))
    .sort();
  for (const name of runs.slice(0, -KEEP_LOGS)) rmSync(join(LOGS, name));
  return logFile;
}

const tail = (text) => stripVTControlCharacters(text).trimEnd().split("\n").slice(-TAIL_LINES).join("\n");

/** Git can repeat a remote's URL, and that can hold a password or a token. */
export const hideCredentials = (text) =>
  text
    .replace(/(['"]?[a-z][a-z0-9+.-]*:\/\/)?\S+@/gi, "$1***@")
    .replace(/(:\/\/[^\s?#]*)[?#]\S*/g, (match, base) => {
      const trail = /(['"][:,;.]?|[:,;.])$/.exec(match)?.[1] ?? "";
      return `${base}?***${trail}`;
    });

const INSTALL = {
  git: "Install it with `xcode-select --install` or `brew install git`.",
  node: "Install it with `brew install node`.",
  pnpm: "Install it with `brew install pnpm` or `npm install -g pnpm`.",
};

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Without this a missing tool is only `spawn pnpm ENOENT`, which says neither where Comb looked nor what to do. */
export function requireTool(command, path = RUN_PATH) {
  const folders = [...new Set(path.split(delimiter))];
  if (folders.some((folder) => isExecutable(join(folder, command)))) return;
  throw new StepError(
    `find ${command}`,
    `Comb needs \`${command}\` and did not find it. It does not use your shell's PATH. It looked in:\n  ${folders.join("\n  ")}\n${INSTALL[command]} Then run this again.`,
  );
}

/** A command that ran out of time can still answer 0, when it handles the signal that ends it. */
const succeeded = (result) => !result.error && result.status === 0;

/** Hang up, interrupt, kill and terminate. heavy-job and shells report such an end of a command as 128 plus the signal. */
const STOPPED = new Set([129, 130, 137, 143]);
/** The ends that somebody asks for. A timeout, a crash or a forced kill can be the build's own fault. */
const CANCELLED = new Set([129, 130, 143, "SIGHUP", "SIGINT", "SIGTERM"]);

/**
 * Runs one named step with its output in the run log. Throws StepError with the log tail.
 * `remote` is for git commands that talk to a remote: credentials reach neither the log nor the error.
 */
export function step(name, command, args, { cwd, env = {}, heavy = false, remote = false, timeout } = {}) {
  // heavy-job refuses to nest, so a run already inside one goes straight through.
  const queued = heavy && existsSync(HEAVY_JOB) && !process.env[INSIDE_HEAVY_JOB];
  const [file, argv] = queued ? [HEAVY_JOB, ["--", command, ...args]] : [command, args];
  const log = openLog();
  appendFileSync(log, `\n== ${name}: ${[command, ...args].join(" ")}\n`);
  const from = statSync(log).size;
  const started = Date.now();
  const fd = openSync(log, "a");
  const result = spawnSync(file, argv, {
    cwd,
    env: { ...envOf(command), ...env },
    stdio: remote ? ["ignore", "pipe", "pipe"] : ["ignore", fd, fd],
    maxBuffer: MAX_OUTPUT,
    // A heavy step may wait hours for its turn. The limit only stops a hang from holding the lock forever.
    timeout: timeout ?? (heavy ? 180 : 10) * MINUTE,
  });
  closeSync(fd);
  if (remote) appendFileSync(log, hideCredentials(`${result.stdout ?? ""}${result.stderr ?? ""}`));
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (succeeded(result)) {
    console.log(`  ${name}: ${seconds} s`);
    return;
  }
  const output = readFileSync(log).subarray(from).toString();
  const reason = result.error?.message ?? (result.signal ? `stopped by ${result.signal}` : `exit ${result.status}`);
  throw new StepError(name, `${reason} after ${seconds} s\n${tail(output)}`, {
    log,
    interrupted: Boolean(result.error) || result.status === null || STOPPED.has(result.status),
    // A timeout ends the command with SIGTERM too, but then there is an error.
    cancelled: !result.error && CANCELLED.has(result.signal ?? result.status),
  });
}

/** The same failure reporting for a step that runs in this process. */
export function inProcess(name, run) {
  try {
    return run();
  } catch (error) {
    const log = openLog();
    appendFileSync(log, `\n== ${name}\n${error.stack}\n`);
    throw new StepError(name, error.message, { log });
  }
}

export function note(text) {
  console.log(text);
  if (logFile) appendFileSync(logFile, `${text}\n`);
}

/** Quick read-only command. Returns its output, or null when it fails. */
export function probe(command, args) {
  const result = spawnSync(command, args, { env: envOf(command), encoding: "utf8", timeout: MINUTE });
  return succeeded(result) ? result.stdout : null;
}

/** Quick command whose output is needed. Throws StepError when it fails. `remote` is as for step. */
export function capture(name, command, args, { remote = false } = {}) {
  const result = spawnSync(command, args, {
    env: envOf(command),
    encoding: "utf8",
    timeout: 2 * MINUTE,
    maxBuffer: MAX_OUTPUT,
  });
  if (succeeded(result)) return result.stdout;
  const output = result.error?.message ?? (result.stderr || result.stdout);
  throw new StepError(name, tail(remote ? hideCredentials(output) : output), {
    interrupted: Boolean(result.error) || result.status === null,
  });
}

export function notify(message) {
  note(`[notify] ${message}`);
  if (IS_TRIAL) return;
  const script = `on run argv
display notification (item 1 of argv) with title "Comb"
end run`;
  spawnSync("/usr/bin/osascript", ["-e", script, message], { timeout: MINUTE });
}

/**
 * Runs this same command again while holding the lock, and exits with its result. The system drops
 * the lock when the run ends in any way, so a killed run never leaves one behind.
 */
export function holdLock({ skipIfBusy = false } = {}) {
  if (process.env.T3_COMB_LOCKED) return;
  mkdirSync(dirname(LOCK), { recursive: true });
  const again = [process.execPath, ...process.argv.slice(1)];
  const { status, error } = spawnSync("/usr/bin/lockf", ["-k", "-s", "-t", "0", LOCK, ...again], {
    stdio: "inherit",
    env: { ...process.env, T3_COMB_LOCKED: "1" },
  });
  if (error) console.error(`Comb could not start lockf, the macOS tool that keeps two runs apart: ${error.message}`);
  const isBusy = status === LOCK_BUSY;
  if (isBusy && !skipIfBusy) console.error("Another Comb run is busy. Try again when it is done.");
  process.exit(isBusy && skipIfBusy ? 0 : (status ?? 1));
}
