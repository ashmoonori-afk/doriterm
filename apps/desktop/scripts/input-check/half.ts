/* oxlint-disable no-await-in-loop -- one try after another */
/** A half line, a break or none, Ctrl+C and a new command, in the packed app's own shell: judged by what ran (#5328). */
import { DEFAULT_RELAY_URL } from "@doriface/crypto";
import { join } from "node:path";
import { came, terminalOf, type } from "./cases.ts";
import { judge, text, unknownCommands } from "./judge.ts";
import { Budget } from "./line.ts";
import { shell } from "./own-terminal.ts";
import { open } from "./places.ts";

const env = (name: string, or: string): string => process.env[name] ?? or;
const TRIES = Number(env("TRIES", "20"));
const KIND = env("KIND", "none");
const HALFWAY = env("HALFWAY", "before");
const SHELL = env("SHELL_NAME", "powershell");
const BREAK_MS = Number(env("BREAK_S", "5")) * 1_000;
const BUTTON_MS = 45_000;
/** The published page and a throwaway host of the published app, over the hosted relay; else the app and its own host. */
const RELAY = env("PLACE", "app") === "relay";
const BREAKS = KIND === "closed" || KIND === "silent";

const opened = await open(
  RELAY ? "chromium" : "app-own-host",
  new Budget(new URL(DEFAULT_RELAY_URL).hostname, RELAY ? 9 : 100_000),
  { host: env("HOST", ""), app: env("APP", "") },
  String(process.pid),
);
const { page, fault, folder, links } = opened;
const held = page.locator("[data-held-input]:visible");
const typeOn = held.getByRole("button", { name: "Type on", exact: true });
const clearFirst = held.getByRole("button", { name: /Send Ctrl\+C, then type on/ });
const enter = (): Promise<void> => page.keyboard.press("Enter");
const path = (name: string): string => join(folder, name).replaceAll("\\", "/");
const rows = async (): Promise<string[]> =>
  (await terminalOf(page).locator(".term-row").allTextContents()).map((row) => row.trimEnd()).filter(Boolean);
const count = (into: Record<string, number>, key: string): void => {
  into[key] = (into[key] ?? 0) + 1;
};

/** Until a command of its own runs: the line is empty, nothing is held, "echo x > file" works. */
async function ready(tag: string): Promise<void> {
  for (let n = 0; n < 25; n += 1) {
    if (await held.count()) await typeOn.click({ timeout: 3_000 }).catch(() => undefined);
    await terminalOf(page)
      .getByRole("textbox")
      .focus({ timeout: 10_000 })
      .catch(() => undefined);
    await page.keyboard.press("Control+c");
    await Bun.sleep(700);
    const file = path("ok-" + tag + "-" + n);
    await type(page, "echo ok > " + file, 8);
    await enter();
    if (await came("the prompt", 3_000, () => text(file).trim() === "ok")) return void (await Bun.sleep(1_200));
  }
  throw new Error("the prompt did not come back at " + tag);
}

/** The shell's own words for what it is, so that no row is counted under another shell's name. */
async function shellSays(): Promise<string> {
  await ready("shell");
  const file = path("shell-says");
  const [ask, wanted] =
    SHELL === "git-bash"
      ? ['echo "bash $BASH_VERSION $MSYSTEM"', /^bash \d/]
      : SHELL === "cmd"
        ? ["echo cmd %CMDEXTVERSION%", /^cmd \d/]
        : ['echo "PowerShell $($PSVersionTable.PSVersion)"', SHELL === "ps51" ? /^PowerShell 5\.1/ : /^PowerShell 7/];
  await type(page, ask + " > " + file, 8);
  await enter();
  await came("the shell's version", 10_000, () => text(file).trim() !== "");
  const said = text(file).trim();
  if (!wanted.test(said)) throw new Error("not the shell wanted: " + JSON.stringify(said));
  return said;
}

/** Waits until the command ran, was refused or brought an error, and then for what comes right behind it. */
async function settled(file: string, wanted: string, before: number, ms: number) {
  const look = async () => {
    const screen = (await rows()).join("");
    return judge(file, wanted, Math.max(0, unknownCommands(screen) - before), (await held.count()) > 0);
  };
  const deadline = Date.now() + ms;
  while ((await look()) === "NOTHING RAN, NOTHING SAID" && Date.now() < deadline) await Bun.sleep(250);
  await Bun.sleep(1_500);
  return look();
}

/** As the person goes on after a refusal: the notice's button and the command once more, at once; told again, once more. */
async function goOn(n: number): Promise<{ said: string; samples: unknown[]; waits: number[]; repeated: string[] }> {
  let which = "";
  const waits: number[] = [];
  const repeated: string[] = [];
  const samples: unknown[] = [];
  for (let press = 1; press <= 5; press += 1) {
    // Grey until the connection is back; it goes when the Ctrl+C that waited has cleared the line.
    const from = Date.now();
    const usable = await came(
      "the button can be pressed, or is gone",
      BUTTON_MS,
      async () => !(await clearFirst.isVisible()) || (await clearFirst.isEnabled({ timeout: 500 }).catch(() => false)),
    );
    const waited = Math.round((Date.now() - from) / 1_000);
    // C: Send Ctrl+C, then type on; T: only Type on was there; G: the first stayed grey for 45 s; -: the notice had gone.
    if (usable && (await clearFirst.isVisible())) {
      which += "C";
      await clearFirst.click({ timeout: 15_000 });
      await came("the notice goes", 12_000, async () => (await held.count()) === 0);
    } else if (await held.count()) {
      which += usable ? "T" : "G";
      await typeOn.click({ timeout: 15_000 });
    } else which += "-";
    waits.push(waited);
    const before = unknownCommands((await rows()).join(""));
    const file = path("again-" + n + "-" + press);
    await Bun.sleep(150);
    await type(page, "echo R" + n + "W >> " + file, 12);
    await enter();
    const how = await settled(file, "R" + n + "W", before, 30_000);
    if (how !== "refused and told") {
      if (!how.startsWith("right"))
        samples.push({ again: how, which, file: text(file), screen: (await rows()).slice(-12) });
      return { said: how + " [" + which + "]", samples, waits, repeated };
    }
    repeated.push((await held.count()) ? (await held.first().innerText()).split("\n").slice(0, 3).join(" / ") : "");
  }
  return { said: "told each time [" + which + "]", samples, waits, repeated };
}

