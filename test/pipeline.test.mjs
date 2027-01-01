import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { LOCATION_FILE, RELEASE_BROWSER_TESTS, ROUTE_FILE, SIDEBAR_FILE } from "../lib/config.mjs";
import { listFiles, writeFile } from "../lib/files.mjs";
import { publish } from "../lib/publish.mjs";
import {
  assertFails,
  editOverlay,
  git,
  installApp,
  lib,
  MAC_ONLY,
  makeOverlay,
  makeRepo,
  V1,
  V2,
  V3,
  withRoot,
} from "./sandbox.mjs";

/** Builds until just after the reset, where this overlay file that upstream also has stops the build. */
const buildUntilReset = (box) => buildCombFor(box, V1);
function buildCombFor(box, version) {
  return box.script(`const { buildComb } = await import(${lib("build")});
    const files = [{ path: "upstream.ts", content: "" }];
    buildComb({ version: ${JSON.stringify(version)}, id: "x", overlay: { files, patch: "", hash: "x" } });`);
}
const RESET_DONE = "Upstream now has its own upstream.ts";

test("the build worktree is recognized when the home folder is a link", () =>
  withRoot((box) => {
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    mkdirSync(dirname(box.buildTree), { recursive: true });
    box.home = join(box.root, "linked-home");
    symlinkSync(box.root, box.home);
    assertFails(buildUntilReset(box), RESET_DONE);
    writeFileSync(join(box.buildTree, "left-over.ts"), "x");
    assertFails(buildUntilReset(box), RESET_DONE);
    assert.ok(!existsSync(join(box.buildTree, "left-over.ts")), "the second run resets the same worktree");
  }));

test("a worktree Comb did not make is refused, kept and explained", () =>
  withRoot((box) => {
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    git(box.clone, "worktree", "add", "-q", "--detach", box.buildTree);
    writeFileSync(join(box.buildTree, "work.ts"), "mine");
    assertFails(buildUntilReset(box), "was not made by this tool", `worktree move "${box.buildTree}" "${box.buildTree}-old"`);
    assert.equal(readFileSync(join(box.buildTree, "work.ts"), "utf8"), "mine");
    // The advice works as written.
    git(box.clone, "worktree", "move", box.buildTree, `${box.buildTree}-old`);
    assertFails(buildUntilReset(box), RESET_DONE);
    assert.equal(readFileSync(join(`${box.buildTree}-old`, "work.ts"), "utf8"), "mine");
  }));

test("a new worktree that cannot be marked is removed, and only that one", () =>
  withRoot((box) => {
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    const other = join(box.root, "other");
    git(box.clone, "worktree", "add", "-q", "--detach", other);
    // Stands in for git and puts a folder where the marker goes.
    const fake = join(box.root, ".local/bin/git");
    const real = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFile(
      fake,
      `#!/bin/sh\n"${real}" "$@" || exit $?\ncase "$*" in *"worktree add"*) mkdir "${box.clone}/.git/worktrees/comb-build/t3-comb-managed";; esac\n`,
    );
    chmodSync(fake, 0o755);
    assertFails(buildUntilReset(box), "could not be marked", "EISDIR", "It was removed again.");
    assert.ok(!existsSync(box.buildTree));
    const listed = git(box.clone, "worktree", "list", "--porcelain");
    assert.ok(listed.includes(other) && !listed.includes(box.buildTree));
    rmSync(fake);
    assertFails(buildUntilReset(box), RESET_DONE);
  }));

test("a manual sync without a Nightly app says what to do, and the background run exits without failing", () =>
  withRoot((box) => {
    makeOverlay(box);
    assertFails(box.comb("sync"), `There is no app at ${box.app}`, "T3_COMB_APP", "needs T3 Code Nightly");
    const auto = () =>
      box.script(`const { sync } = await import(${lib("sync")}); sync({ auto: true });`);
    const autoMissing = auto();
    assert.equal(autoMissing.status, 0);
    assert.equal(autoMissing.stderr, "");
    assert.match(autoMissing.stdout, /updating now/);
    installApp(box, "0.1.19");
    assertFails(box.comb("sync"), `${box.app} is not a T3 Code Nightly app`, "T3_COMB_APP");
    const autoStable = auto();
    assert.equal(autoStable.status, 0);
    assert.equal(autoStable.stderr, "");
    assert.match(autoStable.stdout, /updating now/);
  }));

test("a missing T3 Code clone is named before git is asked to fetch", () =>
  withRoot((box) => {
    makeOverlay(box);
    for (const args of [["sync", "--version", V1], ["prebuild"]]) {
      const run = box.comb(...args);
      assertFails(run, `There is no T3 Code clone at ${box.clone}`, "git clone https://github.com/pingdotgg/t3code.git");
      assert.doesNotMatch(run.stderr, /fatal:/);
    }
  }));

test("a clone folder that is not the top of a Git repository is refused with its reason", () =>
  withRoot((box) => {
    const create = `git clone https://github.com/pingdotgg/t3code.git "${box.clone}"`;
    mkdirSync(box.clone, { recursive: true });
    assertFails(buildUntilReset(box), `${box.clone} is not a T3 Code clone`, "not a git repository", create);
    // The same folder inside a repository, such as a home folder kept in Git.
    makeRepo(box.root, { "home.txt": "x" });
    assertFails(buildUntilReset(box), `inside another Git repository, ${box.root}.`, create);
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    assertFails(buildUntilReset(box), RESET_DONE);
  }));

