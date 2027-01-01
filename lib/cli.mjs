import { setPriority } from "node:os";
import { parseArgs } from "node:util";
import {
  installAgent,
  installInboxAgent,
  installProfileAgent,
  uninstallAgent,
  uninstallInboxAgent,
  uninstallProfileAgent,
} from "./agent.mjs";
import { CURRENT, INBOX_PLIST, PLIST, PROFILE_PLIST, REPO } from "./config.mjs";
import { githubInboxCli } from "./github-inbox.mjs";
import { githubProfileCli } from "./github-profile.mjs";
import { save } from "./overlay.mjs";
import { holdLock } from "./run.mjs";
import { status } from "./status.mjs";
import { prebuild, rollback, sync, watchRun } from "./sync.mjs";
import { nodeProblem } from "./version.mjs";

const USAGE = `Usage: bin/comb <command>

  save            copy the Comb source from the dev worktree into this repo [--force]
  sync            build for the installed app version and publish
                  [--version X] [--stage-only] [--force] [--browser-tests]
  prebuild        build for the newest nightly before the app updates to it
  rollback        publish the build before this one
  status          show versions, builds and the last failure
  github-inbox    optional: fetch GitHub notifications into agent/github-inbox.json [--force]
  github-profile  optional: fetch GitHub contribution stats into agent/github-profile.json [--force]
  install-agent   run in the background after each app update
  uninstall-agent
  install-inbox-agent     optional: check GitHub notifications every minute in the background
  uninstall-inbox-agent
  install-profile-agent   optional: check GitHub contribution stats every 15 minutes in the background
  uninstall-profile-agent
  watch-run       what the background agent runs`;

/** Commands that are not listed take no flags. */
const COMMAND_FLAGS = {
  save: ["force"],
  sync: ["version", "stage-only", "force", "browser-tests"],
  "github-inbox": ["force"],
  "github-profile": ["force"],
};

function refuseUsage(reason) {
  console.error(`comb: ${reason}\n\n${USAGE}`);
  process.exitCode = 2;
}

export async function runCli() {
  const problem = nodeProblem();
  if (problem) {
    console.error(`comb: ${problem}`);
    process.exitCode = 1;
    return;
  }
  // launchd starts in /, a terminal anywhere. Every run gets the same folder, so both behave alike.
  process.chdir(REPO);

  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        version: { type: "string" },
        "stage-only": { type: "boolean" },
        force: { type: "boolean" },
        "browser-tests": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
    // Node adds advice about positional arguments that does not fit here.
    const reason = error.message.split("\n")[0].replace(/\. To specify .*$/, "");
    refuseUsage(reason);
    return;
  }
  const { values, positionals } = parsed;

  const CHANGES_THINGS = new Set(["save", "sync", "prebuild", "rollback", "watch-run"]);

  const commands = {
    save() {
      const result = save({ force: values.force });
      console.log(`Saved ${result.total} Comb files, based on ${result.base}`);
      for (const kind of ["added", "changed", "removed"]) {
        for (const path of result[kind]) console.log(`  ${kind.padEnd(8)}${path}`);
      }
      console.log(`Sidebar patch: ${result.patchChanged ? "updated" : "unchanged"}`);
    },
    sync: () =>
      sync({
        version: values.version,
        stageOnly: values["stage-only"],
        force: values.force,
        browserTests: values["browser-tests"],
      }),
    prebuild: () => prebuild(),
    rollback,
    async "watch-run"() {
      setPriority(10);
      await watchRun();
    },
    status,
    "github-inbox": () => githubInboxCli({ force: values.force }),
    "github-profile": () => githubProfileCli({ force: values.force }),
    "install-agent"() {
      installAgent();
      console.log(`Loaded ${PLIST}\nIt publishes to ${CURRENT}`);
    },
    "uninstall-agent"() {
      uninstallAgent();
      console.log(`Removed ${PLIST}`);
    },
    "install-inbox-agent"() {
      installInboxAgent();
      console.log(`Loaded ${INBOX_PLIST}`);
    },
    "uninstall-inbox-agent"() {
      uninstallInboxAgent();
      console.log(`Removed ${INBOX_PLIST}`);
    },
    "install-profile-agent"() {
      installProfileAgent();
      console.log(`Loaded ${PROFILE_PLIST}`);
    },
    "uninstall-profile-agent"() {
      uninstallProfileAgent();
      console.log(`Removed ${PROFILE_PLIST}`);
    },
  };

  const [name, ...extra] = positionals;
  if (values.help || !Object.hasOwn(commands, name ?? "")) {
    console.log(USAGE);
    process.exitCode = values.help ? 0 : 2;
    return;
  }

  const wrongFlag = Object.keys(values).find((flag) => !COMMAND_FLAGS[name]?.includes(flag));
  if (extra.length > 0 || wrongFlag) {
    refuseUsage(extra.length > 0 ? `Unexpected argument '${extra[0]}' for ${name}` : `${name} does not take --${wrongFlag}`);
    return;
  }

  if (CHANGES_THINGS.has(name)) holdLock({ skipIfBusy: name === "watch-run" });
  try {
    await commands[name]();
  } catch (error) {
    console.error(`comb ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}
