import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { webScope } from "./web-e2e-scope.ts";

test("only a nonempty diff entirely outside the suite can skip", () => {
  expect(webScope([]).decision).toBe("run");
  const safe = [
    "docs/guide.md",
    "changes/unreleased/17.md",
    "specs/tla/model.ts",
    "apps/mobile/ios/view.swift",
    "apps/desktop/src/window.ts",
  ];
  expect(webScope(safe).decision).toBe("skip");
  for (const path of [
    "apps/web/e2e/example.ts",
    "apps/web/scripts/e2e.ts",
    "apps/host/src/host.ts",
    "apps/landing/src/index.ts",
    "skills/doriterm/SKILL.md",
    "extensions/doriterm-dsp/index.ts",
    "apps/desktop/package.json",
    "packages/policy/index.ts",
    "packages/client/package.json",
    "patches/fix.patch",
    "bun.lock",
    "package.json",
    ".github/core-pins.json",
    ".github/scripts/playwright-linux-deps.sh",
    ".github/scripts/web-e2e-scope.ts",
    ".github/workflows/ci.yml",
    "scripts/new.ts",
    "unknown",
    "docs/readme.md\napps/web/file.ts",
  ])
    expect(webScope([...safe, path])).toEqual({ decision: "run", path });
});

const workflow = Bun.YAML.parse(readFileSync(new URL("../workflows/ci.yml", import.meta.url), "utf8"));
const reporter = workflow.jobs["web-e2e"].steps[0].run;
function report(decision: string, shards: string, plan = "success", event = "pull_request") {
  return Bun.spawnSync(
    [
      "bash",
      "-ec",
      `GITHUB_STEP_SUMMARY=$(mktemp)
trap 'rm -f "$GITHUB_STEP_SUMMARY"' EXIT
(
${reporter}
)
cat "$GITHUB_STEP_SUMMARY"`,
    ],
    {
      env: {
        GITHUB_EVENT_NAME: event,
        GITHUB_OUTPUT: "/dev/null",
        PATH: process.env["PATH"],
        PLAN: plan,
        DECISION: decision,
        SHARDS: shards,
      },
    },
  );
}

test("only an explicit PR skip with skipped shards produces a green summary", () => {
  const skip = report("skip", "skipped");
  expect(skip.success).toBe(true);
  expect(skip.stdout.toString()).toContain("All changed paths");
  expect(report("run", "success").success).toBe(true);
  for (const [decision, shards, plan] of [
    ["", "success"],
    ["", "skipped"],
    ["run", "skipped"],
    ["skip", "failure"],
    ["skip", "success"],
    ["skip", "skipped", "failure"],
    ["run", "failure"],
  ] as const) {
    expect(report(decision, shards, plan).success).toBe(false);
  }
  for (const event of ["push", "merge_group", "schedule", "workflow_dispatch"]) {
    expect(report("skip", "skipped", "success", event).success).toBe(false);
    expect(report("", "success", "success", event).success).toBe(true);
  }
});
