/** Runs the real agent in a home of its own against the pretend model on this machine: no account, nobody dialled. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [kind = "claude", ask = "korean"] = process.argv.slice(2);
const home = mkdtempSync(join(tmpdir(), "question-home-"));
const work = join(home, "work");
for (const dir of [work, join(home, ".claude"), join(home, ".omo", "agent")]) mkdirSync(dir, { recursive: true });
const env: Record<string, string | undefined> = {
  ...process.env,
  HOME: home,
  USERPROFILE: home,
  DO_NOT_TRACK: "1",
  OMO_TELEMETRY_DISABLED: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};
let argv: string[];
if (kind === "claude") {
  const key = "sk-ant-api03-not-a-real-key-000000000000";
  const trusted = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, projectOnboardingSeenCount: 4 };
  writeFileSync(
    join(home, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      theme: "dark",
      numStartups: 9,
      customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
      projects: { [work]: trusted, [work.replaceAll("\\", "/")]: trusted },
    }),
  );
  Object.assign(env, { ANTHROPIC_BASE_URL: "http://127.0.0.1:19701", ANTHROPIC_API_KEY: key });
  argv = [process.env["CLAUDE_EXE"] ?? "claude", "--permission-mode", "default", "--model", "claude-opus-5-6"];
} else {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const pretend = {
    id: "pretend-1",
    name: "Pretend",
    reasoning: false,
    input: ["text"],
    contextWindow: 200000,
    maxTokens: 8000,
    cost,
  };
  const provider = {
    baseUrl: "http://127.0.0.1:19701",
    api: "anthropic-messages",
    apiKey: "not-a-real-key",
    models: [pretend],
  };
  writeFileSync(join(home, ".omo", "agent", "models.json"), JSON.stringify({ providers: { pretend: provider } }));
  argv = [process.env["OMO_EXE"] ?? "omo", "--model", "pretend/pretend-1"];
}
const child = Bun.spawn([...argv, `Do the task. case-${ask}`], {
  cwd: work,
  env,
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await child.exited);