test("a failed tag fetch keeps git's reason, says what was expected, and shows no credentials", () =>
  withRoot((box) => {
    makeOverlay(box);
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    git(box.clone, "remote", "add", "origin", box.clone);
    const upstream = "https://github.com/pingdotgg/t3code.git";
    const missing = buildCombFor(box, V2);
    assertFails(missing, "fetch failed (log: ", "exit 128", "couldn't find remote ref", `the tag v${V2}`, upstream);
    assertFails(missing, "fork without the Nightly tags", "not published yet", "offline");

    // Port 9 on this machine: refused at once, without a network.
    const secret = ["not", "a", "secret"].join("-");
    git(box.clone, "remote", "set-url", "origin", `http://user:${secret}@127.0.0.1:9/x.git?key=${secret}`);
    const prebuild = box.comb("prebuild");
    assertFails(prebuild, "list tags failed", "Comb wanted the Nightly tags", "has no origin", upstream);
    const fetch = buildCombFor(box, V2);
    assertFails(fetch, "fetch failed");
    const logs = listFiles(join(box.data, "logs")).map((name) => readFileSync(join(box.data, "logs", name), "utf8"));
    assert.ok(logs.some((log) => log.includes("== fetch: git")));
    for (const text of [prebuild.stderr, fetch.stderr, ...logs]) assert.ok(!text.includes(secret), text);
  }));

/** Stands in for one part of Node before Comb loads, for what a test machine cannot be made to lack. */
const withPatched = (module, name, body) => `
  import patched from "node:${module}";
  import { syncBuiltinESMExports } from "node:module";
  const real = patched.${name};
  patched.${name} = ${body};
  syncBuiltinESMExports();`;

test("sync names a missing git before the clone, and a missing pnpm before it builds", () =>
  withRoot((box) => {
    makeOverlay(box);
    const syncWithout = (tool) =>
      box.script(`${withPatched("fs", "accessSync", `(path, ...rest) => {
          if (path.endsWith("/${tool}")) throw new Error("ENOENT");
          return real(path, ...rest);
        }`)}
        const { sync } = await import(${lib("sync")});
        sync({ version: ${JSON.stringify(V1)} });`);
    assertFails(syncWithout("git"), "find git failed", "xcode-select --install", join(box.root, ".local/bin"));
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    assertFails(syncWithout("pnpm"), "find pnpm failed", "brew install pnpm", dirname(process.execPath));
    assert.ok(!existsSync(box.buildTree));
  }));

test("a lock tool that does not start says why", () =>
  withRoot((box) => {
    const missing = join(box.root, "no-lockf");
    const run = box.script(`${withPatched("child_process", "spawnSync", `(file, ...rest) =>
        real(file === "/usr/bin/lockf" ? ${JSON.stringify(missing)} : file, ...rest)`)}
      delete process.env.T3_COMB_LOCKED;
      const { holdLock } = await import(${lib("run")});
      holdLock();`);
    assertFails(run, "could not start lockf", "ENOENT");
    assert.ok(!run.stderr.includes("Another Comb run is busy"));
  }));

