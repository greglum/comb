import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { BUILDS, BUILD_TREE, CLONE, DATA, RELEASE_BROWSER_TESTS, REPO, SEAM_FILES, SOURCE } from "./config.mjs";
import { canonicalPath, copyFile, listFiles, writeFile, writeJson } from "./files.mjs";
import { RUN_PATH, StepError, capture, inProcess, note, probe, requireTool, step } from "./run.mjs";
import { FALLBACKS, hasCombLocation, hasSidebarCombEntry } from "./seams.mjs";
import { verifyBuild } from "./verify.mjs";

const NODE = process.execPath;
const UPSTREAM = "https://github.com/pingdotgg/t3code.git";
const WEB = join(BUILD_TREE, "apps/web");
// The user's checkout hooks are for worktrees people edit.
const git = (...args) => ["-c", "core.hooksPath=/dev/null", "-C", BUILD_TREE, ...args];

/**
 * Builds the overlay on top of one upstream version and stages the result. Publishes nothing.
 * `browserTests` is for a release: it needs every sidebar edit and runs the browser tests, and nothing is staged
 * when one fails. Those tests do not open the sidebar itself.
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
  let seams = applySeams(tag, overlay.patch);
  if (browserTests) {
    // Before the install, because no later step can repair either of these.
    requireSeams(seams, tag);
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
  const check = () =>
    step("check", "effect-tsgo", ["vp", "check", "--no-fmt", ...targets], {
      cwd: BUILD_TREE,
      env,
      heavy: true,
    });
  try {
    check();
  } catch (error) {
    if (seams.how !== "fallback" || error.interrupted) throw error;
    note("  The fallback sidebar edits do not check. Trying without them.");
    revertSeams(tag);
    seams = { how: "none", missing: SEAM_FILES };
    check();
  }
  step("test", "vp", ["test", "run", "--project", "unit", "src/comb"], {
    cwd: WEB,
    env,
    heavy: true,
  });
  if (browserTests) {
    // Again, because a fallback that does not check was taken out above.
    requireSeams(seams, tag);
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
  stage(dist, id, { id, version, hash: overlay.hash, seams, browserTests, at: new Date().toISOString() });
  return seams;
}

export function requireClone() {
  requireTool("git");
  // Without Apple's command line tools /usr/bin/git exists and only prints how to install them.
  capture("run git", "git", ["--version"]);
  const create = `git clone ${UPSTREAM} "${CLONE}"`;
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

/** Only the seam files: by the second attempt the generated route tree must stay. */
function revertSeams(tag) {
  const present = SEAM_FILES.filter((path) => probe("git", git("cat-file", "-e", `${tag}:${path}`)) !== null);
  if (present.length) step("revert seams", "git", git("checkout", "--force", tag, "--", ...present));
}

const SEAM_VERIFIERS = {
  [SEAM_FILES[0]]: hasSidebarCombEntry,
  [SEAM_FILES[1]]: hasCombLocation,
};

function applySeams(tag, patch) {
  // The bytes that were hashed, whatever happens to the repo during the build.
  const patchFile = join(DATA, "seams.patch");
  writeFile(patchFile, patch);
  const hasSeam = (path) => {
    const file = join(BUILD_TREE, path);
    return existsSync(file) && SEAM_VERIFIERS[path](readFileSync(file, "utf8"));
  };
  try {
    step("patch", "git", git("apply", "--3way", patchFile));
    const unverified = SEAM_FILES.filter((path) => !hasSeam(path));
    if (unverified.length === 0) return { how: "patch", missing: [] };
    note(`  The seams patch did not verify ${unverified.join(" and ")} in ${tag}. Trying fallback edits.`);
  } catch (error) {
    if (error.interrupted) throw error;
    note(`  The sidebar patch does not apply to ${tag}. Trying the fallback edits.`);
  }
  revertSeams(tag);
  const missing = SEAM_FILES.filter((path) => {
    const file = join(BUILD_TREE, path);
    const edited = existsSync(file) ? FALLBACKS[path](readFileSync(file, "utf8")) : null;
    if (edited === null) return true;
    writeFile(file, edited);
    return !hasSeam(path);
  });
  return { how: missing.length === SEAM_FILES.length ? "none" : "fallback", missing };
}

function requireSeams({ missing }, tag) {
  if (!missing.length) return;
  throw new StepError(
    "seams",
    `A release needs the edits to ${missing.join(" and ")}, and neither the patch nor the fallback fits ${tag}. Rebase the Comb branch, then run \`bin/comb save\`.`,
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
