import { appendFileSync } from "node:fs";

// test:e2e starts the host and hc. The web and host workspace dependencies together
// reach every package. The host bundles skills and extensions, Vite reads the desktop
// manifest, and landing-motion starts apps/landing. Keep these and all unknown paths
// in scope, including additions to the harness, patches and build configuration.
const unrelated = [
  /^(?:README|CONTRIBUTING|CHANGELOG|DESIGN|SECURITY)\.md$/,
  /^(?:docs|changes\/unreleased)\/.+\.md$/,
  /^(?:specs\/tla|tests\/ci)\//,
  /^apps\/(?:mobile\/(?:ios|android)|desktop\/src)\//,
  /^\.github\/workflows\/(?:react-doctor|auto-revert)\.yml$/,
  /^\.github\/scripts\/auto-revert(?:\.test)?\.ts$/,
];

export function webScope(paths: string[]) {
  const input = paths.find((path) => !unrelated.some((pattern) => pattern.test(path)));
  if (input !== undefined || !paths.length) return { decision: "run", path: input };
  return { decision: "skip", path: paths[0] };
}

if (import.meta.main) {
  // Compare the merge result to its first parent, including both sides of moves.
  const diff = Bun.spawnSync(["git", "diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"]);
  if (!diff.success) throw new Error("Cannot read the pull request merge diff");
  const paths = diff.stdout.toString().split("\0");
  if (paths.pop() !== "") throw new Error("Incomplete merge diff");
  const output = process.env["GITHUB_OUTPUT"];
  if (!output) throw new Error("Missing GITHUB_OUTPUT");
  appendFileSync(output, `decision=${webScope(paths).decision}\n`);
}
