import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_LABEL,
  APP,
  DURABLE_NODES,
  GH_PATHS,
  INBOX_AGENT_LABEL,
  INBOX_PLIST,
  INFO_PLIST,
  IS_TRIAL,
  LOGS,
  PLIST,
  PROFILE_AGENT_LABEL,
  PROFILE_PLIST,
  REPO,
  SOURCE,
  TOOL_PATH,
} from "./config.mjs";
import { writeFile } from "./files.mjs";
import { capture, probe } from "./run.mjs";
import { MIN_NODE_MAJOR } from "./version.mjs";

const DOMAIN = `gui/${process.getuid()}`;
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const string = (text) => `<string>${escape(text)}</string>`;

/** The first of these paths that runs and is new enough. Found by path alone, an old one would fail in the background. */
export function durableNode(candidates = DURABLE_NODES) {
  const checked = [];
  for (const path of candidates) {
    const version = probe(path, ["--version"])?.trim();
    if (Number(/^v(\d+)\./.exec(version)?.[1]) >= MIN_NODE_MAJOR) return path;
    checked.push(`${path} (${version || "missing or does not run"})`);
  }
  throw new Error(
    `The background run needs Node ${MIN_NODE_MAJOR} or newer at a lasting path. Checked:\n  ${checked.join("\n  ")}\nInstall one with \`brew install node\`, or \`fnm install ${MIN_NODE_MAJOR} && fnm default ${MIN_NODE_MAJOR}\`. Then run this again.`,
  );
}

function renderPlist({ label, args, env = [], triggers, stdout, stderr }) {
  const node = durableNode();
  const envXml = [["PATH", TOOL_PATH], ...env].map(([key, value]) => `<key>${escape(key)}</key>${string(value)}`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key>
  <array>${[node, join(REPO, "bin/comb"), ...args].map(string).join("")}</array>
  <key>EnvironmentVariables</key>
  <dict>${envXml}</dict>
  ${triggers}
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key>${string(stdout)}
  <key>StandardErrorPath</key>${string(stderr)}
</dict>
</plist>
`;
}

export function agentPlist() {
  const log = join(LOGS, "agent.log");
  const env = [];
  if (process.env.T3_COMB_SOURCE) env.push(["T3_COMB_SOURCE", SOURCE]);
  if (process.env.T3_COMB_APP) env.push(["T3_COMB_APP", APP]);
  return renderPlist({
    label: AGENT_LABEL,
    args: ["watch-run"],
    env,
    triggers: `<key>WatchPaths</key>
  <array>${string(INFO_PLIST)}</array>
  <key>StartInterval</key><integer>1800</integer>`,
    stdout: log,
    stderr: log,
  });
}

/** A line each minute would grow the log forever, so only failures are kept. */
export const inboxAgentPlist = () =>
  renderPlist({
    label: INBOX_AGENT_LABEL,
    args: ["github-inbox"],
    env: Object.entries(GH_PATHS),
    triggers: "<key>StartInterval</key><integer>60</integer>",
    stdout: "/dev/null",
    stderr: join(LOGS, "github-inbox.log"),
  });

/** Like the inbox agent, it logs only failures. */
export const profileAgentPlist = () =>
  renderPlist({
    label: PROFILE_AGENT_LABEL,
    args: ["github-profile"],
    env: Object.entries(GH_PATHS),
    triggers: "<key>StartInterval</key><integer>900</integer>",
    stdout: "/dev/null",
    stderr: join(LOGS, "github-profile.log"),
  });

export const readJob = (label) => probe("/bin/launchctl", ["print", `${DOMAIN}/${label}`]);

/** T3_COMB_HOME does not move the plist or the launchd label, so a trial run would change the real agent. */
function refuseInTrial() {
  if (IS_TRIAL) throw new Error("Cannot modify the launchd agent while T3_COMB_HOME is set.");
}

function uninstall(label, path) {
  refuseInTrial();
  if (readJob(label) !== null) capture("unload agent", "/bin/launchctl", ["bootout", `${DOMAIN}/${label}`]);
  rmSync(path, { force: true });
}

function install(label, path, render) {
  refuseInTrial();
  const plist = render();
  uninstall(label, path);
  // launchd does not create the folder for its log file.
  mkdirSync(LOGS, { recursive: true });
  writeFile(path, plist);
  capture("load agent", "/bin/launchctl", ["bootstrap", DOMAIN, path]);
}

export const installAgent = () => install(AGENT_LABEL, PLIST, agentPlist);
export const uninstallAgent = () => uninstall(AGENT_LABEL, PLIST);
export const installInboxAgent = () => install(INBOX_AGENT_LABEL, INBOX_PLIST, inboxAgentPlist);
export const uninstallInboxAgent = () => uninstall(INBOX_AGENT_LABEL, INBOX_PLIST);
export const installProfileAgent = () => install(PROFILE_AGENT_LABEL, PROFILE_PLIST, profileAgentPlist);
export const uninstallProfileAgent = () => uninstall(PROFILE_AGENT_LABEL, PROFILE_PLIST);
