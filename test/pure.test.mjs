import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  COMB_DIR,
  isOverlayPath,
  LOCATION_FILE,
  ROUTE_FILE,
  SIDEBAR_FILE,
  TOOL_PATH,
} from "../lib/config.mjs";
import { listFiles, writeFile } from "../lib/files.mjs";
import { isPublishedWhole, publish } from "../lib/publish.mjs";
import { hideCredentials, requireTool, RUN_PATH } from "../lib/run.mjs";
import { addCombLocation, addSidebarEntry, hasCombLocation, hasSidebarCombEntry, maskJsComments } from "../lib/seams.mjs";
import { buildInfo, readBuildInfo } from "../lib/state.mjs";
import { formatJob } from "../lib/status.mjs";
import { hasMissingSeams, isPublishableInfo, isValidSeams } from "../lib/sync.mjs";
import { verifyBuild } from "../lib/verify.mjs";
import { compareVersions, newestVersion, nodeProblem, parseVersion } from "../lib/version.mjs";

test("status identifies which checkout runs each launch agent", () => {
  const local = fileURLToPath(new URL("../bin/comb", import.meta.url));
  for (const [action, install] of [
    ["watch-run", "install-agent"],
    ["github-inbox", "install-inbox-agent"],
    ["github-profile", "install-profile-agent"],
  ]) {
    const job = (path) => `arguments = {\n\t/usr/bin/node\n\t${path}\n\t${action}\n}`;
    assert.equal(formatJob(job(local), install), "loaded");
    assert.match(formatJob(job("/old copy/bin/comb"), install), new RegExp(`another checkout.*${install}`));
    assert.match(formatJob("unknown format", install), /checkout unknown/);
    assert.equal(formatJob(null, install), `not loaded (${action === "watch-run" ? "" : "optional, "}bin/comb ${install})`);
  }
});

test("status shows a GitHub check that failed while the job waits to try again", () => {
  const comb = fileURLToPath(new URL("../bin/comb", import.meta.url));
  const job = `x = {\n\targuments = {\n\t\t/usr/bin/node\n\t\t${comb}\n\t\tgithub-inbox\n\t}\n\tlast exit code = 0\n}`;
  assert.equal(formatJob(job, "install-inbox-agent", null), "loaded");
  assert.match(formatJob(job, "install-inbox-agent", "gh is not signed in"), /^loaded\. WARNING: the last check failed: gh is not signed in\./);
  assert.match(formatJob(null, "install-inbox-agent", "gh is not signed in"), /^not loaded \(/);
});

test("status warns about a job that runs another command or builds another Comb source", () => {
  const comb = fileURLToPath(new URL("../bin/comb", import.meta.url));
  const repo = dirname(dirname(comb));
  // `launchctl print` also lists the login session's variables, which say nothing about this job.
  const job = (action, source) =>
    `local.t3-comb = {\n\targuments = {\n\t\t/usr/bin/node\n\t\t${comb}\n${action ? `\t\t${action}\n` : ""}\t}\n\n\tinherited environment = {\n\t\tT3_COMB_SOURCE => /session\n\t}\n\n\tenvironment = {\n\t\tPATH => /usr/bin\n${source ? `\t\tT3_COMB_SOURCE => ${source}\n` : ""}\t}\n}`;
  assert.equal(formatJob(job("watch-run"), "install-agent"), "loaded");
  assert.equal(formatJob(job("watch-run", repo), "install-agent"), "loaded");
  assert.match(formatJob(job("watch-run", "/other source"), "install-agent"), /^WARNING: .*\(\/other source\).* Run bin\/comb install-agent in /);
  assert.match(formatJob(job("watch-run", `${repo} `), "install-agent"), /^WARNING: /, "a folder name can end with a space");
  const link = join(mkdtempSync(join(tmpdir(), "t3-comb-link-")), "comb");
  symlinkSync(repo, link);
  assert.match(formatJob(job("watch-run", link), "install-agent"), /^WARNING: /, "another path to the same source makes another build");
  rmSync(dirname(link), { recursive: true });
  assert.match(formatJob(job("watch-run", "."), "install-agent"), /^WARNING: .*\(\/\)/, "launchd starts a job in /");
  assert.match(formatJob(job("watch-run").replace("/usr/bin/node\n", "/usr/bin/node\n\t\t--version\n"), "install-agent"), /^WARNING: /);
  for (const inexact of [" watch-run", "watch-run\n\t\t"]) assert.match(formatJob(job(inexact), "install-agent"), /^WARNING: /);
  assert.match(formatJob(job("watch-run --help"), "install-agent"), /^WARNING: .*watch-run --help, not watch-run\./);
  assert.match(formatJob(job("status"), "install-agent"), /^WARNING: .*bin\/comb status, not watch-run\. Run bin\/comb install-agent in /);
  assert.match(formatJob(job("watch-run"), "install-inbox-agent"), /^WARNING: .*watch-run, not github-inbox\. Run bin\/comb install-inbox-agent in /);
  assert.match(formatJob(job(null), "install-agent"), /^WARNING: .*no command, not watch-run\./);

  // Reinstalling without the overrides would replace another job, or bring the same warning back.
  const other = "/it's other ";
  const shown = (trial) => {
    const { T3_COMB_HOME, T3_COMB_APP, ...env } = process.env;
    const script = `const { formatJob } = await import(${JSON.stringify(new URL("../lib/status.mjs", import.meta.url).href)});
      for (const job of ${JSON.stringify([null, job("status"), job("watch-run"), job("watch-run", other)])}) console.log(formatJob(job, "install-agent"));`;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      env: { ...env, ...trial, T3_COMB_AGENT_LABEL: "my.label", T3_COMB_SOURCE: other },
    });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trimEnd().split("\n");
  };
  const install = `T3_COMB_AGENT_LABEL='my.label' T3_COMB_SOURCE='/it'\\''s other ' bin/comb install-agent`;
  const [missing, wrongAction, fromDefault, fromOther] = shown({});
  assert.equal(missing, `not loaded (${install})`);
  for (const line of [wrongAction, fromDefault]) assert.ok(line.endsWith(`Run ${install} in ${repo}`), line);
  assert.equal(fromOther, "loaded");
  // A trial has its own source, but the job it looks at still has this label.
  const [, inTrial, ...healthy] = shown({ T3_COMB_HOME: "/trial" });
  assert.ok(inTrial.endsWith(`Run T3_COMB_AGENT_LABEL='my.label' bin/comb install-agent in ${repo}`), inTrial);
  assert.deepEqual(healthy, ["loaded", "loaded"]);
});

