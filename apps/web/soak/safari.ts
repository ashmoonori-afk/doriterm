// Drops text on a terminal and copies by a drag in the real Safari, driven through safaridriver (QA of #5500, not for merging).
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const PORT = 4444;
const ORIGIN = "http://127.0.0.1:4173";
const say = (line: string): void => console.log(`QA5500 real Safari on macOS: ${line}`);
const KEY = "element-6066-11e4-a52e-4f735466cecf";
type El = Record<string, string>;
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const paste = (): string => spawnSync("pbpaste", { encoding: "utf8" }).stdout;
const copy = (text: string): void => void spawnSync("pbcopy", { input: text });

let session = "";
async function wd<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const answer = await fetch(`http://127.0.0.1:${PORT}${session === "" ? "" : `/session/${session}`}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const { value } = (await answer.json()) as { value: T & { error?: string; message?: string } };
  if (!answer.ok)
    throw new Error(`${method} ${path.slice(0, 40)}: ${value?.error} ${String(value?.message).slice(0, 200)}`);
  return value;
}
const run = <T = unknown>(script: string, ...args: unknown[]): Promise<T> =>
  wd<T>("POST", "/execute/sync", { script, args });
async function until<T>(what: string, look: () => Promise<T | undefined | null | false>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  let last = "";
  while (Date.now() < end) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one look after the other
      const found = await look();
      if (found !== undefined && found !== null && found !== false) return found;
    } catch (error) {
      last = String(error);
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await pause(300);
  }
  const screen = await run<string>("return document.body.innerText.slice(-900)").catch(() => "");
  throw new Error(`${what} did not come. ${last}\n${screen}`);
}
/** The first shown element of a role with this name, by its label or its text. */
const named = (roles: string, name: string): Promise<El> =>
  until(`${roles} ${name}`, () =>
    run<El | null>(
      `const [sel, name] = arguments; return [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0 && ((e.getAttribute("aria-label") ?? "") === name || e.textContent.trim() === name || (name.endsWith("*") && e.textContent.trim().startsWith(name.slice(0, -1))))) ?? null`,
      roles,
      name,
    ),
  );
const click = (element: El): Promise<void> => wd<void>("POST", `/element/${element[KEY]}/click`, {});
const pointer = (actions: unknown[]) => ({
  type: "pointer",
  id: "mouse",
  parameters: { pointerType: "mouse" },
  actions,
});
const move = (x: number, y: number, duration = 60) => ({
  type: "pointerMove",
  duration,
  x: Math.round(x),
  y: Math.round(y),
  origin: "viewport",
});
const down = { type: "pointerDown", button: 0 };
const up = { type: "pointerUp", button: 0 };
const act = (...actions: unknown[]) => wd("POST", "/actions", { actions });
async function type(text: string): Promise<void> {
  await act({
    type: "key",
    id: "keys",
    actions: [...text].flatMap((value) => [
      { type: "keyDown", value },
      { type: "keyUp", value },
    ]),
  });
}
const ENTER = "\uE007";
const SHIFT = "\uE008";
const screen = (): Promise<string> =>
  run<string>('return [...document.querySelectorAll("[data-terminal]")].at(-1)?.textContent ?? ""');
const focus = (): Promise<void> =>
  run<void>('[...document.querySelectorAll("[data-terminal]")].at(-1).querySelector("textarea").focus()');
const shows = (wanted: RegExp | string, ms = 30_000) =>
  until(
    `${String(wanted)} on the terminal`,
    async () => (typeof wanted === "string" ? (await screen()).includes(wanted) : wanted.test(await screen())),
    ms,
  );

async function drop(text: string): Promise<void> {
  const [from, to] = await run<[[number, number], [number, number]]>(
    `document.querySelector("#drag-source")?.remove(); const s = document.createElement("div"); s.id = "drag-source"; s.draggable = true; s.textContent = "drag me";
     s.style.cssText = "position:fixed;left:0;bottom:0;z-index:9999;padding:8px;background:#fff;color:#000;-webkit-user-drag:element"; const text = arguments[0];
     window.seen = []; for (const t of ["dragstart","dragover","drop","dragend"]) window.addEventListener(t, (e) => { if (window.seen.at(-1) !== t) window.seen.push(t); }, true);
     s.addEventListener("dragstart", (e) => e.dataTransfer.setData("text/plain", text)); document.body.append(s);
     const a = s.getBoundingClientRect(), b = [...document.querySelectorAll("[data-terminal]")].at(-1).getBoundingClientRect(); return [[a.x + 12, a.y + 12], [b.x + b.width / 2, b.y + b.height / 2]]`,
    text,
  );
  await act(
    pointer([
      move(from[0], from[1], 0),
      down,
      { type: "pause", duration: 300 },
      move(from[0] + 25, from[1] - 25, 200),
      move(to[0], to[1], 500),
      move(to[0] + 5, to[1], 200),
      { type: "pause", duration: 300 },
      up,
    ]),
  );
}

/** Notes in the page whether it is shown, how long its timers stood still, and what its connection did. */
const watchPage = (): Promise<void> =>
  run<void>(`const w = (window.qa = { gap: 0, hidden: 0, notes: [] }); let last = Date.now();
    setInterval(() => { const now = Date.now(); if (now - last > w.gap) w.gap = now - last; if (now - last > 3000) w.notes.push("timers stood still for " + (now - last) + " ms"); last = now; if (document.visibilityState !== "visible") w.hidden += 1; }, 200);
    new MutationObserver(() => { const t = document.body.innerText; for (const s of ["Not sent", "Reconnecting", "away for more than", "Connection lost"]) if (t.includes(s) && w.notes.at(-1) !== s) w.notes.push(s); }).observe(document.body, { childList: true, subtree: true, characterData: true });`);
async function tellPage(when: string): Promise<void> {
  const state = await run<string>(
    'const w = window.qa; return document.visibilityState + ", focus " + document.hasFocus() + ", longest pause of a timer " + w.gap + " ms, hidden ticks " + w.hidden + ", " + (w.notes.slice(0, 8).join(" | ") || "nothing noted") + ", in focus: " + (document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName)',
  );
  say(`${when}: ${state}`);
}
async function tryLine(line: string, answer: string): Promise<boolean> {
  await focus();
  await type(line + ENTER);
  return shows(answer, 15_000).then(
    () => true,
    () => false,
  );
}

const step = async (name: string, work: () => Promise<void>): Promise<boolean> => {
  try {
    await work();
    say(`PASS ${name}`);
    return true;
  } catch (error) {
    say(`NOT SHOWN ${name}: ${String(error).replaceAll("\n", " | ").slice(0, 700)}`);
    return false;
  }
};

const link = readFileSync(process.env["SOAK_LINK_FILE"] ?? "", "utf8").trim();
const made = await wd<{ sessionId: string; capabilities: { browserVersion: string } }>("POST", "/session", {
  capabilities: { alwaysMatch: { browserName: "safari" } },
});
session = made.sessionId;
say(
  `version ${made.capabilities.browserVersion}, macOS ${spawnSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).stdout.trim()}`,
);
let good = true;
try {
  await wd("POST", "/window/rect", { width: 1440, height: 900 });
  await wd("POST", "/url", { url: `${ORIGIN}/pair${new URL(link).hash}` });
  await run('localStorage.setItem("doriface.relayTraffic", "test")');
  await click(await named("button", "Decline all"));
  await click(await named("button", "They match"));
  await click(await named("a,button", "Open terminals"));
  await click(await named("button", "New tab"));
  await click(await named('[role="menuitem"]', "Terminal*"));
  await until("a terminal", () => run('return document.querySelector("[data-terminal] textarea") !== null'), 120_000);
  await watchPage();
  await pause(4_000);
  await tellPage("before typing");
  for (let round = 1; ; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one try after the other
    const ready = await tryLine("echo ready-$((1+1))", "ready-2");
    // oxlint-disable-next-line no-await-in-loop -- as above
    await tellPage(`try ${round}: ${ready ? "answered" : "no answer"}`);
    if (ready) break;
    if (round === 4) throw new Error("the terminal never answered");
    // oxlint-disable-next-line no-await-in-loop -- as above
    await type("\uE038");
    // oxlint-disable-next-line no-await-in-loop -- as above
    await pause(1_500);
  }
  say("paired, and the terminal answers");

  good =
    (await step("one dropped line is pasted and runs only on Enter", async () => {
      await focus();
      await type("echo ");
      await drop("dropped-$((6*7))");
      say(`events of the drag: ${(await run<string[]>("return window.seen")).join(" ")}`);
      await shows("echo dropped-$((6*7))");
      if ((await screen()).includes("dropped-42")) throw new Error("it ran by itself");
      await focus();
      await type(ENTER);
      await shows("dropped-42");
    })) && good;
  await focus();
  await type("\uE009c\uE000");
  await act({
    type: "key",
    id: "keys",
    actions: [
      { type: "keyDown", value: "\uE009" },
      { type: "keyDown", value: "c" },
      { type: "keyUp", value: "c" },
      { type: "keyUp", value: "\uE009" },
    ],
  });

  await type("clear; printf 'alpha %s gamma\\n' beta" + ENTER);
  await shows(/alpha beta gamma/);
  await click(await named("a", "Settings"));
  await click(await named("button", "Terminal"));
  await click(await named('[role="switch"]', "Copy on selection"));
  await click(await named("button", "Close settings"));
  const place = (): Promise<{ x: number; y: number; cell: number; left: number }> =>
    until("the printed row", () =>
      run(
        `const t = [...document.querySelectorAll("[data-terminal]")].at(-1); const r = [...t.querySelectorAll(".term-row")].find((e) => /^alpha beta gamma\\s*$/.test(e.textContent)); if (!r) return null; const b = r.getBoundingClientRect(); return { x: b.x, y: b.y + b.height / 2, cell: parseFloat(getComputedStyle(r).getPropertyValue("--term-cell-width")), left: t.getBoundingClientRect().x }`,
      ),
    );
  for (const shift of [true, false]) {
    good =
      // oxlint-disable-next-line no-await-in-loop -- one mouse: one drag after the other
      (await step(
        `a drag ${shift ? "with" : "without"} Shift let go left of the terminal is on the system clipboard`,
        async () => {
          copy("nothing");
          const at = await place();
          const drag = pointer([
            move(at.x + at.cell * 14.2, at.y, 0),
            down,
            move(at.x + at.cell * 5, at.y, 200),
            move(at.left - 20, at.y, 200),
            up,
          ]);
          if (shift) await act({ type: "key", id: "keys", actions: [{ type: "keyDown", value: SHIFT }] });
          await act(drag);
          if (shift) await act({ type: "key", id: "keys", actions: [{ type: "keyUp", value: SHIFT }] });
          const got = await until("a copy", async () => (paste() === "nothing" ? false : paste()), 6_000);
          if (got !== "alpha beta gam") throw new Error(`the clipboard holds ${JSON.stringify(got)}`);
        },
      )) && good;
  }
} finally {
  await wd("DELETE", "").catch(() => undefined);
}
process.exit(good ? 0 : 1);