async function attempt(n: number) {
  await ready("t" + n);
  const file = path("ran-" + n);
  const wanted = "N" + n + "W";
  if (KIND === "ping") {
    // A program that prints all the time stands where the half line would.
    await type(page, (process.platform === "win32" ? "ping -t " : "ping ") + "127.0.0.1", 15);
    await enter();
    await Bun.sleep(1_500 + Math.random() * 900);
  } else if (HALFWAY === "before") {
    await type(page, "echo HALF ", 30);
    await Bun.sleep(1_200);
  }
  const before = unknownCommands((await rows()).join(""));
  const sound = links().filter((link) => link.heardAt > 0 && link.closedAt === 0);
  const began = Date.now();
  if (KIND === "closed") fault.away();
  if (KIND === "silent") fault.pause?.();
  const from = Date.now();
  if (BREAKS) await Bun.sleep(1_000);
  if (HALFWAY === "into") await type(page, "echo HALF ", 30);
  await page.keyboard.press("Control+c");
  await Bun.sleep(30);
  await type(page, "echo " + wanted + " >> " + file, 12);
  await enter();
  const typedAfter = Date.now() - from;
  if (BREAKS) await Bun.sleep(Math.max(0, from + BREAK_MS - Date.now()));
  // Seen by the page itself, before the host goes on: the connection it was using has closed.
  const closes = sound.filter((link) => link.closedAt >= began).map((link) => link.closedAt - began);
  const reconnecting = await page
    .getByText(/Reconnecting/)
    .first()
    .isVisible();
  const ended = Date.now();
  if (BREAKS) fault.back();
  const how = await settled(file, wanted, before, 45_000);
  const tookMs = Date.now() - ended;
  const words = (await held.count()) ? (await held.first().innerText()).split("\n").slice(0, 3).join(" / ") : "";
  const samples: unknown[] = [];
  if (!how.startsWith("right") && how !== "refused and told")
    samples.push({ how, file: text(file), words, screen: (await rows()).slice(-12) });
  let again = "";
  let buttonWaits: readonly number[] = [];
  let repeated: readonly string[] = [];
  if (how === "refused and told") {
    const on = await goOn(n);
    again = on.said;
    buttonWaits = on.waits;
    repeated = on.repeated;
    samples.push(...on.samples);
    if (text(file) !== "") samples.push({ late: "THE REFUSED COMMAND RAN LATER", file: text(file) });
  }
  const back = links().find((link) => link.openedAt >= began && link.heardAt >= ended);
  return {
    how,
    again,
    buttonWaits,
    repeated,
    words,
    samples,
    counts: RELAY || KIND !== "closed" || closes.length > 0,
    proof: {
      system: KIND === "closed" ? fault.atCut?.() : "",
      soundBefore: sound.length,
      closedAfterMs: closes,
      reconnecting,
      typedAfter,
      // Finding the host's process comes first: the kill is done this long after the time the closes are counted from.
      brokenAfterMs: from - began,
      breakMs: ended - from,
      newLinkHeardMs: back === undefined ? null : back.heardAt - ended,
      tookMs,
    },
  };
}

const seen: Record<string, number> = {};
const again: Record<string, number> = {};
let counted = 0;
let uncounted = 0;
let failed = "";
let says = "";
try {
  await shell(opened);
  says = await shellSays();
  console.log("SHELL", SHELL, says);
  for (let n = 0; counted < TRIES && uncounted < 5; n += 1) {
    const done = await attempt(n).catch((error: unknown) => String(error).split("\n")[0]?.slice(0, 300) ?? "");
    if (typeof done === "string") {
      uncounted += 1;
      console.log("TRY", n, "NOT COUNTED, it failed:", done, JSON.stringify((await rows().catch(() => [])).slice(-8)));
      fault.back();
      continue;
    }
    console.log("TRY", n, JSON.stringify(done));
    const refused = RELAY ? await opened.refusal() : undefined;
    if (refused !== undefined) throw new Error("THE RELAY REFUSED: " + refused);
    if (!done.counts) {
      uncounted += 1;
      continue;
    }
    counted += 1;
    count(seen, done.how);
    if (done.again !== "") count(again, done.again);
  }
} catch (error) {
  failed = String(error).split("\n")[0]?.slice(0, 300) ?? "";
  console.log("SCREEN", JSON.stringify((await rows().catch(() => [])).slice(-12)));
  fault.back();
}
console.log(
  "ROW " +
    JSON.stringify({
      build: env("BUILD", ""),
      shell: SHELL,
      says,
      kind: KIND,
      half: HALFWAY,
      counted,
      uncounted,
      seen,
      again,
      failed,
    }),
  opened.versions,
);
console.log("DIALS", opened.connections());
console.log("LEFT", await opened.end());
process.exit(counted === TRIES ? 0 : 1);
