/**
 * The question window in the packaged app on Windows: the real agents ask, the app's real window is resized, and after each
 * step the text on the page is held against the text the core has. Pictures are for eyes and leave the machine encrypted.
 */
import type { Page } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { appArgs, attach, labelState, quit } from "../perf/app-session.ts";
import { corePids } from "../perf/core-rpc.ts";
import { launchTiming, startApp } from "../perf/launch-timing.ts";
import { endProcesses } from "../perf/process-memory.ts";

const need = (name: string): string => {
  const value = process.env[name] ?? "";
  if (value === "") throw new Error(`${name} is not set`);
  return value;
};
const kind = need("KIND");
const out = need("OUT");
const rounds = Number(process.env["ROUNDS"] ?? "5");
const scale = Number(need("SCALE")) / 100;
mkdirSync(out, { recursive: true });
const label = labelState("q", need("APP"), mkdtempSync(join(tmpdir(), "question-")), need("HC_BIN"));
Object.assign(label.env, { DORITERM_UPDATES: "off", DORIFACE_RELAY_TRAFFIC: "test", DORIFACE_TELEMETRY_DISABLED: "1" });
const hc = (...args: string[]): string =>
  execFileSync(label.core.hc, args, { env: label.env, timeout: 30_000 }).toString();
/** One after the other: every step here changes the one window the next step looks at. */
const inTurn = <T,>(items: readonly T[], step: (item: T) => Promise<unknown>): Promise<unknown> =>
  items.reduce<Promise<unknown>>((before, item) => before.then(() => step(item)), Promise.resolve());
/** Asks again until `done` or the time is over; says which. */
const within = async (ms: number, done: () => boolean | Promise<boolean>): Promise<boolean> => {
  const end = Date.now() + ms;
  const again = async (): Promise<boolean> => {
    if (await done()) return true;
    if (Date.now() >= end) return false;
    await Bun.sleep(300);
    return again();
  };
  return again();
};
const until = async (what: string, ms: number, done: () => boolean | Promise<boolean>): Promise<void> => {
  if (!(await within(ms, done))) throw new Error(`waited ${ms} ms for ${what}`);
};
interface Got {
  readonly rows: number;
  readonly cols: number;
  readonly status?: { readonly state?: string };
}
const get = (address: string): Got => JSON.parse(hc("get", address, "--json"));
const NEEDLE: Record<string, string> = {
  korean: "어느 데이터베이스",
  perm: "rm -rf build",
  many: "질문 1",
  steps: "Which runtime",
};
const squeeze = (text: string): string => text.replaceAll(/[\s\u00a0]+/g, "");

async function look(page: Page, address: string, ask: string, id: string): Promise<void> {
  const core = (): string[] => {
    const lines = hc("read", address).replaceAll("\r", "").split("\n");
    return lines
      .slice(-(get(address).rows + 1))
      .map(squeeze)
      .filter((line) => line !== "");
  };
  const seen = () =>
    page.evaluate(
      ({ at, needle }) => {
        const term = document.querySelector(`[data-terminal="${at}"]`);
        if (term === null) return undefined;
        const strip =
          document.querySelector("[data-waiting-keys]") ?? document.querySelector("[data-approval] section");
        const pane = (term.closest("[data-terminal-pane]") ?? term).getBoundingClientRect();
        const bottom = Math.min(pane.bottom, strip?.getBoundingClientRect().top ?? 1e9);
        const rows = [...term.querySelectorAll(".term-row")].map((row) => ({
          text: row.textContent ?? "",
          box: row.getBoundingClientRect(),
        }));
        const wide = [...term.querySelectorAll(".term-row")].map((row) => row.scrollWidth - row.clientWidth);
        return {
          rows: rows.map((row) => row.text),
          questionSeen: rows.some(
            ({ text, box }) =>
              text.includes(needle) && box.top + box.height / 2 > pane.top && box.top + box.height / 2 < bottom,
          ),
          strip: strip === null ? "none" : strip.hasAttribute("data-waiting-keys") ? "keys" : "card",
          stripText: strip?.textContent?.slice(0, 120) ?? "",
          overflow: Math.max(0, ...wide),
          ratio: devicePixelRatio,
          view: [innerWidth, innerHeight],
          font: document.fonts.check('16px "JetBrains Mono Variable"'),
        };
      },
      { at: address, needle: NEEDLE[ask] ?? "" },
    );
  let page1 = await seen();
  let left: string[] = [];
  let missing: string[] = [];
  // Settled: the page holds exactly the rows the core holds, or 8 s passed and what differs is the finding.
  await within(8_000, async () => {
    page1 = await seen();
    const [theirs, ours] = [core(), (page1?.rows ?? []).map(squeeze).filter((line) => line !== "")];
    const all = new Set(hc("read", address).split("\n").map(squeeze));
    left = ours.filter((line) => !all.has(line));
    missing = theirs.filter((line) => !ours.includes(line));
    return page1 !== undefined && left.length === 0 && missing.length === 0;
  });
  const { rows, cols, status } = get(address);
  const heads = core().filter((line) =>
    /^(Ask·|Askuser·)|tonavigate·entertoselect|move.*select.*cancel/.test(line),
  ).length;
  const { rows: _rows, ...about } = page1 ?? { rows: [] };
  const line = {
    id,
    pty: [cols, rows],
    state: status?.state,
    heads,
    left: left.slice(0, 6),
    missing: missing.slice(0, 6),
    ...about,
  };
  appendFileSync(join(out, "log.jsonl"), `${JSON.stringify(line)}\n`);
  console.log(JSON.stringify(line));
  appendFileSync(join(out, "screens.txt"), `\n##### ${id} ${cols}x${rows}\n${hc("read", address)}`);
  await page.screenshot({ path: join(out, `${id.replaceAll(/[^\w.-]+/g, "_")}.png`) });
}