/** Tools that act like a build in no time. `vp build` also runs `during`. */
function installFakeTools(box, during = "") {
  const bin = join(box.root, "node-bin");
  const script = (path, body) => {
    writeFile(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
  };
  // Beside the running Node, so it wins over a real pnpm.
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  script(join(bin, "pnpm"), `printf '%s' "$PATH" > "${box.root}/install-path"
mkdir -p node_modules/.bin && cp "${box.root}/effect-tsgo" "${box.root}/vp" node_modules/.bin/`);
  script(join(box.root, "effect-tsgo"), "exit 0");
  script(join(box.root, "vp"), `case "$*" in *"--project browser"*) echo "$*" >> "${box.root}/browser-runs"; [ ! -e "${box.root}/browser-fails" ] || { how="$(cat "${box.root}/browser-fails")"; case "$how" in SIG*) kill -"\${how#SIG}" $$; esac; exit "$how"; }; exit 0;; esac
[ "$1" = build ] || exit 0
printf '%s' "$PATH" > "${box.root}/build-path"
mkdir -p dist/assets
echo '<html></html>' > dist/index.html
echo "export const r = { path:\\"/comb\\", v: { APP_VERSION:\\"$APP_VERSION\\" } };" > dist/assets/_chat.comb-x.js
${during}`);
  return (options) =>
    box.script(`process.execPath = ${JSON.stringify(join(bin, "node"))};
      const { sync } = await import(${lib("sync")});
      sync(${JSON.stringify(options)});`);
}

/** Enough of upstream to build. Without the two seam files both sidebar edits are missing. */
function makeBuildableClone(box) {
  const module = (name, main) => ({
    [`apps/web/node_modules/${name}/package.json`]: JSON.stringify({ name, exports: main }),
  });
  makeRepo(box.clone, {
    "apps/web/package.json": "{}",
    ...module("@tanstack/router-plugin", { "./vite": "./vite.js" }),
    "apps/web/node_modules/@tanstack/router-plugin/vite.js": "",
    ...module("@tanstack/router-generator", "./index.mjs"),
    "apps/web/node_modules/@tanstack/router-generator/index.mjs":
      "export const getConfig = () => ({});\nexport class Generator { async run() {} }\n",
  });
}

/** The two seam files, in a shape that the patch does not fit and the fallback does. */
function addSidebar(box) {
  writeFile(join(box.clone, SIDEBAR_FILE), 'import { one } from "./one";\nexport const Footer = () => (\n  <>\n    <SidebarUtilityMenu />\n  </>\n);\n');
  writeFile(
    join(box.clone, LOCATION_FILE),
    "export function isSidebarUtilityPage(pathname) {\n  return /^\\/(?:one|two)\\/?$/.test(pathname);\n}\n",
  );
  git(box.clone, "add", "-f", ".");
  git(box.clone, "commit", "-q", "--no-gpg-sign", "-m", "sidebar");
  git(box.clone, "tag", "--no-sign", "-f", `v${V1}`);
}

test("a release that cannot pass stops before the install, and one that loses its fallback edits stops before the browser tests", () =>
  withRoot((box) => {
    makeOverlay(box);
    makeBuildableClone(box);
    const sync = installFakeTools(box);
    const release = () => sync({ version: V1, stageOnly: true, browserTests: true });
    const ran = (name) => existsSync(join(box.root, name));
    const state = () => JSON.parse(readFileSync(join(box.data, "state.json"), "utf8"));

    assertFails(release(), "A release needs the edits to");
    assert.equal(state().lastFailure.step, "seams");
    assert.ok(!ran("install-path"), "pnpm must not run without the sidebar edits");

    addSidebar(box);
    assertFails(release(), "The overlay has no", RELEASE_BROWSER_TESTS[0]);
    const { failures, lastFailure, refused } = state();
    assert.equal(lastFailure.step, "browser-test");
    assert.equal(refused.length, 1);
    assert.equal(failures[refused[0]].step, "browser-test");
    assert.ok(!ran("install-path"), "pnpm must not run without the browser test files");

    editOverlay(box, Object.fromEntries(RELEASE_BROWSER_TESTS.map((path) => [path, "test\n"])));
    writeFileSync(join(box.root, "effect-tsgo"), `#!/bin/sh\n! grep -q comb "${LOCATION_FILE}"\n`);
    const reverted = release();
    assertFails(reverted, "A release needs the edits to");
    assert.ok(reverted.stdout.includes("The fallback sidebar edits do not check"), reverted.stdout);
    assert.equal(state().lastFailure.step, "seams");
    assert.ok(ran("install-path"));
    assert.ok(!ran("browser-runs") && !ran("build-path"), "neither the browser tests nor the build may run");
  }));

test("a build uses the running Node's tools, and missing sidebar edits are reported once per publish", () =>
  withRoot((box) => {
    makeOverlay(box);
    makeBuildableClone(box);
    const sync = installFakeTools(box);
    const warnings = (run) => {
      assert.equal(run.status, 0, run.stderr + run.stdout);
      return run.stdout.match(/built without the edits to SidebarChrome\.tsx and mainAppLocation\.ts/g)?.length ?? 0;
    };
    const built = sync({ version: V1 });
    assert.equal(warnings(built), 1);
    assert.ok(built.stdout.includes("Published"));
    const path = (name) => readFileSync(join(box.root, name), "utf8").split(":");
    assert.equal(path("install-path")[0], join(box.root, "node-bin"));
    assert.deepEqual(path("build-path").slice(0, 2), [join(box.buildTree, "node_modules/.bin"), join(box.root, "node-bin")]);

    rmSync(join(box.data, "current"), { recursive: true });
    assert.equal(warnings(sync({ version: V1, stageOnly: true })), 0, "nothing is published");
    const published = sync({ version: V1 });
    assert.ok(!published.stdout.includes("Building"));
    assert.equal(warnings(published), 1);
    assert.match(published.stdout, /^Warning: /m);
  }));

test("a release publishes only what passed the browser tests, and background runs neither run nor bypass them", MAC_ONLY, () =>
  withRoot((box) => {
    makeOverlay(box);
    makeBuildableClone(box);
    installApp(box, V1);
    const sync = installFakeTools(box);
    const runs = () => {
      const file = join(box.root, "browser-runs");
      return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    };
    const live = () => existsSync(join(box.data, "current/index.html"));
    const passes = (options) => {
      const run = sync(options);
      assert.equal(run.status, 0, run.stderr + run.stdout);
    };

    // This upstream has no sidebar yet, so there would be no way into Comb.
    assertFails(sync({ stageOnly: true, browserTests: true }), "A release needs the edits to");
    assertFails(sync({ auto: true, force: true }), "incomplete seams");
    addSidebar(box);
    assertFails(sync({ browserTests: true }), "CombSidebar.browser.test.tsx");
    editOverlay(box, Object.fromEntries(RELEASE_BROWSER_TESTS.map((path) => [path, "test\n"])));
    // Staged by the background job, so without the tests. A release must not take it as it is.
    passes({ stageOnly: true, auto: true });
    assert.deepEqual(runs(), []);
    const staysBack = (why) => {
      passes({ auto: true });
      assert.ok(!live(), `the background run must not publish what a release refused, also ${why}`);
    };
    const fails = join(box.root, "browser-fails");
    // A runner that crashes has not passed either. Somebody who stops it has decided nothing.
    const refusals = () => JSON.parse(readFileSync(join(box.data, "state.json"), "utf8")).refused.length;
    const earlier = refusals();
    writeFile(fails, "SIGTERM");
    assertFails(sync({ stageOnly: true, browserTests: true }), "browser-test");
    assert.equal(refusals(), earlier);
    writeFile(fails, "SIGXCPU");
    assertFails(sync({ stageOnly: true, browserTests: true }), "browser-test");
    assert.equal(refusals(), earlier + 1);
    staysBack("after the runner crashed");
    writeFile(fails, "1");
    assertFails(sync({ stageOnly: true, browserTests: true }), "browser-test");
    staysBack("right away");
    // Once the wait after a failure is over.
    const waited = readFileSync(join(box.data, "state.json"), "utf8").replace(/"at": "20\d\d/g, '"at": "2000');
    writeFile(join(box.data, "state.json"), waited);
    rmSync(join(box.data, "builds"), { recursive: true });
    assert.ok(!sync({ stageOnly: true, auto: true }).stdout.includes("Building"), "nor build it ahead");
    passes({ stageOnly: true, force: true });
    staysBack("after another build of it worked");
    // No row may send anyone to a plain sync without saying that it publishes the refused build.
    const says = (match, source) => {
      const shown = box.comb("status").stdout;
      assert.match(shown, match);
      assert.match(shown, source);
      assert.match(shown, /Run bin\/comb sync --browser-tests to test it again\.\n +Without --browser-tests, sync /);
      assert.ok(!/bin\/comb sync(?! --browser-tests)/.test(shown), shown);
    };
    const held = /^Comb source +HELD, \S+ failed the browser tests of a release\.$/m;
    says(/^Match +nothing is published yet\. Run bin\/comb sync --browser-tests$/m, held);
    const checker = join(box.root, "effect-tsgo");
    writeFileSync(checker, "#!/bin/sh\nexit 1\n");
    assertFails(sync({ browserTests: true }), "check");
    writeFileSync(checker, "#!/bin/sh\nexit 0\n");
    staysBack("after a retry that failed earlier");

    // By hand it is allowed, and the next release still wants the tests.
    // An old file that cannot be removed fails nothing, because the new build is live by then.
    const old = ["a", "b", "stuck"].map((name) => ({ id: name, files: [`assets/${name}.js`] }));
    writeFile(join(box.data, "current.generations.json"), JSON.stringify(old));
    writeFile(join(box.data, "current/assets/stuck.js/file"), "x");
    const byHand = sync({});
    assert.equal(byHand.status, 0, byHand.stderr);
    assert.match(byHand.stdout, /^Warning: \S+ failed the browser tests of a release\.[^]*^Warning: old files [^]*^Published /m);
    assert.ok(live());
    rmSync(fails);
    passes({ stageOnly: true, browserTests: true });
    const isTested = () => JSON.parse(readFileSync(join(box.data, "current/comb-build.json"), "utf8")).browserTests;
    assert.equal(isTested(), false);
    const before = runs().length;
    passes({ browserTests: true });
    assert.equal(isTested(), true, "the tested copy replaces the live one that was not");
    passes({ browserTests: true });
    assert.equal(runs().length, before, "a build that passed is not tested again");
    for (const path of RELEASE_BROWSER_TESTS) assert.ok(runs().at(-1).includes(path.replace("apps/web/", "")));

    // heavy-job reports a stopped run like this. It says nothing about the build, so the pass stays.
    writeFile(fails, "143");
    assertFails(sync({ force: true, stageOnly: true, browserTests: true }), "browser-test");
    const count = runs().length;
    passes({ stageOnly: true, browserTests: true });
    assert.equal(runs().length, count);

    // A newer failure takes back the pass, and a newer pass clears it.
    writeFile(fails, "1");
    assertFails(sync({ force: true, stageOnly: true, browserTests: true }), "browser-test");
    assertFails(sync({ stageOnly: true, browserTests: true }), "browser-test");
    assertFails(sync({ browserTests: true }), "browser-test");
    says(/^Match +yes$/m, /^Comb source +current, but it failed the browser tests of a release\./m);
    const damaged = /^Match +NO, published files are missing or damaged\. Run bin\/comb sync --browser-tests$/m;
    writeFileSync(join(box.data, "current/index.html"), "");
    says(damaged, held);
    // Rolled back from as well: that row's advice must not come back.
    const stateFile = join(box.data, "state.json");
    const state = JSON.parse(readFileSync(stateFile, "utf8"));
    writeFileSync(stateFile, JSON.stringify({ ...state, held: state.refused }));
    rmSync(join(box.data, "current"), { recursive: true });
    says(damaged, held);
    rmSync(fails);
    passes({ browserTests: true });
    rmSync(join(box.data, "current"), { recursive: true });
    assert.match(box.comb("status").stdout, /^Match +NO, .* damaged\. Run bin\/comb sync$/m);
    passes({ auto: true });
    assert.ok(live(), "no longer held back");
  }));

test("a step that runs out of time was not cancelled, and one that somebody stops was", () =>
  withRoot((box) => {
    const run = box.script(`const { step } = await import(${lib("run")});
      for (const [line, timeout] of [["exec sleep 20", 200], ["trap 'exit 0' TERM; sleep 2 & wait", 200], ["kill -TERM $$"], ["exit 143"], ["kill -KILL $$"], ["exit 1"]]) {
        try { step("x", "/bin/sh", ["-c", line], { timeout }); } catch (error) { console.log(error.cancelled); }
      }`);
    assert.equal(run.stdout, "false\nfalse\ntrue\ntrue\nfalse\nfalse\n", run.stderr);
  }));

test("a heavy step joins the queue once, also when the whole run is already inside a heavy job", () =>
  withRoot((box) => {
    const [queue, seen] = [join(box.root, "queue.txt"), join(box.root, "seen.txt")];
    const tool = join(box.home, ".local/bin/heavy-job");
    writeFile(tool, `#!/bin/sh\necho queued >> "${queue}"\nshift\nexec "$@"\n`);
    chmodSync(tool, 0o755);
    // Set or removed here, because this suite can itself run inside a heavy job.
    const runStep = (marker) =>
      box.script(`
        ${marker ? 'process.env.GREG_HEAVY_JOB_ACTIVE = "1"' : "delete process.env.GREG_HEAVY_JOB_ACTIVE"};
        const { step } = await import(${lib("run")});
        step("build", "/bin/sh", ["-c", 'echo "marker=$GREG_HEAVY_JOB_ACTIVE" > "${seen}"'], { heavy: true });
      `);
    const inside = runStep(true);
    assert.equal(inside.status, 0, inside.stderr);
    assert.ok(!existsSync(queue), "a second place in the queue can wait for the first one forever");
    assert.equal(readFileSync(seen, "utf8"), "marker=1\n", "tools below the step must know it too");
    const outside = runStep(false);
    assert.equal(outside.status, 0, outside.stderr);
    assert.equal(readFileSync(queue, "utf8"), "queued\n");
  }));

test("an app update during a build is explained, and --stage-only stays quiet", MAC_ONLY, () =>
  withRoot((box) => {
    makeOverlay(box);
    makeBuildableClone(box);
    installApp(box, V1);
    const plist = join(box.app, "Contents/Info.plist");
    const sync = installFakeTools(box, `sed -i '' 's/${V1}/${V2}/' "${plist}"`);
    const run = sync({});
    assert.equal(run.status, 0, run.stderr);
    assert.ok(run.stdout.includes(`It was ${V1} and is now ${V2}. Run \`bin/comb status\` to see`), run.stdout);
    assert.ok(!existsSync(join(box.data, "current")));
    // A release may have refused the build for the version the app moved to.
    const stateFile = join(box.data, "state.json");
    const refused = basename(stageBuild(box, V2));
    const published = { id: `${V1}-0123456789`, version: V1, seams: "patch" };
    const match = (state) => {
      writeFile(stateFile, JSON.stringify(state));
      return row(box.comb("status"), "Match");
    };
    const other = "NO, Comb is on another version than the app";
    assert.equal(match({ refused: [refused] }), "nothing is published yet. Run bin/comb sync --browser-tests");
    assert.equal(match({ published, refused: [refused] }), `${other}. Run bin/comb sync --browser-tests`);
    assert.equal(match({ published }), `${other}. Run bin/comb sync`);
    assert.equal(match({ published, held: [refused] }), other, "a sync would undo the rollback");
    installApp(box, V1);
    const staged = sync({ stageOnly: true, force: true });
    assert.equal(staged.status, 0, staged.stderr);
    assert.ok(staged.stdout.includes("Staged") && !staged.stdout.includes("Not published"), staged.stdout);
  }));

test("status on a first run says how to publish", () =>
  withRoot((box) => {
    makeOverlay(box);
    const match = () => row(box.comb("status"), "Match");
    assert.equal(match(), "nothing is published yet. Run bin/comb sync");
    // A sync would refuse a half-written source.
    writeFile(join(box.source, "overlay", ROUTE_FILE), "next route\n");
    assert.equal(match(), "nothing is published yet. Run bin/comb status again once the Comb source is readable");
    assert.match(row(box.comb("status"), "Comb source"), /^unknown .* do not fit patches\/overlay\.sha256/);
  }));

test("status says Match yes only for a readable app and a whole published build", () =>
  withRoot((box) => {
    const id = `${V1}-0123456789`;
    const current = join(box.data, "current");
    const build = join(box.data, "builds", id);
    writeFile(join(build, "index.html"), "<html></html>");
    writeFile(
      join(build, "comb-build.json"),
      JSON.stringify({ id, version: V1, hash: "0123456789", seams: { how: "patch", missing: [] }, at: "2026-12-30T00:00:00.000Z" }),
    );
    publish(build, current, id);
    writeFile(join(box.data, "state.json"), JSON.stringify({ published: { id, version: V1, seams: "patch" } }));
    const match = () => {
      const run = box.comb("status");
      assert.equal(run.status, 0, run.stderr);
      return /^Match +(.*)$/m.exec(run.stdout)[1];
    };
    assert.equal(match(), "unknown (app version is unreadable)");
    if (process.platform !== "darwin") return;
    installApp(box, V1);
    assert.equal(match(), "yes");
    writeFile(join(current, "comb-build.json"), "{ invalid");
    assert.match(match(), /^NO, published files are missing or damaged/);
    writeFile(join(current, "comb-build.json"), JSON.stringify({ id: `${V1}-9999999999`, version: V1 }));
    assert.match(match(), /^NO, published files are missing or damaged/);
    rmSync(current, { recursive: true });
    assert.match(match(), /^NO, published files are missing or damaged/);
    installApp(box, V2);
    assert.match(match(), /^NO, Comb is on another version/);
  }));

/** A whole build, staged under the current overlay so sync can publish it without building. */
function stageBuild(box, version) {
  const loaded = box.script(`const { loadOverlay } = await import(${lib("overlay")}); console.log(loadOverlay().hash);`);
  const hash = loaded.stdout.trim();
  const id = `${version}-${hash}`;
  const build = join(box.data, "builds", id);
  const info = { id, version, hash, seams: { how: "patch", missing: [] }, at: "2026-12-31T00:00:00.000Z" };
  writeFile(join(build, "index.html"), "<html></html>");
  writeFile(join(build, "assets/_chat.comb-x.js"), `export const r = { path:"/comb", v: { APP_VERSION:"${version}" } };`);
  writeFile(join(build, "assets/lazy.js"), "export {};");
  writeFile(join(build, "comb-build.json"), JSON.stringify(info));
  return build;
}

for (const path of ["index.html", "assets/lazy.js", "comb-build.json"]) {
  test(`an emptied ${path} is damage: Match is not yes, and sync repairs it`, () =>
    withRoot((box) => {
      makeOverlay(box);
      installApp(box, V1);
      const build = stageBuild(box, V1);
      const sync = () => {
        const run = box.comb("sync", "--version", V1);
        assert.equal(run.status, 0, run.stderr);
        return run.stdout;
      };
      const match = () => /^Match +(.*)$/m.exec(box.comb("status").stdout)[1];
      assert.match(sync(), /^Published /m);
      const live = join(box.data, "current", path);
      writeFile(live, "");
      if (process.platform === "darwin") assert.match(match(), /^NO, published files are missing or damaged/);
      assert.match(sync(), /^Published /m);
      assert.equal(readFileSync(live, "utf8"), readFileSync(join(build, path), "utf8"));
      assert.match(sync(), /is already published/);
      if (process.platform === "darwin") assert.equal(match(), "yes");
    }));
}

const row = (run, name) => {
  assert.equal(run.status, 0, run.stderr);
  return new RegExp(`^${name} +(.*)$`, "m").exec(run.stdout)?.[1];
};

test("status keeps the Match of version and files apart from the Comb source", MAC_ONLY, () =>
  withRoot((box) => {
    const source = () => row(box.comb("status"), "Comb source");
    makeOverlay(box);
    installApp(box, V1);
    assert.equal(source(), undefined, "nothing is published");
    stageBuild(box, V1);
    assert.equal(box.comb("sync").status, 0);
    assert.equal(source(), "current");

    editOverlay(box, { [ROUTE_FILE]: "changed route\n" });
    assert.match(source(), /^CHANGED.*Run bin\/comb sync$/);
    assert.equal(row(box.comb("status"), "Match"), "yes");
    stageBuild(box, V1);
    assert.equal(box.comb("sync").status, 0);
    assert.equal(source(), "current");

    // A newer app is a matter for Match. The source did not change.
    installApp(box, V2);
    assert.match(row(box.comb("status"), "Match"), /^NO, Comb is on another version/);
    assert.equal(source(), "current");

    const info = join(box.data, "current/comb-build.json");
    const { hash: _, ...withoutHash } = JSON.parse(readFileSync(info, "utf8"));
    writeFile(info, JSON.stringify(withoutHash));
    assert.match(source(), /^unknown \(the published build/);
    rmSync(join(box.source, "patches"), { recursive: true });
    assert.match(source(), /^unknown \(this checkout's source cannot be read/);
  }));

test("a rollback holds one exact build, and says so", MAC_ONLY, () =>
  withRoot((box) => {
    const auto = () => box.script(`const { sync } = await import(${lib("sync")}); sync({ auto: true });`);
    const liveVersion = () => JSON.parse(readFileSync(join(box.data, "current/comb-build.json"), "utf8")).version;
    makeOverlay(box);
    for (const version of [V1, V2]) {
      installApp(box, version);
      stageBuild(box, version);
      assert.equal(box.comb("sync").status, 0);
    }
    const back = box.comb("rollback");
    assert.equal(back.status, 0, back.stderr);
    assert.match(back.stdout, /Only that build is held\. A newer Nightly or changed Comb source/);
    const shown = box.comb("status");
    assert.match(row(shown, "Comb source"), new RegExp(`^HELD, you rolled back from ${V2}-`));
    assert.match(row(shown, "Rolled back"), /\(only these exact builds are held\)$/);
    assert.equal(auto().status, 0);
    assert.equal(liveVersion(), V1);

    installApp(box, V3);
    assert.equal(row(box.comb("status"), "Comb source"), "current", "the hold does not cover the next Nightly");
    stageBuild(box, V3);
    assert.equal(auto().status, 0);
    assert.equal(liveVersion(), V3);

    // The source moved on to a build that a release refused. A sync would publish that one.
    editOverlay(box, { [ROUTE_FILE]: "changed route\n" });
    const refused = basename(stageBuild(box, V3));
    const stateFile = join(box.data, "state.json");
    writeFile(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, "utf8")), refused: [refused] }));
    const again = box.comb("rollback");
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /Before you sync, run `bin\/comb status`/);
    assert.ok(!again.stdout.includes("bin/comb sync"), again.stdout);
    assert.match(row(box.comb("status"), "Comb source"), new RegExp(`^HELD, ${refused} failed the browser tests`));

    // Without the app version or the source, nobody can tell whether a sync would publish it.
    const unsure = (what) => {
      const shown = box.comb("status");
      assert.match(shown.stdout, new RegExp(`Run bin/comb status again once the ${what} is readable`));
      assert.ok(!shown.stdout.includes("bin/comb sync"), shown.stdout);
    };
    rmSync(box.app, { recursive: true });
    unsure("app version");
    installApp(box, V1);
    rmSync(join(box.data, "current"), { recursive: true });
    rmSync(join(box.source, "patches"), { recursive: true });
    unsure("Comb source");
  }));