test("status reports a nonzero last exit, and keeps it apart from a run in progress", () => {
  const comb = fileURLToPath(new URL("../bin/comb", import.meta.url));
  // The layout of `launchctl print`: the job's own lines have one tab, nested ones more.
  const job = (state, exit, path = comb) =>
    `gui/501/local.t3-comb = {\n\tstate = ${state}\n\targuments = {\n\t\t/usr/bin/node\n\t\t${path}\n\t\twatch-run\n\t}\n\truns = 2\n\t${exit}\n\tendpoints = {\n\t\tstate = running\n\t\tlast exit code = 9\n\t}\n}`;
  const shown = (...args) => formatJob(job(...args), "install-agent");
  for (const exit of ["last exit code = 0", "last exit code = (never exited)", "last exit reason = JETSAM"]) {
    assert.equal(shown("not running", exit), "loaded", exit);
    assert.equal(shown("running", exit), "loaded", exit);
  }
  assert.equal(shown("not running", "last exit code = 78: EX_CONFIG"), "loaded. WARNING: the last run exited with code 78");
  assert.equal(shown("running", "last exit code = 1"), "loaded. Running now. The run before this one exited with code 1");
  assert.match(shown("not running", "last exit code = 1", "/old copy/bin/comb"), /another checkout.*exited with code 1$/);
});

test("the newest nightly is picked by number, not by text", () => {
  const refs = ["0.1.19-nightly.20261227.6898", "0.1.9-nightly.20261111.4515", "0.1.19-nightly.20261227.10001"];
  const lsRemote = refs.map((version) => `abc\trefs/tags/v${version}`).join("\n");
  assert.equal(
    newestVersion(`${lsRemote}\nabc\trefs/tags/v0.2.0\nabc\trefs/tags/v9.0.0-nightly.20261228.1^{}\n`),
    "0.1.19-nightly.20261227.10001",
  );
  assert.ok(compareVersions("0.1.9-nightly.20261111.4515", "0.1.19-nightly.20261111.1") < 0);
  assert.equal(newestVersion(""), null);
  assert.equal(parseVersion("0.1.19-nightly.20261227.6898; rm -rf"), null);
});

test("Node older than 24 is refused by name before any command runs", () => {
  for (const version of ["24.0.0", "26.15.1", "100.0.0"]) assert.equal(nodeProblem(version), null);
  assert.match(nodeProblem("23.11.1"), /^This is Node 23\.11\.1\. Comb needs Node 24 or newer\./);

  const cliUrl = new URL("../lib/cli.mjs", import.meta.url).href;
  const script = `
    Object.defineProperty(process, "versions", { value: { ...process.versions, node: "22.9.0" } });
    const { runCli } = await import(${JSON.stringify(cliUrl)});
    await runCli();
  `;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /^comb: This is Node 22\.9\.0\./);
});

