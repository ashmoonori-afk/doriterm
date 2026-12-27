#!/usr/bin/env bun
/**
 * Throwaway, never merged: three rows of the v0.1.158 list on the packed, signed app.
 * Usage: bun rows.ts <killed|leftover|start> <rounds> <new app> <old app>. HC_BIN is the herdr-core.
 */
import type { Browser, Page } from "@playwright/test";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DESKTOP_TELEMETRY_FILE } from "../../src/main/telemetry.ts";
import { UPDATES_ENV } from "../../src/main/update-mode.ts";
import { attach } from "../perf/app-session.ts";
import { coreCall, type Core } from "../perf/core-rpc.ts";
import { cdpSocket, launchTiming, type RunningApp, startApp } from "../perf/launch-timing.ts";

const [row = "", count = "1", newApp = "", oldApp = ""] = process.argv.slice(2);
const ROUNDS = Number(count);
const MAC = process.platform === "darwin";
const WIN = process.platform === "win32";
const RELAY = "relay-doriface.omo.dev";
const hc = process.env["HC_BIN"] ?? "";
// Short: a socket path on macOS has at most 104 characters.
const root = mkdtempSync(join(WIN ? tmpdir() : "/tmp", "pk-"));
const started: ChildProcess[] = [];
const refused = new Map<string, number>();
mkdirSync("shots", { recursive: true });

const say = (kind: string, value: unknown): void => {
  const line = kind + " " + JSON.stringify(value);
  console.log(line);
  appendFileSync(join("shots", row + ".jsonl"), line + "\n");
};
const field = (value: unknown, name: string): unknown => Reflect.get(Object(value), name);
const sleep = (ms: number): Promise<void> => Bun.sleep(ms);
async function until(what: string, ms: number, holds: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + ms;
  // oxlint-disable-next-line no-await-in-loop -- asked again until it holds
  while (!(await holds())) {
    if (Date.now() > end) throw new Error("waited " + ms + " ms for " + what);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await sleep(50);
  }
}

