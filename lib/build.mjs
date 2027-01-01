import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { BUILDS, BUILD_TREE, CLONE, DATA, RELEASE_BROWSER_TESTS, REPO, SEAM_FILES, SOURCE } from "./config.mjs";
import { canonicalPath, copyFile, listFiles, writeFile, writeJson } from "./files.mjs";
import { RUN_PATH, StepError, capture, inProcess, note, probe, requireTool, step } from "./run.mjs";
import { FALLBACKS } from "./seams.mjs";
import { verifyBuild } from "./verify.mjs";

const NODE = process.execPath;
const UPSTREAM = "https://github.com/pingdotgg/t3code.git";
/** An old app is as likely as an old Comb, and `git pull` does not help there. */
const OTHER_VERSION =
  'Update T3 Code if it is not the newest Nightly, get the newest Comb with `git pull`, and run this again. If you changed Comb yourself, follow "Make it your own" in docs/install.md instead of `git pull`.';
const WEB = join(BUILD_TREE, "apps/web");
// The user's checkout hooks are for worktrees people edit.
const git = (...args) => ["-c", "core.hooksPath=/dev/null", "-C", BUILD_TREE, ...args];

/**
 * Builds the overlay on top of one upstream version and stages the result. Publishes nothing.
 * `browserTests` is for a release: nothing is staged when one fails. Those tests do not open the sidebar itself.
 */
export function buildComb({ version, id, overlay, browserTests = false }) {
  const tag = `v${version}`;
  requireClone();
  fetchTag(tag);
  resetTree(tag);
  inProcess("overlay", () => {
    const taken = overlay.files.find(({ path }) => existsSync(join(BUILD_TREE, path)));
    if (taken) throw new Error(`Upstream now has its own ${taken.path}. Comb would overwrite it.`);
  });
  // Before the install, because no later step can repair a missing edit.
  const how = applySeams(tag, overlay.patch);
  if (browserTests) {
    inProcess("browser-test", () => {
      // The test runner skips a name that matches nothing as long as another one matches.
      const gone = RELEASE_BROWSER_TESTS.filter((wanted) => !overlay.files.some(({ path }) => path === wanted));
      if (gone.length) {
        throw new Error(`The overlay has no ${gone.join(" and no ")}. Update RELEASE_BROWSER_TESTS in lib/config.mjs.`);
      }
    });
  }
  for (const { path, content } of overlay.files) writeFile(join(BUILD_TREE, path), content);

  const env = { PATH: `${join(BUILD_TREE, "node_modules/.bin")}:${RUN_PATH}` };
  step("install", "pnpm", ["i", "--frozen-lockfile"], {
    cwd: BUILD_TREE,
    // Otherwise the install script writes a hook dispatcher into the clone every worktree shares.
    env: { VP_GIT_HOOKS: "0" },
    heavy: true,
  });
  // The router generator puts its temporary files in the working directory.
  step("routes", NODE, [join(REPO, "lib/gen-routes.mjs"), BUILD_TREE], { cwd: WEB });

  const targets = [...overlay.files.map(({ path }) => path), ...SEAM_FILES].filter((path) =>
    existsSync(join(BUILD_TREE, path)),
  );
  // Formatting cannot break the app, so a new upstream format rule must not hold back a build.
  try {
    step("check", "effect-tsgo", ["vp", "check", "--no-fmt", ...targets], { cwd: BUILD_TREE, env, heavy: true });
  } catch (error) {
    if (!error.interrupted) error.message += `\nThis Comb may not fit T3 Code ${tag}. ${OTHER_VERSION}`;
    throw error;
  }
  step("test", "vp", ["test", "run", "--project", "unit", "src/comb"], {
    cwd: WEB,
    env,
    heavy: true,
  });
  if (browserTests) {
    const files = RELEASE_BROWSER_TESTS.map((path) => relative("apps/web", path));
    step("browser-test", "vp", ["test", "run", "--project", "browser", ...files], { cwd: WEB, env, heavy: true });
  }
  rmSync(join(WEB, "dist"), { recursive: true, force: true });
  step("build", "vp", ["build"], {
    cwd: WEB,
    env: {
      ...env,
      APP_VERSION: version,
      // As in the official build. T3 Connect needs nothing: the app supplies its own settings.
      T3CODE_DESKTOP_UPDATE_REPOSITORY: "pingdotgg/t3code",
      T3CODE_WEB_SOURCEMAP: "0",
      // Local repo path, where the optional GitHub cards find their files.
      VITE_T3_COMB_REPO: SOURCE,
    },
    heavy: true,
  });
  const dist = join(WEB, "dist");
  inProcess("verify", () => verifyBuild(dist, version));
  stage(dist, id, { id, version, hash: overlay.hash, seams: { how, missing: [] }, browserTests, at: new Date().toISOString() });
  return how;
}

export function requireClone() {
  requireTool("git");
  // Without Apple's command line tools /usr/bin/git exists and only prints how to install them.
  capture("run git", "git", ["--version"]);
  const create = `git clone --filter=blob:none ${UPSTREAM} "${CLONE}"`;
  if (!existsSync(CLONE)) {
    throw new StepError(
      "find clone",
      `There is no T3 Code clone at ${CLONE}. Comb builds from that folder. Create it with:\n  ${create}`,
    );
  }
  let problem;
  try {
    const top = capture("find clone", "git", ["-C", CLONE, "rev-parse", "--show-toplevel"]).trim();
    if (canonicalPath(top) === canonicalPath(CLONE)) return;
    problem = `It is a folder inside another Git repository, ${top}.`;
  } catch (error) {
    if (error.interrupted) throw error;
    problem = `Git cannot use it as a repository:\n  ${error.detail}`;
  }
  throw new StepError(
    "find clone",
    `${CLONE} is not a T3 Code clone. ${problem}\nComb builds from that folder. If it holds anything you need, move it aside first. Then create the clone with:\n  ${create}`,
  );
}