test("tools are looked up beside the running Node first, and a missing one says where and how to get it", () => {
  assert.equal(RUN_PATH, [dirname(process.execPath), TOOL_PATH].join(delimiter));
  const root = mkdtempSync(join(tmpdir(), "t3-comb-tools-"));
  try {
    const [first, second] = [join(root, "first"), join(root, "second")];
    // Neither a folder nor a file that cannot run counts.
    mkdirSync(join(first, "pnpm"), { recursive: true });
    writeFile(join(second, "pnpm"), "#!/bin/sh\n");
    const path = [first, second].join(delimiter);
    assert.throws(() => requireTool("pnpm", path), (error) => {
      assert.equal(error.step, "find pnpm");
      for (const part of ["`pnpm`", first, second, "brew install pnpm"]) assert.ok(error.message.includes(part), part);
      return true;
    });
    assert.throws(() => requireTool("git", path), /xcode-select --install/);
    chmodSync(join(second, "pnpm"), 0o755);
    assert.doesNotThrow(() => requireTool("pnpm", path));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("credentials in a remote URL are hidden, and the rest of git's message stays", () => {
  for (const [text, shown] of [
    ["unable to access 'https://user:pa/ss@example.com/x.git/': 403", "unable to access 'https://***@example.com/x.git/': 403"],
    ["https://token@example.com/x", "https://***@example.com/x"],
    ["'user:pass@example.com/x' does not appear", "***@example.com/x' does not appear"],
    ["'https://example.com/x?key=abc' not found", "'https://example.com/x?***' not found"],
    ["'https://example.com/x?a=o'b&token=EXAMPLE': 403", "'https://example.com/x?***': 403"],
    ["https://example.com/x?a=o'b&token=EXAMPLE", "https://example.com/x?***"],
    ["fatal: couldn't find remote ref refs/tags/v1", "fatal: couldn't find remote ref refs/tags/v1"],
  ]) assert.equal(hideCredentials(text), shown);
});

function writeBuild(root, name, files) {
  for (const [path, content] of Object.entries(files)) writeFile(join(root, name, path), content);
  return join(root, name);
}

test("publish swaps index.html last, keeps earlier assets for a while and then drops them", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-"));
  const current = join(root, "current");
  const build = (n) =>
    writeBuild(root, `b${n}`, { "index.html": `page ${n}`, "assets/shared.js": "same", [`assets/v${n}.js`]: `${n}` });
  publish(build(1), current, "1");
  const folder = statSync(current).ino;

  // A build whose assets cannot be copied must leave the live page alone.
  const broken = writeBuild(root, "broken", { "index.html": "broken", "assets/v1.js/clash.js": "x" });
  assert.throws(() => publish(broken, current, "broken"));
  assert.equal(readFileSync(join(current, "index.html"), "utf8"), "page 1");

  publish(build(2), current, "2");
  assert.equal(readFileSync(join(current, "index.html"), "utf8"), "page 2");
  assert.ok(existsSync(join(current, "assets/v1.js")));
  publish(build(3), current, "3");
  publish(build(4), current, "4");
  assert.deepEqual(listFiles(current), [
    ...["assets/shared.js", "assets/v2.js", "assets/v3.js", "assets/v4.js", "index.html"],
  ]);
  assert.equal(statSync(current).ino, folder);

  // Files that no publish put there are not ours to remove.
  writeFile(join(current, "mine.txt"), "keep");
  publish(build(5), current, "5");
  assert.ok(existsSync(join(current, "mine.txt")) && !existsSync(join(current, "assets/v2.js")));
  assert.ok(isPublishedWhole(current, "5"));
  rmSync(join(current, "assets/v5.js"));
  assert.ok(!isPublishedWhole(current, "5"));

  const before = statSync(join(current, "index.html")).mtimeMs;
  publish(join(root, "b3"), current, "3");
  assert.ok(statSync(join(current, "index.html")).mtimeMs > before, "the app reloads on a new mtime");
});

test("publish removes the other old files when one cannot go, and tries that one again", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-"));
  try {
    const current = join(root, "current");
    const at = (path) => join(current, "assets", path);
    const go = (n) =>
      publish(writeBuild(root, `b${n}`, { "index.html": `page ${n}`, [`assets/a${n}.js`]: "a", [`assets/b${n}.js`]: "b" }), current, `${n}`);
    for (const n of [1, 2, 3]) assert.equal(go(n).leftovers, null);
    // A folder with something in it is never ours to remove.
    rmSync(at("a1.js"));
    writeFile(at("a1.js/keep.txt"), "keep");

    assert.match(go(4).leftovers.message, /a1\.js is a non-empty folder/);
    assert.ok(!existsSync(at("b1.js")), "one stuck file must not keep the rest");
    assert.match(go(5).leftovers.message, /a1\.js is a non-empty folder/);
    assert.ok(!existsSync(at("a2.js")) && existsSync(at("a1.js/keep.txt")));
    // Only what is left stays on record, or a file that is stuck for good would make the list grow forever.
    const recorded = JSON.parse(readFileSync(`${current}.generations.json`, "utf8"));
    assert.deepEqual(recorded.slice(3), [{ id: "1", files: ["assets/a1.js"] }]);

    rmSync(at("a1.js/keep.txt"));
    assert.equal(go(6).leftovers, null);
    assert.ok(!existsSync(at("a1.js")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cleanup keeps a live file that only differs in letter case, and forgets no file it could not look at", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-"));
  const current = join(root, "current");
  const closed = join(current, "assets/closed");
  try {
    const go = (n, files) => publish(writeBuild(root, `b${n}`, { "index.html": `page ${n}`, ...files }), current, `${n}`);
    go(1, { "assets/Chunk.js": "old", "assets/\u1fb3\u0301.js": "old", "assets/closed/a.js": "a" });
    go(2, {});
    go(3, {});
    chmodSync(closed, 0);
    // Where the disk ignores case, each of these is the same file as the old one.
    assert.match(go(4, { "assets/chunk.js": "new", "assets/\u1fb4.js": "new" }).leftovers.message, /EACCES/);
    assert.ok(isPublishedWhole(current, "4"));
    assert.equal(readFileSync(join(current, "assets/chunk.js"), "utf8"), "new");
    chmodSync(closed, 0o755);
    assert.equal(go(5, {}).leftovers, null);
    assert.ok(!existsSync(join(closed, "a.js")));
    go(6, {});
    assert.equal(go(7, {}).leftovers, null);
    assert.deepEqual(listFiles(current), ["index.html"], "both names go with the last build that uses one");
    assert.equal(JSON.parse(readFileSync(`${current}.generations.json`, "utf8")).length, 3);
  } finally {
    chmodSync(closed, 0o755);
    rmSync(root, { recursive: true, force: true });
  }
});

const SIDEBAR = `import { memo } from "react";
import {
  one,
} from "./one";

export const Footer = memo(function Footer() {
  return (
    <SidebarFooter>
      <NewUpstreamThing />
      <div className={cn(isElectron && "renamed-class")}>
        <SidebarUtilityMenu />
      </div>
    </SidebarFooter>
  );
});
`;

test("the fallback edits a sidebar the patch no longer fits", () => {
  assert.equal(
    addSidebarEntry(SIDEBAR),
    SIDEBAR.replace('} from "./one";\n', '} from "./one";\nimport { CombSidebarEntry } from "../../comb/CombSidebarEntry";\n').replace(
      "      <div className",
      "      <CombSidebarEntry />\n      <div className",
    ),
  );
  assert.equal(addSidebarEntry(SIDEBAR.replace("<SidebarUtilityMenu />", "<Other />")), null);

  const location = (pages) =>
    `const a = /^\\/(one|two)\\/?$/;\nexport function isSidebarUtilityPage(pathname) {\n  return /^\\/(${pages})\\/?$/.test(pathname);\n}\n`;
  assert.equal(addCombLocation(location("pull-requests|new-page")), location("pull-requests|new-page|comb"));
  assert.equal(addCombLocation("export const nothing = 1;\n"), null);
});

const STRAY_ARGS = [["rollback", "extra"], ["rollback", "--force"], ["status", "--version", "1"]];

function assertRefused(bin, args) {
  // T3_COMB_LOCKED: if a stray argument got through, the command must fail here and not queue for the real lock.
  const env = { ...process.env, T3_COMB_HOME: join(tmpdir(), "t3-comb-stray-args"), T3_COMB_LOCKED: "1" };
  const run = spawnSync(process.execPath, [bin, ...args], { encoding: "utf8", env });
  assert.equal(run.status, 2, args.join(" "));
  assert.match(run.stderr, /^comb: .*(Unexpected argument 'extra' for rollback|does not take --).*\n\nUsage:/);
}

test("bin/comb is executable and preserves strict option parsing", () => {
  const combBin = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/comb");
  assert.notEqual(statSync(combBin).mode & 0o111, 0, "bin/comb must be executable");
  const help = spawnSync(process.execPath, [combBin, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: bin\/comb <command>/);
  assert.doesNotMatch(help.stdout, /backup|health/);

  const run = spawnSync(process.execPath, [combBin, "status", "--not-a-real-flag"], { encoding: "utf8" });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /^comb: Unknown option '--not-a-real-flag'\n\nUsage: bin\/comb <command>/);
  assert.doesNotMatch(run.stderr, /\n\s+at /);
  for (const args of STRAY_ARGS) assertRefused(combBin, args);
});

test("seam fallbacks and verifiers handle props, non-capturing routes, idempotency, and fail closed", () => {
  const withProps = SIDEBAR.replace("<SidebarUtilityMenu />", '<SidebarUtilityMenu foo="bar" />');
  const patchedSidebar = addSidebarEntry(withProps);
  assert.ok(patchedSidebar);
  assert.ok(hasSidebarCombEntry(patchedSidebar));
  assert.equal(addSidebarEntry(patchedSidebar), patchedSidebar);

  const onlyJsx = withProps.replace(
    '<SidebarUtilityMenu foo="bar" />',
    '<CombSidebarEntry />\n        <SidebarUtilityMenu foo="bar" />',
  );
  assert.equal(hasSidebarCombEntry(onlyJsx), false);
  assert.equal(addSidebarEntry(onlyJsx), null);

  const onlyImport = withProps.replace('} from "./one";\n', '} from "./one";\nimport { CombSidebarEntry } from "../../comb/CombSidebarEntry";\n');
  assert.equal(hasSidebarCombEntry(onlyImport), false);
  assert.equal(addSidebarEntry(onlyImport), null);
  assert.equal(addSidebarEntry("export function Footer() { return <SidebarUtilityMenu />; }\n"), null);

  const location = (group) =>
    `export function isSidebarUtilityPage(pathname) {\n  return /^\\/${group}\\/?$/.test(pathname);\n}\n`;
  const nonCapturing = location("(?:pull-requests|new-page)");
  const patchedLocation = addCombLocation(nonCapturing);
  assert.equal(patchedLocation, location("(?:pull-requests|new-page|comb)"));
  assert.equal(hasCombLocation(patchedLocation), true);
  assert.equal(addCombLocation(patchedLocation), patchedLocation);

  const onlyComb = location("(?:pull-requests|new-page|comb)");
  assert.equal(hasCombLocation(onlyComb), true);
  assert.equal(addCombLocation(onlyComb), onlyComb);

  const missingBrace = "export function isSidebarUtilityPage(pathname) {\n  return /^\\/(one|comb)\\/?$/.test(pathname);\n";
  assert.equal(hasCombLocation(missingBrace), false);
  assert.equal(addCombLocation(missingBrace), null);

  const partialName = location("(?:comb-settings|other)");
  assert.equal(hasCombLocation(partialName), false);
  assert.equal(addCombLocation(partialName), location("(?:comb-settings|other|comb)"));

  const noRegex = "export function isSidebarUtilityPage(pathname) {\n  return pathname === '/comb';\n}\n";
  assert.equal(hasCombLocation(noRegex), false);
  assert.equal(addCombLocation(noRegex), null);
});

test("publish recovers conservatively from corrupt generations manifest and compares asset bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-publish-"));
  const current = join(root, "current");
  try {
    const b1 = writeBuild(root, "b1", {
      "index.html": "page 1",
      "assets/same-size.js": "AAAA",
      "assets/v1.js": "1",
    });
    publish(b1, current, "1");

    const manifest = `${current}.generations.json`;
    writeFileSync(manifest, "{corrupt json");
    assert.equal(isPublishedWhole(current, "1"), false);

    writeFileSync(manifest, JSON.stringify([{ id: 42, files: "bad" }]));
    assert.equal(isPublishedWhole(current, "1"), false);

    const b2 = writeBuild(root, "b2", {
      "index.html": "page 2",
      "assets/same-size.js": "BBBB",
      "assets/v2.js": "2",
    });
    publish(b2, current, "2");
    assert.equal(readFileSync(join(current, "assets/same-size.js"), "utf8"), "BBBB");
    assert.ok(existsSync(join(current, "assets/v1.js")), "corrupt manifest must not trigger file deletion");
    assert.equal(isPublishedWhole(current, "2"), true);
    assert.deepEqual(JSON.parse(readFileSync(manifest, "utf8")), [
      { id: "2", files: ["assets/same-size.js", "assets/v2.js", "index.html"] },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readBuildInfo, stagedBuilds, and pruneBuilds handle malformed comb-build.json safely", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-state-"));
  try {
    const missingDir = join(root, "missing");
    mkdirSync(missingDir, { recursive: true });
    assert.equal(readBuildInfo(missingDir), null);
    assert.throws(() => buildInfo(missingDir), /Missing/);

    const badJsonDir = join(root, "bad-json");
    mkdirSync(badJsonDir, { recursive: true });
    writeFileSync(join(badJsonDir, "comb-build.json"), "{nope");
    assert.equal(readBuildInfo(badJsonDir), null);
    assert.throws(() => buildInfo(badJsonDir), /Invalid JSON/);

    const badFieldsDir = join(root, "bad-fields");
    mkdirSync(badFieldsDir, { recursive: true });
    writeFileSync(join(badFieldsDir, "comb-build.json"), JSON.stringify({ id: "x", version: 123 }));
    assert.equal(readBuildInfo(badFieldsDir), null);
    assert.throws(() => buildInfo(badFieldsDir), /Invalid metadata/);

    const buildsDir = join(root, "builds");
    const ids = [1, 2, 3, 4, 5].map((n) => `0.1.19-nightly.2026122${n}.${n}-0123456789`);
    for (const id of ids) {
      writeFile(
        join(buildsDir, id, "comb-build.json"),
        JSON.stringify({ id, version: id.slice(0, -11), at: `2026-12-2${ids.indexOf(id) + 1}T00:00:00.000Z` }),
      );
    }
    const corruptId = "0.1.19-nightly.20261220.9-0123456789";
    writeFile(join(buildsDir, corruptId, "comb-build.json"), "{broken");
    const tempDir = ".0.1.19-nightly.20261220.8-0123456789";
    mkdirSync(join(buildsDir, tempDir), { recursive: true });

    const stateModuleUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/state.mjs")).href;
    const pinnedCorruptId = "0.1.19-nightly.20261220.7-0123456789";
    writeFile(join(buildsDir, pinnedCorruptId, "comb-build.json"), "{pinned-broken");
    writeFile(
      join(root, "state.json"),
      JSON.stringify({ history: [ids[4], pinnedCorruptId, corruptId] }),
    );
    // Older source of the newest version takes no place. A build that was just made stays in any case.
    const replaced = `${ids[4].slice(0, -10)}aaaaaaaaaa`;
    const made = "0.1.19-nightly.20261219.1-0123456789";
    for (const id of [replaced, made]) {
      const info = { id, version: id.slice(0, -11), at: "2026-12-19T00:00:00.000Z" };
      writeFile(join(buildsDir, id, "comb-build.json"), JSON.stringify(info));
    }
    const script = `
      import { stagedBuilds, pruneBuilds } from ${JSON.stringify(stateModuleUrl)};
      const before = stagedBuilds();
      pruneBuilds(${JSON.stringify(made)});
      const after = stagedBuilds();
      console.log(JSON.stringify({ before, after }));
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, T3_COMB_HOME: root },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout.trim().split("\n");
    const parsed = JSON.parse(lines.at(-1));
    assert.deepEqual(parsed.before, [ids[4], replaced, ids[3], ids[2], ids[1], ids[0], made]);
    assert.deepEqual(parsed.after, [ids[4], ids[3], ids[2], ids[1], made]);
    assert.equal(existsSync(join(buildsDir, corruptId)), false, "unpinned corrupt build dir must be pruned");
    assert.equal(existsSync(join(buildsDir, pinnedCorruptId)), true, "corrupt build dir in history.slice(0, 2) must be preserved");
    assert.equal(existsSync(join(buildsDir, ids[0])), false, "oldest valid build beyond KEEP_BUILDS is pruned");
    assert.equal(existsSync(join(buildsDir, tempDir)), false, "incomplete dot staging dir is pruned");
    assert.ok(lines.some((line) => line.includes(`Pruning corrupt staged build ${corruptId}`)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const broken of ['{"published": {', '{"history": "not a list"}']) test(`readState sets a corrupt state.json aside and rebuilds it from the live build: ${broken}`, () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-corrupt-state-"));
  try {
    const version = "0.1.19-nightly.20261221.1";
    const id = `${version}-0123456789`;
    const at = "2026-12-21T00:00:00.000Z";
    const info = JSON.stringify({ id, version, hash: "0123456789", seams: { how: "patch", missing: [] }, at });
    writeFile(join(root, "builds", id, "comb-build.json"), info);
    writeFile(join(root, "current/comb-build.json"), info);
    writeFile(join(root, "state.json"), broken);

    const stateModuleUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/state.mjs")).href;
    const script = `
      import { readState } from ${JSON.stringify(stateModuleUrl)};
      const first = readState();
      console.log(JSON.stringify([first, readState()]));
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, T3_COMB_HOME: root, T3_COMB_APP: join(root, "no-app.app") },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.match(/state\.json was corrupt/g)?.length, 1);
    const [first, second] = JSON.parse(run.stdout.trim().split("\n").at(-1));
    assert.deepEqual(first, {
      published: { id, version, hash: "0123456789", seams: "patch", missingSeams: [], at },
      lastFailure: null,
      history: [id],
      held: [],
      refused: [],
      failures: {},
      problems: {},
    });
    assert.deepEqual(second, first);
    const aside = listFiles(root).filter((path) => path.startsWith("state.json.corrupt."));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(join(root, aside[0]), "utf8"), broken);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("seams mask comments while preserving strings, template literals, and regex literals", () => {
  const commentedSidebar = `import { memo } from "react";
// import { CombSidebarEntry } from "../../comb/CombSidebarEntry";
/* import { Fake } from "./fake"; */
import {
  one,
} from "./one"; // keep import detection working

export const Footer = memo(function Footer() {
  const label = "/* keep */ // keep";
  const tpl = \`// keep \${/* drop */ "ok"}\`;
  return (
    <SidebarFooter>
      {/* <CombSidebarEntry /> */}
      {/* <SidebarUtilityMenu /> */}
      <div className={cn(isElectron && "renamed-class")} />
      <div className="inner">
        <SidebarUtilityMenu />
      </div>
    </SidebarFooter>
  );
});
`;
  assert.equal(maskJsComments(commentedSidebar).length, commentedSidebar.length);
  assert.equal(hasSidebarCombEntry(commentedSidebar), false);
  const patchedSidebar = addSidebarEntry(commentedSidebar);
  assert.ok(patchedSidebar);
  assert.equal(hasSidebarCombEntry(patchedSidebar), true);
  assert.ok(patchedSidebar.includes('// import { CombSidebarEntry } from "../../comb/CombSidebarEntry";'));
  assert.ok(patchedSidebar.includes("{/* <CombSidebarEntry /> */}"));
  assert.ok(patchedSidebar.includes('import { CombSidebarEntry } from "../../comb/CombSidebarEntry";\n\nexport const Footer'));

  const commentedLocation = `// function isSidebarUtilityPage(pathname) { return /^\\/(comb)\\/?$/.test(pathname); }
export function isSidebarUtilityPage(pathname: string): boolean {
  // return /^\\/(settings|comb)\\/?$/.test(pathname);
  /* return /^\\/(settings|comb)\\/?$/.test(pathname); */
  if (pathname) /[//]/.test(pathname);
  return /^\\/(settings|terminal)\\/?$/.test(pathname);
}
`;
  assert.equal(hasCombLocation(commentedLocation), false);
  const patchedLocation = addCombLocation(commentedLocation);
  assert.equal(
    patchedLocation,
    commentedLocation.replace("/^\\/(settings|terminal)\\/?$/", "/^\\/(settings|terminal|comb)\\/?$/"),
  );
  assert.equal(hasCombLocation(patchedLocation), true);

  // JSX text contractions like Don't must not disable comment masking.
  const jsxApostrophe = `import { CombSidebarEntry } from "../../comb/CombSidebarEntry";
export function X() { return <div>Don't show {/* <CombSidebarEntry /> */}</div>; }`;
  assert.equal(hasSidebarCombEntry(jsxApostrophe), false);
  assert.ok(maskJsComments("if (ok) /[//]/.test(text)").includes("/[//]/.test(text)"));
});