test("a rollback that dies right after the switch is not undone by the background run", MAC_ONLY, () =>
  withRoot((box) => {
    makeOverlay(box);
    for (const version of [V1, V2]) {
      installApp(box, version);
      stageBuild(box, version);
      assert.equal(box.comb("sync").status, 0);
    }
    const died = box.script(`import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const { renameSync } = fs;
      fs.renameSync = (from, to) => {
        renameSync(from, to);
        if (to.endsWith("current/index.html")) process.kill(process.pid, "SIGKILL");
      };
      syncBuiltinESMExports();
      const { rollback } = await import(${lib("sync")});
      rollback();`);
    assert.equal(died.signal, "SIGKILL", died.stderr);
    const auto = box.script(`const { sync } = await import(${lib("sync")}); sync({ auto: true });`);
    assert.equal(auto.status, 0, auto.stderr);
    assert.equal(JSON.parse(readFileSync(join(box.data, "current/comb-build.json"), "utf8")).version, V1);

    // One that fails before the switch holds nothing new.
    const held = () => JSON.parse(readFileSync(join(box.data, "state.json"), "utf8")).held;
    const before = held();
    assert.equal(before.length, 1);
    mkdirSync(join(box.data, "current/.index.html.tmp"));
    assertFails(box.comb("rollback"), "EISDIR");
    assert.deepEqual(held(), before);
  }));