/** Runs git against the clone's origin. A failure keeps its own details and also says what Comb expected there. */
export function askOrigin(wanted, reasons, run) {
  try {
    return run();
  } catch (error) {
    const likely = [...reasons, "the network is offline or GitHub cannot be reached."];
    error.message += `
Comb wanted ${wanted} from the origin of ${CLONE}, which should be ${UPSTREAM}. Likely reasons:
  - ${likely.join("\n  - ")}`;
    throw error;
  }
}

function fetchTag(tag) {
  if (probe("git", ["-C", CLONE, "rev-parse", "-q", "--verify", `refs/tags/${tag}^{commit}`])) return;
  const reasons = [
    `origin is a fork without the Nightly tags. Get this one with:\n      git -C "${CLONE}" fetch ${UPSTREAM} tag ${tag} --no-tags`,
    "the tag is not published yet. Try again later.",
  ];
  askOrigin(`the tag ${tag}`, reasons, () =>
    step("fetch", "git", ["-C", CLONE, "fetch", "origin", "tag", tag, "--no-tags"], { remote: true }),
  );
}

/** Moves and never deletes, because the folder can hold somebody's work. */
const manualRecovery = () =>
  `Move it aside and run this again, and Comb makes a new one:
  git -C "${CLONE}" worktree move "${BUILD_TREE}" "${BUILD_TREE}-old"
If git says it is not a working tree, rename the folder instead. Delete it only after you checked that it holds nothing you need.`;

/** The marker lives in the worktree's git dir, so git status and git clean never see it. */
function resetTree(tag) {
  const markerPath = () => {
    const top = probe("git", ["-C", BUILD_TREE, "rev-parse", "--show-toplevel"])?.trim();
    // Git answers with the real path, which differs when a folder above is a link.
    if (!top || canonicalPath(top) !== canonicalPath(BUILD_TREE)) return null;
    const gitDir = capture("worktree", "git", git("rev-parse", "--absolute-git-dir")).trim();
    return join(gitDir, "t3-comb-managed");
  };
  if (!existsSync(BUILD_TREE)) {
    // --force reuses the registration when only the folder was deleted.
    step("worktree", "git", [
      ...["-c", "core.hooksPath=/dev/null", "-C", CLONE],
      ...["worktree", "add", "--force", "--detach", "--no-checkout", BUILD_TREE, tag],
    ]);
    try {
      const created = markerPath();
      if (!created) throw new Error("Git does not list the new worktree at that path.");
      writeFileSync(created, "Created and reset by t3-comb. Do not edit files in this worktree.\n");
    } catch (error) {
      // Without its marker every later run would refuse it. It is empty and this run made it.
      const removed = probe("git", ["-C", CLONE, "worktree", "remove", "--force", BUILD_TREE]) !== null;
      throw new StepError(
        "worktree",
        `The new worktree could not be marked. ${error.message}\n${removed ? "It was removed again." : manualRecovery()}`,
      );
    }
  }
  const marker = markerPath();
  if (!marker || !existsSync(marker)) {
    throw new StepError("worktree", `${BUILD_TREE} was not made by this tool, so it will not be reset.\n${manualRecovery()}`);
  }
  // Left by a run that was killed during a checkout. The run lock means no other git is at work here.
  rmSync(join(resolve(marker, ".."), "index.lock"), { force: true });
  step("reset", "git", git("checkout", "--force", "--detach", tag));
  step("clean", "git", git("clean", "-fdq"));
}

/** Makes both sidebar edits and says how. Throws without them, because nobody could open that Comb. */
function applySeams(tag, patch) {
  // The bytes that were hashed, whatever happens to the repo during the build.
  const patchFile = join(DATA, "seams.patch");
  writeFile(patchFile, patch);
  try {
    step("patch", "git", git("apply", "--3way", patchFile));
    const [sidebar, location] = SEAM_FILES.map((path) => readFileSync(join(BUILD_TREE, path), "utf8"));
    if (sidebar.includes("<CombSidebarEntry") && /\bcomb\b/.test(location)) return "patch";
    note("  The sidebar patch does not make both edits. Trying the fallback edits.");
  } catch (error) {
    if (error.interrupted) throw error;
    note(`  The sidebar patch does not apply to ${tag}. Trying the fallback edits.`);
  }
  step("revert patch", "git", git("reset", "--hard", "-q", tag));
  const missing = SEAM_FILES.filter((path) => {
    const file = join(BUILD_TREE, path);
    const edited = existsSync(file) ? FALLBACKS[path](readFileSync(file, "utf8")) : null;
    if (edited !== null) writeFile(file, edited);
    return edited === null;
  });
  if (!missing.length) return "fallback";
  throw new StepError(
    "seams",
    `T3 Code ${tag} changed ${missing.join(" and ")}, so Comb cannot add its sidebar entry and you could not open it.
${OTHER_VERSION}`,
  );
}

function stage(dist, id, info) {
  inProcess("stage", () => {
    mkdirSync(BUILDS, { recursive: true });
    const pending = join(BUILDS, `.${id}`);
    rmSync(pending, { recursive: true, force: true });
    for (const path of listFiles(dist)) {
      if (!path.endsWith(".map")) copyFile(join(dist, path), join(pending, path));
    }
    writeJson(join(pending, "comb-build.json"), info);
    rmSync(join(BUILDS, id), { recursive: true, force: true });
    renameSync(pending, join(BUILDS, id));
  });
}