const model = spawn(process.execPath, [join(import.meta.dirname, "model.mts")], { stdio: "ignore" });
corePids(label.core);
const app = await startApp(label.exe, appArgs(label, scale, process.env["FORCE_SCALE"] === "1"), label.env);
await launchTiming(app, /never/, true);
const { browser, page } = await attach(app);
const mover = spawn(
  "powershell.exe",
  [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    join(import.meta.dirname, "window.ps1"),
    "-AppPid",
    String(app.child.pid),
  ],
  { stdio: ["pipe", "pipe", "inherit"] },
);
const answers = createInterface({ input: mover.stdout })[Symbol.asyncIterator]();
const said = async (): Promise<string> => String((await answers.next()).value);
let failed = 0;
try {
  if ((await said()) !== "ready") throw new Error("the app has no window to move");
  const move = async (words: string): Promise<string> => {
    mover.stdin.write(`${words}\n`);
    return said();
  };
  const [W, H] = [Math.min(1900, Math.round(1280 * scale)), Math.min(1040, Math.round(690 * scale))];
  const question = page.getByRole("alertdialog", { name: "Diagnostics and usage analytics" });
  await page.addLocatorHandler(question, (shown) => shown.getByRole("button", { name: "Decline all" }).click());
  await page.getByRole("button", { name: "Use this computer", includeHidden: true }).click({ timeout: 60_000 });
  await page.waitForTimeout(3_000);
  const agent = join(import.meta.dirname, "agent.mts");
  const names = need("ASKS").split(",");
  const plan = names.flatMap((ask) => Array.from({ length: rounds }, (_, index) => ({ ask, round: index + 1 })));
  await inTurn(plan, async ({ ask, round }) => {
    const id = [kind, ask, need("SCALE"), round].join("|");
    const step = (name: string): Promise<void> => look(page, address, ask, `${id}|${name}`);
    let address = "";
    try {
      console.log("window", await move(`${W} ${H}`));
      const started = ["run", "--bg", "--name", `q${round}${ask}`, "--label", "space=approval", "--"];
      address = String(JSON.parse(hc(...started, process.execPath, agent, kind, ask)).address);
      await until("the agent's question", 90_000, () => get(address).status?.state === "blocked");
      await page.goto(`app://doriface/?t=${encodeURIComponent(`local:${address}`)}`);
      const mine = page.locator(`[data-terminal="${address}"]`).first();
      const tab = page.getByText(/^(Claude Code|Running ask_.*)$/).first();
      await mine.or(tab).first().waitFor({ timeout: 40_000 });
      if (!(await mine.isVisible())) await tab.click();
      await mine.waitFor({ timeout: 20_000 });
      await page.waitForTimeout(2_500);
      await step("0-open");
      const narrower = [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1, 0];
      const shake = Array.from({ length: 6 }, () => narrower).flat();
      await inTurn(shake, (part) => move(`${Math.round(W - (W * 0.32 * part) / 8)} ${H}`));
      await step("1-shaken");
      const small = `${Math.round(W * 0.61)} ${Math.round(H * 0.63)}`;
      const ways = [
        { name: "jump-120", to: small, gap: 120 },
        { name: "jump-250", to: small, gap: 250 },
        { name: "jump-500", to: small, gap: 500 },
        { name: "maximise-restore", to: "max", gap: 250 },
      ];
      await inTurn(ways, async ({ name, to, gap }) => {
        const sizes: string[] = [];
        await inTurn([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], async (index) => {
          await move(index % 2 === 0 ? to : `${W} ${H}`);
          await Bun.sleep(gap);
          const { cols, rows } = get(address);
          sizes.push(`${cols}x${rows}`);
        });
        console.log("sizes", id, name, sizes.join(" "));
        await page.waitForTimeout(2_500);
        await step(`1-${name}`);
      });
      await move(`${Math.round(W * 0.68)} ${H}`);
      await page.waitForTimeout(2_500);
      await step("2-narrow");
      await move(`${W} ${Math.round(H * 0.62)}`);
      await page.waitForTimeout(2_500);
      await step("3-short");
      await move(`${W} ${H}`);
      await page.getByRole("button", { name: "Split down" }).first().click();
      await page.waitForTimeout(1_500);
      await step("4-split-down");
      await move("max");
      await page.waitForTimeout(2_500);
      await step("5-maximised");
    } catch (error) {
      failed += 1;
      console.log(`ODD ${id}: ${String(error).slice(0, 400)}`);
      if (address !== "") appendFileSync(join(out, "screens.txt"), `\n##### ODD ${id}\n${hc("read", address)}`);
      await page.screenshot({ path: join(out, `odd-${ask}-${round}.png`) }).catch(() => undefined);
    } finally {
      if (address !== "") hc("kill", address);
    }
  });
} finally {
  mover.kill();
  model.kill();
  const cores = corePids(label.core);
  await quit(app, browser, cores);
  endProcesses(cores);
}
console.log(`rounds that could not be finished: ${failed}`);
process.exit(failed === 0 ? 0 : 1);