test("a background run follows an app that updates during a failed build or an early one", MAC_ONLY, () =>
  withRoot((box) => {
    makeOverlay(box);
    makeBuildableClone(box);
    git(box.clone, "remote", "add", "origin", box.clone);
    const updateApp = (version) => `sed -i '' 's/<string>.*<\\/string>/<string>${version}<\\/string>/' "${box.app}/Contents/Info.plist"`;
    const during = join(box.root, "during");
    installFakeTools(box, `. "${during}"`);
    const stateFile = join(box.data, "state.json");
    const watch = () => {
      const run = box.script(`process.execPath = ${JSON.stringify(join(box.root, "node-bin/node"))};
        const { watchRun } = await import(${lib("sync")});
        await watchRun();`);
      assert.equal(run.status, 0, run.stderr + run.stdout);
      return JSON.parse(readFileSync(stateFile, "utf8"));
    };
    installApp(box, V1);
    stageBuild(box, V2);
    writeFile(during, `${updateApp(V2)}\nexit 1`);
    const at = "2026-12-30T00:00:00.000Z";
    writeFile(stateFile, JSON.stringify({ problems: { update: { at, message: "There is no saved overlay yet" } } }));
    const first = watch();
    assert.equal(first.published.version, V2);
    assert.deepEqual([first.problems, first.failures], [{}, {}]);

    // Without power there is no early build.
    if (!spawnSync("/usr/bin/pmset", ["-g", "ps"], { encoding: "utf8" }).stdout.includes("AC Power")) return;
    const next = "0.1.20-nightly.20270101.1";
    git(box.clone, "tag", "--no-sign", `v${next}`);
    stageBuild(box, V3);
    writeFile(during, updateApp(V3));
    assert.equal(watch().published.version, V3);
    assert.ok(readdirSync(join(box.data, "builds")).some((id) => id.startsWith(next)), "the early build ran");

    // Both tasks read the source. What is wrong with it is said once.
    rmSync(join(box.source, "patches/overlay.sha256"));
    const both = box.script(`const { watchRun } = await import(${lib("sync")}); await watchRun();`);
    assert.equal(both.status, 1, both.stderr);
    assert.deepEqual(both.stdout.match(/^\[notify\].*$/gm), ["[notify] Comb's update did not work. Run bin/comb status."]);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(stateFile, "utf8")).problems), ["update", "early build"]);
  }));