test("strict seam metadata validation rejects invalid seams shapes and files", () => {
  assert.equal(isValidSeams({ how: "patch", missing: [] }), true);
  assert.equal(isValidSeams({ how: "fallback", missing: [SIDEBAR_FILE] }), true);
  assert.equal(isValidSeams({ how: "none", missing: [SIDEBAR_FILE, LOCATION_FILE] }), true);
  assert.equal(isValidSeams({ how: "magic", missing: [] }), false);
  assert.equal(isValidSeams({ how: "patch", missing: ["apps/web/src/other.ts"] }), false);
  assert.equal(isValidSeams({ how: "patch", missing: [123] }), false);
  assert.equal(isValidSeams(null), false);

  assert.equal(hasMissingSeams({ how: "patch", missing: [] }), false);
  assert.equal(hasMissingSeams({ how: "fallback", missing: [] }), false);
  assert.equal(hasMissingSeams({ how: "none", missing: [] }), true);
  assert.equal(hasMissingSeams({ how: "fallback", missing: [LOCATION_FILE] }), true);
  assert.equal(hasMissingSeams({ how: "unknown", missing: [] }), true);

  assert.equal(
    isPublishableInfo({ version: "0.1.19-nightly.20261227.1", hash: "0123456789", seams: { how: "patch", missing: [] } }),
    true,
  );
  assert.equal(
    isPublishableInfo({ version: "0.1.19-nightly.20261227.1", hash: "0123456789", seams: { how: "bad", missing: [] } }),
    false,
  );
  assert.equal(
    isPublishableInfo({
      version: "0.1.19-nightly.20261227.1",
      hash: "0123456789",
      seams: { how: "fallback", missing: ["not-a-seam.ts"] },
    }),
    false,
  );
});