/** The tests' own relay behind TLS, and a proxy that knows the way to it and to nothing else. */
async function startRelay(): Promise<number> {
  const conf = ["[req]", "prompt=no", "distinguished_name=n", "x509_extensions=e", "[n]", "CN=" + RELAY, "[e]"];
  writeFileSync(join(root, "c.conf"), [...conf, "subjectAltName=DNS:" + RELAY, ""].join("\n"));
  const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "c.conf"];
  execFileSync("openssl", [...args, "-keyout", "key.pem", "-out", "cert.pem"], { cwd: root, stdio: "ignore" });
  const edge = 29_400;
  const child = spawn(process.execPath, [join(import.meta.dirname, "edge.ts"), root, String(edge), "0", "0"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  started.push(child);
  await new Promise<void>((ready) => child.stdout.once("data", () => ready()));
  const proxy = createServer((near) => {
    near.on("error", () => near.destroy());
    near.once("data", (head: Buffer) => {
      const asked = /^CONNECT (\S+):\d+ /.exec(head.toString("latin1"))?.[1] ?? "plain http";
      if (asked !== RELAY) {
        refused.set(asked, (refused.get(asked) ?? 0) + 1);
        near.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const far = connect(edge, "127.0.0.1", () => {
        near.write("HTTP/1.1 200 OK\r\n\r\n");
        near.pipe(far).pipe(near);
      });
      far.on("error", () => near.destroy());
      near.on("close", () => far.destroy());
    });
  });
  await new Promise<void>((ready) => proxy.listen(0, "127.0.0.1", () => ready()));
  proxy.unref();
  return (proxy.address() as AddressInfo).port;
}

interface Build {
  readonly name: string;
  readonly exe: string;
  readonly args: readonly string[];
  readonly core: Core;
}

/** One build with a home, a profile, a host state and a core of its own; they last over its starts. */
function buildOf(name: string, app: string, proxy: number): Build {
  const dir = join(root, name);
  const home = join(dir, "h");
  const profile = join(dir, "p");
  for (const each of [home, profile, join(home, "Library", "Keychains"), join(home, "AppData")])
    mkdirSync(each, { recursive: true });
  writeFileSync(
    join(profile, DESKTOP_TELEMETRY_FILE),
    JSON.stringify({ consent: "declined", analyticsEnabled: false, crashReportingEnabled: false }),
  );
  writeFileSync(join(home, ".zshrc"), "PS1='$ '\nunsetopt PROMPT_SP\n");
  writeFileSync(join(home, ".bashrc"), "PS1='$ '\n");
  const base = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const line = "http://127.0.0.1:" + proxy;
  const env: Record<string, string> = {
    ...base,
    HOME: home,
    HC_BIN: hc,
    HC_SESSION: "pk-" + name,
    DORIFACE_HOST_STATE_DIR: join(dir, "s"),
    DORIFACE_RELAY_TRAFFIC: "test",
    DORIFACE_TELEMETRY_DISABLED: "1",
    HTTPS_PROXY: line,
    https_proxy: line,
    NODE_EXTRA_CA_CERTS: join(root, "cert.pem"),
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    [UPDATES_ENV]: "off",
  };
  if (process.platform === "linux") {
    const runtime = join(dir, "r");
    mkdirSync(runtime, { mode: 0o700 });
    Object.assign(env, { XDG_RUNTIME_DIR: runtime, XDG_STATE_HOME: join(home, ".local", "state") });
  }
  if (MAC)
    for (const args of [
      ["create-keychain", "-p", "", "login.keychain-db"],
      ["default-keychain", "-s", "login.keychain-db"],
      ["list-keychains", "-s", "login.keychain-db"],
      ["unlock-keychain", "-p", "", "login.keychain-db"],
      ["set-keychain-settings", "login.keychain-db"],
    ])
      execFileSync("security", args, { env, stdio: "inherit" });
  const folder = MAC ? resolve(app, "Doriterm.app", "Contents", "MacOS") : resolve(app);
  const exe = readdirSync(folder).find((each) => /^doriterm(?:\.exe)?$/i.test(each));
  if (exe === undefined) throw new Error("no app in " + folder);
  const args = ["--user-data-dir=" + profile, "--proxy-server=" + line, "--ignore-certificate-errors"];
  if (process.platform === "linux") args.push("--no-sandbox", "--disable-gpu");
  return { name, exe: join(folder, exe), args, core: { hc, session: env["HC_SESSION"] ?? "", env } };
}

const hcSays = (build: Build, args: readonly string[]): unknown =>
  JSON.parse(execFileSync(hc, [...args], { env: build.core.env, encoding: "utf8", timeout: 30_000 }));

interface Running {
  readonly app: RunningApp;
  readonly browser: Browser;
  readonly page: Page;
}
async function open(build: Build): Promise<Running> {
  const app = await startApp(build.exe, build.args, build.core.env);
  await launchTiming(app, /never/, true);
  const { browser, page } = await attach(app);
  return { app, browser, page };
}

/** Quits as the app's own Quit does it, and says what stayed. */
async function quit(app: RunningApp, browser?: Browser): Promise<string> {
  await browser?.close().catch(() => undefined);
  const cdp = await cdpSocket(app.browserWs).catch(() => undefined);
  void cdp?.send("Browser.close");
  const end = Date.now() + 20_000;
  // oxlint-disable-next-line no-await-in-loop -- until the process has gone
  while (app.child.exitCode === null && app.child.signalCode === null && Date.now() < end) await sleep(50);
  cdp?.close();
  const gone = app.child.exitCode !== null || app.child.signalCode !== null;
  if (!gone) app.child.kill("SIGKILL");
  await sleep(1_500);
  const hosts = WIN
    ? spawnSync("tasklist", ["/fi", "imagename eq doriface-host.exe", "/nh"], { encoding: "utf8" }).stdout
    : spawnSync("ps", ["-axo", "args="], { encoding: "utf8" }).stdout;
  const left = hosts
    .split("\n")
    .filter((each) => /doriface-host(?:\.exe)?\s/.test(each) && (WIN || each.includes(root))).length;
  return (gone ? "quit" : "HAD TO BE ENDED") + ", hosts left " + left;
}

const terminal = (page: Page) => page.locator("[data-focused='true'] [data-terminal]").first();

async function newTerminal(page: Page): Promise<string> {
  const button = page
    .getByRole("button", { name: "New tab" })
    .or(page.getByRole("button", { name: "New terminal" }))
    .first();
  await button.waitFor({ timeout: 60_000 });
  const menu = (await button.getAttribute("aria-haspopup")) === "menu";
  await button.click();
  if (menu) await page.getByRole("menuitem", { name: /^Terminal/ }).click();
  await terminal(page).getByRole("textbox").focus({ timeout: 60_000 });
  return prompt(page);
}
async function prompt(page: Page): Promise<string> {
  await until("a prompt", 60_000, async () =>
    /[>$%#]\s*$/.test((await terminal(page).locator(".term-row").allTextContents()).join("\n").trimEnd()),
  );
  return (await terminal(page).getAttribute("data-terminal")) ?? "";
}

/** The first start of a build: this computer's own host, one terminal, and the mesh it takes the app into. */
async function firstRun(build: Build): Promise<Running> {
  execFileSync(hc, ["server", "start"], { env: build.core.env, stdio: "ignore", timeout: 60_000 });
  say("STARTING", build.name);
  const running = await open(build);
  const { page } = running;
  const use = page.getByRole("button", { name: "Use this computer", includeHidden: true });
  await use
    .or(page.getByRole("button", { name: "New terminal", includeHidden: true }))
    .or(page.getByRole("button", { name: "New tab", includeHidden: true }))
    .first()
    .waitFor({ timeout: 90_000 });
  if (await use.isVisible()) await use.click();
  await newTerminal(page);
  let mesh = "not in a mesh";
  await until("the host's mesh", 45_000, () => {
    const value = field(coreCall(build.core, "doc.get", { name: "doriface-mesh" }), "value");
    if (typeof field(value, "self") !== "string") return false;
    mesh = "in a mesh, status " + Object.keys(Object(value)).join(",");
    return true;
  }).catch(() => undefined);
  const version = await page.evaluate(async () => (await fetch("/build.json")).text()).catch(() => "says none");
  say("BUILD", { build: build.name, page: version.replaceAll(/[\s"{}]/g, "").slice(0, 160), mesh });
  return running;
}
const screenTail = async (page: Page): Promise<string> =>
  (
    await page
      .locator("body")
      .innerText()
      .catch(() => "the page is gone")
  )
    .replaceAll(/\s+/g, " ")
    .slice(0, 400);

// ---------------------------------------------------------------- row 1
const LINE = "[data-ended-notice]";

/** Writes down, every 250 ms in the page, what the line says. */
const watchLine = (page: Page): Promise<void> =>
  page.evaluate((selector) => {
    const seen: { at: number; text: string | null }[] = [];
    const from = performance.now();
    clearInterval(Number(Reflect.get(window, "__lineTimer") ?? 0));
    const look = (): void => {
      const text = document.querySelector(selector)?.textContent ?? null;
      seen.push({ at: Math.round(performance.now() - from), text });
    };
    Object.assign(window, { __line: seen, __lineTimer: setInterval(look, 250) });
  }, LINE);
const lineSeen = (page: Page): Promise<{ at: number; text: string | null }[]> =>
  page.evaluate(() => Reflect.get(window, "__line") as { at: number; text: string | null }[]);

const commandOf = (pid: number): string =>
  execFileSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).trim();
const parentOf = (pid: number): number =>
  Number(execFileSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).trim());

async function killRound(build: Build, page: Page, kind: "shell" | "holder" | "exit", name: string, forMs: number) {
  const address = await newTerminal(page);
  execFileSync(hc, ["label", address, "herdr.name=" + name], { env: build.core.env, stdio: "ignore" });
  await page.keyboard.type("echo hi-" + name);
  await page.keyboard.press("Enter");
  await until("the shell's answer", 20_000, async () =>
    (await terminal(page).locator(".term-row").allTextContents()).some((each) => each.trim() === "hi-" + name),
  );
  const shell = Number(field(hcSays(build, ["get", address, "--json"]), "pid"));
  const holder = Number(field(field(hcSays(build, ["server", "status", "--json"]), "holder"), "pid"));
  if (!(shell > 1) || !(holder > 1)) throw new Error("no pids: shell " + shell + ", holder " + holder);
  const [shellIs, holderIs] = [commandOf(shell), commandOf(holder)];
  // Only this run's own: the shell hangs under the holder that this run's core names.
  if (parentOf(shell) !== holder)
    throw new Error("the shell's parent is " + parentOf(shell) + ", not the holder " + holder);
  await watchLine(page);
  if (kind === "exit") {
    await page.keyboard.type("exit");
    await page.keyboard.press("Enter");
  } else process.kill(kind === "shell" ? shell : holder, "SIGKILL");
  await sleep(forMs);
  const seen = await lineSeen(page);
  const shown = seen.filter(({ text }) => text !== null);
  const first = shown[0]?.at ?? null;
  const gaps = first === null ? 0 : seen.filter(({ at, text }) => at > first && text === null).length;
  const words = [...new Set(shown.map(({ text }) => text))];
  const paneLeft = await page.locator('[data-terminal="' + address + '"]').count();
  let dismissed = "nothing to dismiss";
  if (shown.length > 0) {
    await page.locator(LINE).getByRole("button", { name: "Dismiss" }).first().click({ timeout: 10_000 });
    await sleep(3_000);
    dismissed = (await page.locator(LINE).count()) === 0 ? "gone after Dismiss" : "STILL THERE after Dismiss";
  }
  const last = seen.at(-1);
  const right =
    kind === "exit"
      ? shown.length === 0 && paneLeft === 0
      : first !== null &&
        gaps === 0 &&
        (last?.at ?? 0) - first >= 60_000 &&
        last?.text?.includes(name) === true &&
        dismissed.startsWith("gone");
  return {
    passes: right,
    killed: kind === "exit" ? "exit typed" : kind === "shell" ? shellIs : holderIs,
    firstSeenMs: first,
    watchedMs: last?.at,
    missingAfterFirst: gaps,
    words,
    paneLeft,
    dismissed,
  };
}

async function killed(builds: readonly Build[]): Promise<void> {
  for (const build of builds) {
    const old = build.name === "old";
    // oxlint-disable-next-line no-await-in-loop -- one app at a time
    let running = await firstRun(build);
    for (let at = 1; at <= (old ? 1 : ROUNDS); at += 1)
      for (const kind of ["shell", "holder", "exit"] as const) {
        const name = kind + "-" + at;
        try {
          // oxlint-disable-next-line no-await-in-loop -- one after the other
          say("KILLED", {
            build: build.name,
            kind,
            at,
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            ...(await killRound(build, running.page, kind, name, kind === "exit" ? 15_000 : old ? 20_000 : 63_000)),
          });
        } catch (error) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          say("KILLED", {
            build: build.name,
            kind,
            at,
            notRun: String(error).slice(0, 400),
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            page: await screenTail(running.page),
          });
          // oxlint-disable-next-line no-await-in-loop -- a fresh app for the next round
          await quit(running.app, running.browser);
          // oxlint-disable-next-line no-await-in-loop -- as above
          running = await open(build);
        }
      }
    // oxlint-disable-next-line no-await-in-loop -- as above
    say("QUIT", { build: build.name, how: await quit(running.app, running.browser) });
  }
}

// ---------------------------------------------------------------- row 2
const ROUND_TRIP_MS = 60;
const WATCHED_MS = 2_000;

/** Every message from the host reaches the page 60 ms late, in order: the same code for both builds. */
async function delayed(page: Page): Promise<() => number> {
  let passed = 0;
  await page.routeWebSocket(/\/v1\/hc/, (socket) => {
    const host = socket.connectToServer();
    socket.onMessage((message) => host.send(message));
    const queue: { at: number; message: string | Buffer }[] = [];
    let busy = false;
    const drain = (): void => {
      const next = queue[0];
      busy = next !== undefined;
      if (next === undefined) return;
      setTimeout(
        () => {
          queue.shift();
          passed += 1;
          socket.send(next.message);
          drain();
        },
        Math.max(0, next.at - Date.now()),
      );
    };
    host.onMessage((message) => {
      queue.push({ at: Date.now() + ROUND_TRIP_MS, message });
      if (!busy) drain();
    });
  });
  return () => passed;
}

interface Look {
  readonly frames: number;
  readonly longestFrameMs: number;
  readonly aheadBefore: number;
  readonly outputSeen: boolean;
  readonly left: readonly { readonly ms: number; readonly text: string }[];
  readonly prompt: string;
}
const watchFrames = (page: Page, wanted: string): Promise<Look> =>
  terminal(page).evaluate(
    (element, { source, forMs }) =>
      new Promise<Look>((done) => {
        const output = new RegExp(source);
        const address = element.getAttribute("data-terminal") ?? "";
        const text = (): string[] => {
          const screens = Reflect.get(window, "__dorifaceTerminalScreens") as Record<string, () => string> | undefined;
          const own = screens?.[address];
          const rows = [...element.querySelectorAll(".term-grid .term-row:not(.term-scrollback-row)")].map(
            (each) => each.textContent ?? "",
          );
          return [...rows, ...(typeof own === "function" ? String(own()).split("\n") : [])].map((each) =>
            each.trimEnd(),
          );
        };
        const left: { ms: number; text: string }[] = [];
        let [start, frames, longest, ahead, last] = [0, 0, 0, 0, performance.now()];
        const began = last;
        const frame = (now: number): void => {
          const drawn = [...element.querySelectorAll(".term-prediction-cell")].map((cell) => cell.textContent ?? "");
          if (start === 0) {
            ahead = Math.max(ahead, drawn.length);
            if (text().some((each) => output.test(each))) start = now;
          }
          if (start > 0) {
            frames += 1;
            longest = Math.max(longest, now - last);
            if (drawn.length > 0) left.push({ ms: Math.round(now - start), text: drawn.join("") });
          }
          last = now;
          if ((start > 0 && now - start >= forMs) || now - began > 15_000)
            return done({
              frames,
              longestFrameMs: Math.round(longest),
              aheadBefore: ahead,
              outputSeen: start > 0,
              left,
              prompt: text().findLast(Boolean) ?? "",
            });
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    { source: wanted, forMs: WATCHED_MS },
  );

async function leftover(builds: readonly Build[]): Promise<void> {
  const half = Math.ceil(ROUNDS / 2);
  const first = new Set<string>();
  for (const part of [0, 1])
    for (const build of builds) {
      // oxlint-disable-next-line no-await-in-loop -- one app at a time
      if (!first.has(build.name)) await firstRun(build).then(({ app, browser }) => quit(app, browser));
      first.add(build.name);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const { app, browser, page } = await open(build);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const passed = await delayed(page);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await page.addInitScript(() => Object.assign(window, { __dorifaceTerminalScreens: {} }));
      // oxlint-disable-next-line no-await-in-loop -- the page's connection then goes through the delay
      await page.reload();
      // oxlint-disable-next-line no-await-in-loop -- as above
      await terminal(page).getByRole("textbox").focus({ timeout: 60_000 });
      // oxlint-disable-next-line no-await-in-loop -- as above
      await prompt(page);
      for (let at = part * half + 1; at <= Math.min(ROUNDS, (part + 1) * half); at += 1) {
        const [command, wanted] =
          at % 2 === 1 ? ["clear; echo c=$((40+2))", "^c=42$"] : ["clear; echo b=$(stty size)", "^b=\\d+ \\d+$"];
        try {
          // oxlint-disable-next-line no-await-in-loop -- one round after the other
          await page.keyboard.type("clear; echo ready");
          // oxlint-disable-next-line no-await-in-loop -- as above
          await page.keyboard.press("Enter");
          // oxlint-disable-next-line no-await-in-loop -- as above
          await until("ready", 20_000, async () =>
            (await terminal(page).locator(".term-row").allTextContents()).some((each) => each.trim() === "ready"),
          );
          // oxlint-disable-next-line no-await-in-loop -- as above
          await sleep(1_200);
          const look = watchFrames(page, wanted ?? "");
          const typing = Date.now();
          // oxlint-disable-next-line no-await-in-loop -- as above
          await page.keyboard.type(command ?? "");
          // oxlint-disable-next-line no-await-in-loop -- as above
          await page.keyboard.press("Enter");
          const typedMs = Date.now() - typing;
          // oxlint-disable-next-line no-await-in-loop -- as above
          const { left, ...seen } = await look;
          say("LEFTOVER", {
            build: build.name,
            at,
            command,
            typedMs,
            ...seen,
            framesWithLetters: left.length,
            lastMs: left.at(-1)?.ms ?? null,
            letters: [...new Set(left.map(({ text }) => text))].slice(0, 3),
            late: passed() > 0,
          });
        } catch (error) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          say("LEFTOVER", {
            build: build.name,
            at,
            command,
            notRun: String(error).slice(0, 400),
            // oxlint-disable-next-line no-await-in-loop -- one after the other
            page: await screenTail(page),
          });
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      say("QUIT", { build: build.name, how: await quit(app, browser) });
    }
}

// ---------------------------------------------------------------- row 3
const START_STATE =
  "JSON.stringify((() => { const screens = (window.__dorifaceTerminalScreens ??= {}); const t = document.querySelector(\"[data-focused='true'] [data-terminal]\") ?? document.querySelector('[data-terminal]'); const s = screens[t?.getAttribute('data-terminal') ?? '']; const screen = typeof s === 'function' ? String(s()).trimEnd() : ''; const rows = Array.from(t?.querySelectorAll('.term-row') ?? [], (r) => r.textContent ?? '').join('\\n').trimEnd(); return { origin: performance.timeOrigin, now: performance.now(), root: document.querySelector('#root > *') !== null, terminal: t !== null, keys: t !== null && t.contains(document.activeElement) && document.activeElement !== document.body, last: (screen || rows).split('\\n').at(-1) ?? '', predicted: document.querySelectorAll('.term-prediction-cell').length }; })())";
interface StartState {
  readonly origin: number;
  readonly now: number;
  readonly root: boolean;
  readonly terminal: boolean;
  readonly keys: boolean;
  readonly last: string;
}

async function pageSocket(port: number): Promise<string> {
  for (const end = Date.now() + 90_000; Date.now() < end;) {
    // oxlint-disable-next-line no-await-in-loop -- the page appears on its own
    const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then(
      (answer) => answer.json() as Promise<{ type: string; url: string; webSocketDebuggerUrl?: string }[]>,
      () => [],
    );
    const url = targets.find((each) => each.type === "page" && each.url.startsWith("app://"))?.webSocketDebuggerUrl;
    if (url !== undefined) return url;
    // oxlint-disable-next-line no-await-in-loop -- as above
    await sleep(10);
  }
  throw new Error("no page");
}

async function timeStart(build: Build) {
  const app = await startApp(build.exe, build.args, build.core.env);
  const cdp = await cdpSocket(await pageSocket(app.port));
  const at: Record<string, number | null> = {
    page: null,
    root: null,
    terminal: null,
    keys: null,
    prompt: null,
    echo: null,
  };
  let sent = 0;
  let sentAt = 0;
  let last = "";
  try {
    for (const end = Date.now() + 60_000; Date.now() < end && at["echo"] === null;) {
      // oxlint-disable-next-line no-await-in-loop -- each read is a moment of the page
      const reply = await cdp.send("Runtime.evaluate", { expression: START_STATE, returnByValue: true });
      const value = field(field(field(reply, "result"), "result"), "value");
      if (typeof value === "string") {
        const state = JSON.parse(value) as StartState;
        const now = Math.round(state.origin + state.now - app.startedAt);
        last = state.last;
        at["page"] ??= Math.round(state.origin - app.startedAt);
        if (state.root) at["root"] ??= now;
        if (state.terminal) at["terminal"] ??= now;
        if (state.keys) at["keys"] ??= now;
        if (/[>$]\s*$/.test(state.last)) at["prompt"] ??= now;
        if (sent > 0 && /[>$]\s*q+$/.test(state.last)) at["echo"] ??= now;
        // As a person who types as soon as the cursor is there: one letter, and another when none has shown for a second.
        if (state.keys && at["echo"] === null && Date.now() - sentAt > 1_000) {
          sent += 1;
          sentAt = Date.now();
          const key = { key: "q", code: "KeyQ", windowsVirtualKeyCode: 81 };
          // oxlint-disable-next-line no-await-in-loop -- as above
          await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: "q", unmodifiedText: "q", ...key });
          // oxlint-disable-next-line no-await-in-loop -- as above
          await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      await sleep(10);
    }
    // The line is empty again for the next start.
    for (let back = 0; back < sent + 1; back += 1)
      for (const type of ["rawKeyDown", "keyUp"])
        // oxlint-disable-next-line no-await-in-loop -- in order
        await cdp.send("Input.dispatchKeyEvent", {
          type,
          key: "Backspace",
          code: "Backspace",
          windowsVirtualKeyCode: 8,
        });
    await sleep(700);
  } finally {
    cdp.close();
  }
  return { host: app.hostReadyMs(), ...at, keysSent: sent, lastLine: last.slice(-60), how: await quit(app) };
}

async function starts(builds: readonly Build[]): Promise<void> {
  for (const build of builds) {
    // oxlint-disable-next-line no-await-in-loop -- one app at a time
    const { app, browser } = await firstRun(build);
    // oxlint-disable-next-line no-await-in-loop -- as above
    say("QUIT", { build: build.name, how: await quit(app, browser) });
  }
  for (let at = 1; at <= ROUNDS; at += 1)
    for (const build of at % 2 === 1 ? builds : builds.toReversed())
      try {
        // oxlint-disable-next-line no-await-in-loop -- as above
        say("START", { build: build.name, at, ...(await timeStart(build)) });
      } catch (error) {
        say("START", { build: build.name, at, notRun: String(error).slice(0, 400) });
      }
}

let code = 0;
const builds: Build[] = [];
try {
  const proxy = await startRelay();
  for (const [name, app] of [
    ["old", oldApp],
    ["new", newApp],
  ] as const)
    builds.push(buildOf(name, app, proxy));
  await ({ killed, leftover, start: starts }[row] ?? (() => Promise.reject(new Error("which row?"))))(builds);
  say("REFUSED", Object.fromEntries(refused));
} catch (error) {
  say("FAULT", String(error instanceof Error ? error.stack : error).slice(0, 1_500));
  code = 1;
} finally {
  for (const { core } of builds)
    try {
      coreCall(core, "server.stop", {});
    } catch {
      // Already gone.
    }
  for (const child of started) child.kill();
}
process.exit(code);