test("a failure is announced once for each build and step", MAC_ONLY, () =>
  withRoot((box) => {
    makeOverlay(box);
    installApp(box, V1);
    const announced = () => {
      const run = box.comb("sync");
      assert.equal(run.status, 1, run.stdout);
      return /^\[notify\] .* failed at (.*)\. The last/m.exec(run.stdout)?.[1];
    };
    const changeSource = (text) => editOverlay(box, { [ROUTE_FILE]: text });
    assert.equal(announced(), "find clone");
    assert.equal(announced(), undefined);
    changeSource("changed route\n");
    assert.equal(announced(), "find clone", "changed source is a new build");

    makeRepo(box.clone, { "a.txt": "a\n" });
    git(box.clone, "tag", "-d", `v${V1}`);
    // Only has to be found. CI machines may not have pnpm.
    writeFile(join(box.root, ".local/bin/pnpm"), "#!/bin/sh\n");
    chmodSync(join(box.root, ".local/bin/pnpm"), 0o755);
    assert.equal(announced(), "fetch");
    rmSync(box.clone, { recursive: true });
    assert.equal(announced(), undefined, "a step that comes back stays quiet");

    // Records from before `notified` existed name only their last step.
    const file = join(box.data, "state.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    for (const failure of Object.values(state.failures)) Object.assign(failure, { step: "find clone", notified: undefined });
    writeFile(file, JSON.stringify(state));
    assert.equal(announced(), undefined);
  }));

test("sync builds again when the staged copy has an emptied file too", () =>
  withRoot((box) => {
    makeOverlay(box);
    makeBuildableClone(box);
    const sync = installFakeTools(box, "echo 'export {};' > dist/assets/lazy.js");
    const first = sync({ version: V1 });
    assert.equal(first.status, 0, first.stderr + first.stdout);
    const [id] = readdirSync(join(box.data, "builds"));
    for (const path of ["index.html", "assets/lazy.js"]) {
      for (const folder of [join(box.data, "builds", id), join(box.data, "current")]) writeFile(join(folder, path), "");
      const run = sync({ version: V1 });
      assert.equal(run.status, 0, run.stderr + run.stdout);
      assert.match(run.stdout, /^Building /m, path);
      assert.ok(readFileSync(join(box.data, "current", path), "utf8").length > 0, path);
    }
  }));

const AT = "2026-12-30T00:00:00.000Z";
const NOT_RECORDS = [null, "text", 7, [], {}];

test("status leaves out malformed problems and keeps the good one", () =>
  withRoot((box) => {
    for (const update of [...NOT_RECORDS, { at: AT }, { at: 1, message: "x" }]) {
      const problems = { update, "early build": { at: AT, message: "could not list tags" } };
      writeFile(join(box.data, "state.json"), JSON.stringify({ problems }));
      const run = box.comb("status");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /^Problems +early build since 2026/m);
      assert.ok(!run.stdout.includes("update since"), run.stdout);
    }
  }));