test("isPublishedWhole rejects empty or incomplete manifests", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-chunk-"));
  try {
    const current = join(root, "current");
    const b1 = writeBuild(root, "b1", { "index.html": "page 1", "assets/app.js": "x" });
    publish(b1, current, "1");

    const manifest = `${current}.generations.json`;
    writeFileSync(manifest, JSON.stringify([{ id: "1", files: [] }]));
    assert.equal(isPublishedWhole(current, "1"), false);

    writeFileSync(manifest, JSON.stringify([{ id: "1", files: ["assets/app.js"] }]));
    assert.equal(isPublishedWhole(current, "1"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rollback skips state.published.id when CURRENT/comb-build.json is corrupt", () => {
  const root = mkdtempSync(join(tmpdir(), "t3-comb-rollback-"));
  try {
    const buildsDir = join(root, "builds");
    const currentDir = join(root, "current");
    const good1 = "0.1.19-nightly.20261221.1-0123456789";
    const bad2 = "0.1.19-nightly.20261222.2-0123456789";
    const makeBuild = (id, version, at) => {
      writeFile(join(buildsDir, id, "index.html"), `<html>${id}</html>`);
      writeFile(
        join(buildsDir, id, "assets/_chat.comb-test.js"),
        `export const r = { path:"/comb", v: { APP_VERSION:"${version}" } };`,
      );
      writeFile(
        join(buildsDir, id, "comb-build.json"),
        JSON.stringify({ id, version, hash: "0123456789", seams: { how: "patch", missing: [] }, at }),
      );
    };
    makeBuild(good1, "0.1.19-nightly.20261221.1", "2026-12-21T00:00:00.000Z");
    makeBuild(bad2, "0.1.19-nightly.20261222.2", "2026-12-22T00:00:00.000Z");
    publish(join(buildsDir, bad2), currentDir, bad2);
    writeFileSync(join(currentDir, "comb-build.json"), "{corrupt");
    writeFile(
      join(root, "state.json"),
      JSON.stringify({
        published: { id: bad2, version: "0.1.19-nightly.20261222.2", hash: "0123456789", seams: "patch", missingSeams: [] },
        history: [bad2, good1],
        held: [],
      }),
    );

    const syncModuleUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/sync.mjs")).href;
    const stateModuleUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/state.mjs")).href;
    const script = `
      import { rollback } from ${JSON.stringify(syncModuleUrl)};
      import { readState } from ${JSON.stringify(stateModuleUrl)};
      rollback();
      console.log(JSON.stringify(readState()));
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { ...process.env, T3_COMB_HOME: root, T3_COMB_APP: join(root, "no-app.app") },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const nextState = JSON.parse(run.stdout.trim().split("\n").at(-1));
    assert.equal(nextState.published.id, good1);
    assert.deepEqual(nextState.held, [bad2]);
    assert.equal(readFileSync(join(currentDir, "index.html"), "utf8"), `<html>${good1}</html>`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a blank path override is refused instead of turning off the trial guard", () => {
  // Only imports the module: with a broken guard, calling installAgent here would change the real agent.
  const agentModuleUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/agent.mjs")).href;
  const root = join(tmpdir(), "t3-comb-blank-override");
  for (const [name, value] of [["T3_COMB_HOME", ""], ["T3_COMB_HOME", "  "], ["T3_COMB_SOURCE", ""], ["T3_COMB_APP", ""], ["T3_COMB_AGENT_LABEL", " "]]) {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(agentModuleUrl)})`], {
      env: { ...process.env, T3_COMB_HOME: root, [name]: value },
      encoding: "utf8",
    });
    assert.equal(run.status, 1, `${name}=${JSON.stringify(value)}`);
    assert.match(run.stderr, new RegExp(`${name} is set but blank`));
  }
});

