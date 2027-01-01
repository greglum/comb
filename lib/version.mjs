export const MIN_NODE_MAJOR = 24;

/** Why this Node cannot run Comb, or null when it can. */
export function nodeProblem(version = process.versions.node) {
  if (Number.parseInt(version, 10) >= MIN_NODE_MAJOR) return null;
  return `This is Node ${version}. Comb needs Node ${MIN_NODE_MAJOR} or newer. Install one with \`brew install node\`, or \`fnm install ${MIN_NODE_MAJOR} && fnm default ${MIN_NODE_MAJOR}\`, and open a new terminal.`;
}

const NIGHTLY = /^(\d+)\.(\d+)\.(\d+)-nightly\.(\d{8})\.(\d+)$/;

export function parseVersion(text) {
  const match = NIGHTLY.exec(text);
  return match ? match.slice(1).map(Number) : null;
}

export function compareVersions(a, b) {
  const [left, right] = [parseVersion(a), parseVersion(b)];
  if (!left || !right) throw new Error(`Not a nightly version: ${left ? b : a}`);
  const at = left.findIndex((part, index) => part !== right[index]);
  return at === -1 ? 0 : left[at] - right[at];
}

/** Newest nightly in the output of `git ls-remote --tags`, or null. */
export function newestVersion(lsRemote) {
  return (
    lsRemote
      .split("\n")
      .map((line) => line.split("refs/tags/v")[1]?.trim())
      .filter((version) => version && parseVersion(version))
      .sort(compareVersions)
      .at(-1) ?? null
  );
}