test("malformed failure records break neither status nor the end of a sync, and rollback pins stay", () =>
  withRoot((box) => {
    makeOverlay(box);
    stageBuild(box, V1);
    const stateFile = join(box.data, "state.json");
    const failure = { version: V2, step: "build", at: AT, log: null, repeatable: true };
    const held = [`${V2}-0123456789`];
    for (const broken of [...NOT_RECORDS, { ...failure, version: "garbage" }, { ...failure, step: undefined }]) {
      const failures = { broken, [held[0]]: failure };
      writeFile(stateFile, JSON.stringify({ held, failures, lastFailure: broken }));
      const shown = box.comb("status");
      assert.equal(shown.status, 0, shown.stderr);
      assert.match(shown.stdout, /^Last failure +none$/m);
      const run = box.comb("sync", "--version", V1);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /^Published /m);
      const saved = JSON.parse(readFileSync(stateFile, "utf8"));
      assert.deepEqual([saved.failures, saved.held], [{ [held[0]]: failure }, held]);
    }
  }));

test("status survives malformed published and live build records", () =>
  withRoot((box) => {
    const id = `${V1}-0123456789`;
    const published = { id, version: V1, seams: "patch" };
    const live = (missing) =>
      writeFile(
        join(box.data, "current/comb-build.json"),
        JSON.stringify({ id, version: V1, hash: "0123456789", seams: { how: "patch", missing }, at: AT }),
      );
    for (const [record, missing] of [[{ ...published, missingSeams: [1] }, "bad"], [published, [1]], [{}, [1]], [{ id: 1 }, []]]) {
      live(missing);
      writeFile(join(box.data, "state.json"), JSON.stringify({ published: record }));
      const run = box.comb("status");
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.includes(`${id}, published`), run.stdout);
    }
  }));

test("a manual prebuild says why there is nothing to build", () =>
  withRoot((box) => {
    makeRepo(box.clone, { "upstream.ts": "upstream\n" });
    git(box.clone, "remote", "add", "origin", box.clone);
    const quiet = () => {
      const run = box.script(`const { prebuild } = await import(${lib("sync")}); prebuild({ auto: true });`);
      assert.deepEqual([run.status, run.stdout], [0, ""], run.stderr);
    };
    const noApp = box.comb("prebuild");
    assert.equal(noApp.status, 0, noApp.stderr);
    assert.ok(noApp.stdout.includes(`Nothing to build. There is no app at ${box.app}`), noApp.stdout);
    quiet();
    if (process.platform !== "darwin") return;
    installApp(box, V1);
    git(box.clone, "tag", "-d", `v${V1}`);
    assert.match(box.comb("prebuild").stdout, /Nothing to build\. The origin of .* has no nightly tags/);
    quiet();
  }));