test("bin/comb reports a bad environment value in one line, without a stack trace", () => {
  const combBin = resolve(dirname(fileURLToPath(import.meta.url)), "../bin/comb");
  const root = join(tmpdir(), "t3-comb-bad-env");
  for (const [name, value, message] of [
    ["T3_COMB_HOME", "", "T3_COMB_HOME is set but blank. Give it a path or unset it."],
    [
      "T3_COMB_AGENT_LABEL",
      "local.t3-comb.github-inbox",
      "T3_COMB_AGENT_LABEL cannot be local.t3-comb.github-inbox. The GitHub inbox job uses that label.",
    ],
  ]) {
    const run = spawnSync(process.execPath, [combBin, "status"], {
      env: { ...process.env, T3_COMB_HOME: root, [name]: value },
      encoding: "utf8",
    });
    // The whole of stderr, so any "at file://" frame fails here.
    assert.deepEqual([run.status, run.stdout, run.stderr], [1, "", `comb: ${message}\n`]);
  }
});

test("a relative path override means the folder the command was started in, also for the run under the lock", () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "t3-comb-relative-")));
  try {
    const configUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/config.mjs")).href;
    const script = `
      const { DATA, SOURCE, APP } = await import(${JSON.stringify(configUrl)});
      const { T3_COMB_HOME, T3_COMB_SOURCE, T3_COMB_APP } = process.env;
      console.log(JSON.stringify([[DATA, SOURCE, APP], [T3_COMB_HOME, T3_COMB_SOURCE, T3_COMB_APP]]));
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd,
      env: { ...process.env, T3_COMB_HOME: "home", T3_COMB_SOURCE: "./source", T3_COMB_APP: "T3.app" },
      encoding: "utf8",
    });
    assert.equal(run.status, 0, run.stderr);
    const expected = ["home", "source", "T3.app"].map((name) => join(cwd, name));
    assert.deepEqual(JSON.parse(run.stdout), [expected, expected]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("isOverlayPath and verifyBuild enforce the Comb route and its assets", () => {
  assert.equal(isOverlayPath(ROUTE_FILE), true);
  assert.equal(isOverlayPath(`${COMB_DIR}CombSidebarEntry.tsx`), true);
  assert.equal(isOverlayPath(`${COMB_DIR}../other.ts`), false);
  assert.equal(isOverlayPath("apps/web/src/routes/_chat.other.tsx"), false);

  const root = mkdtempSync(join(tmpdir(), "t3-comb-verify-"));
  const version = "0.1.19-nightly.20261229.1";
  try {
    const valid = writeBuild(root, "valid", {
      "index.html": '<script type="module" src="/assets/main.js"></script>',
      "assets/main.js": `export const v = { APP_VERSION:"${version}" };`,
      "assets/_chat.comb-abc.js": `export const r = { path:"/comb" };`,
    });
    assert.doesNotThrow(() => verifyBuild(valid, version));

    const otherRoute = writeBuild(root, "other-route", {
      "index.html": '<script type="module" src="/assets/main.js"></script>',
      "assets/main.js": `export const v = { APP_VERSION:"${version}" };`,
      "assets/_chat.other-abc.js": `export const r = { path:"/other" };`,
    });
    assert.throws(() => verifyBuild(otherRoute, version), /\/comb route is not in the build/);

    const missingChunk = writeBuild(root, "missing-chunk", {
      "index.html": '<script type="module" src="/assets/main.js"></script>',
      "assets/main.js": `export const v = { APP_VERSION:"${version}" }; export const r = { path:"/comb" };`,
    });
    assert.throws(() => verifyBuild(missingChunk, version), /\/comb route is not in the build/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("save refuses private overlay modules and names before it writes anything", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "t3-comb-save-")));
  try {
    const tree = join(root, "repos/.worktrees/t3code/custom-frontend");
    const source = join(root, "source");
    const git = (...args) => {
      const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "core.hooksPath=/dev/null"];
      const run = spawnSync("git", ["-C", tree, ...identity, ...args], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
    };
    for (const path of [SIDEBAR_FILE, LOCATION_FILE]) writeFile(join(tree, path), "upstream\n");
    git("init", "-q");
    git("add", ".");
    git("commit", "-q", "--no-gpg-sign", "-m", "base");
    git("tag", "--no-sign", "v0.1.19-nightly.20261230.1");
    writeFile(join(tree, SIDEBAR_FILE), "upstream with Comb\n");
    writeFile(join(tree, ROUTE_FILE), "route\n");
    // Close to a private name, or private once, but public.
    const allowed = ["detail/GithubInboxPanel.tsx", "detail/githubInbox.ts", "useFleetMemory.ts", "useGithubInbox.ts"];
    for (const name of allowed) writeFile(join(tree, COMB_DIR, name), 'import "./detail/githubInbox";\n');
    // The guard needs the separator, so a name without one is allowed.
    allowed.push("combSettings.ts");
    writeFile(join(tree, COMB_DIR, "combSettings.ts"), 'export const KEY = "t3deck:settings:v1";\n');
    // Put together here, so this public repo does not hold the names itself.
    const oldRepo = ["t3", "deck"].join("-");
    const oldEnv = ["VITE", "T3", "DECK", "REPO"].join("_");

    const overlayUrl = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../lib/overlay.mjs")).href;
    const script = `const { save } = await import(${JSON.stringify(overlayUrl)}); save({ force: true });`;
    const save = () =>
      spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        env: { ...process.env, HOME: root, T3_COMB_HOME: join(root, "home"), T3_COMB_SOURCE: source },
        encoding: "utf8",
      });

    for (const [name, content] of [
      ...["fleetMemoryWrite.ts", "fleetMemoryWrite.test.ts", "systemHealth.ts"].map((file) => [file, ""]),
      ...["useSystemHealth.ts", "detail/SystemHealthPopover.tsx"].map((file) => [file, ""]),
      ["CombPage.tsx", 'import { saveMemoryRule } from "./fleetMemoryWrite";\n'],
      ["CombPage.tsx", 'import { useSystemHealth } from "./health";\n'],
      ["fleetProviders.ts", `const reason = "Add the ${oldRepo} repo";\n`],
      ["fleetTurns.test.ts", `const root = "C:/Repos/${oldRepo.toUpperCase()}";\n`],
      ["fleetProviders.ts", `const repo = import.meta.env.${oldEnv};\n`],
      [`${oldRepo}.ts`, ""],
    ]) {
      const path = join(COMB_DIR, name);
      writeFile(join(tree, path), content);
      const run = save();
      assert.equal(run.status, 1, name);
      assert.ok(run.stderr.includes("Nothing was saved.") && run.stderr.includes(`\n  ${path}\n`), run.stderr);
      assert.ok(!existsSync(source), `${name} must be refused before the first write`);
      rmSync(join(tree, path));
    }

    const run = save();
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(listFiles(join(source, "overlay")).sort(), [ROUTE_FILE, ...allowed.map((name) => COMB_DIR + name)].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