test("sync warns when it publishes a version the app does not have, and not when it only stages", MAC_ONLY, () =>
  withRoot((box) => {
    makeOverlay(box);
    installApp(box, V1);
    for (const version of [V1, V2]) stageBuild(box, version);
    const sync = (...args) => {
      const run = box.comb("sync", ...args);
      assert.equal(run.status, 0, run.stderr);
      return run.stdout;
    };
    const warning = `Note: this build is for ${V2} and the app is ${V1}.`;
    assert.ok(!sync("--version", V2, "--stage-only").includes("Note:"));
    const matching = sync("--version", V1);
    assert.ok(matching.includes("Published") && !matching.includes("Note:"));
    const mismatched = sync("--version", V2);
    const warningAt = mismatched.indexOf(warning);
    const publishedAt = mismatched.indexOf("Published");
    assert.ok(warningAt >= 0 && publishedAt > warningAt, mismatched);
  }));

test("status lists both optional collector jobs", () =>
  withRoot((box) => {
    const run = box.comb("status");
    assert.equal(run.status, 0, run.stderr);
    // launchctl answers for the real machine, so either state is right here.
    for (const [name, command] of [["GitHub inbox", "install-inbox-agent"], ["GitHub profile", "install-profile-agent"]]) {
      const row = new RegExp(`^${name} +(loaded|not loaded \\(optional, bin/comb ${command}\\))$`, "m");
      assert.match(run.stdout, row);
    }
  }));

test("status distinguishes the saved frontend from the running window", () =>
  withRoot((box) => {
    const settings = join(box.root, ".t3/userdata/desktop-settings.json");
    const shown = () => {
      const run = box.comb("status");
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /^Live window +not checked/m);
      return /^Saved frontend +(.*)$/m.exec(run.stdout)[1];
    };
    for (const broken of ["{ half", "null"]) {
      writeFile(settings, broken);
      assert.match(shown(), /^unreadable/);
    }
    const choose = (directory) => writeFile(settings, JSON.stringify({ customFrontend: { directory } }));
    const current = join(box.data, "current");
    choose(current);
    assert.match(shown(), /^another custom frontend/, "nothing is published there yet");
    mkdirSync(current, { recursive: true });
    assert.equal(shown(), "Comb");
    symlinkSync(box.data, join(box.root, "linked"));
    choose(join(box.root, "linked/current"));
    assert.equal(shown(), "Comb");
    choose(join(box.root, "missing"));
    assert.match(shown(), /^another custom frontend/);
  }));

test("symlinks and directory replacements fail integrity checks and recover on republish", () =>
  withRoot((box) => {
    const build = join(box.data, "builds", `${V1}-h`);
    const current = join(box.data, "current");
    const outside = join(box.root, "outside.js");
    writeFile(outside, "export const external = 1;\n");
    writeFile(join(build, "index.html"), "<html><script src=\"/assets/_chat.comb-x.js\"></script></html>");
    writeFile(join(build, "assets/_chat.comb-x.js"), `export const r = { path:"/comb", v: { APP_VERSION:"${V1}" } };`);
    writeFile(join(build, "assets/lazy.js"), "export const lazy = 1;\n");
    writeFile(join(build, "comb-build.json"), JSON.stringify({ id: `${V1}-h`, version: V1, hash: "h", seams: { how: "patch", missing: [] } }));

    const run = box.script(`
      import { rmSync, mkdirSync, symlinkSync } from "node:fs";
      const { publish, isPublishedWhole } = await import(${lib("publish")});
      const { verifyBuild } = await import(${lib("verify")});
      const build = ${JSON.stringify(build)};
      const current = ${JSON.stringify(current)};
      const outside = ${JSON.stringify(outside)};
      const id = ${JSON.stringify(`${V1}-h`)};

      verifyBuild(build, ${JSON.stringify(V1)});
      publish(build, current, id);
      if (!isPublishedWhole(current, id)) throw new Error("expected whole after initial publish");

      // 1. Published symlink must fail integrity check and recover cleanly on republish.
      rmSync(current + "/assets/lazy.js");
      symlinkSync(outside, current + "/assets/lazy.js");
      if (isPublishedWhole(current, id)) throw new Error("symlink should fail isPublishedWhole");
      publish(build, current, id);
      if (!isPublishedWhole(current, id)) throw new Error("republish should repair symlink");

      // 2. Empty published directory replacement recovers; non-empty folder is refused and left intact.
      rmSync(current + "/assets/lazy.js");
      mkdirSync(current + "/assets/lazy.js");
      rmSync(current + "/index.html");
      mkdirSync(current + "/index.html");
      if (isPublishedWhole(current, id)) throw new Error("directory should fail isPublishedWhole");
      publish(build, current, id);
      if (!isPublishedWhole(current, id)) throw new Error("republish should repair empty directory collisions");

      rmSync(current + "/assets/lazy.js");
      mkdirSync(current + "/assets/lazy.js");
      const { writeFileSync, existsSync } = await import("node:fs");
      writeFileSync(current + "/assets/lazy.js/keep.txt", "keep");
      let refusedNonEmpty = false;
      try { publish(build, current, id); } catch { refusedNonEmpty = true; }
      if (!refusedNonEmpty) throw new Error("non-empty directory should be refused");
      if (!existsSync(current + "/assets/lazy.js/keep.txt")) throw new Error("non-empty directory contents must remain");
      if (existsSync(current + "/assets/lazy.js.tmp")) throw new Error("temp file should be cleaned up on refusal");
      rmSync(current + "/assets/lazy.js", { recursive: true, force: true });
      publish(build, current, id);

      // 3. Staged directory replacement at unreferenced asset must fail verifyBuild.
      rmSync(build + "/assets/lazy.js");
      mkdirSync(build + "/assets/lazy.js");
      let rejected = false;
      try { verifyBuild(build, ${JSON.stringify(V1)}); } catch { rejected = true; }
      if (!rejected) throw new Error("staged directory replacement should fail verifyBuild");
      console.log("OK");
    `);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), "OK");
  }));
