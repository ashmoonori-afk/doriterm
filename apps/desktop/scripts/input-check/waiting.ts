/* oxlint-disable no-await-in-loop -- one line after another */
/** Lines typed in one burst while the page asks whether its connection still answers, in the packed app: do they arrive whole (#5837)? */
import { DEFAULT_RELAY_URL } from "@doriface/crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { terminalOf } from "./cases.ts";
import { text } from "./judge.ts";
import { Budget } from "./line.ts";
import { shell } from "./own-terminal.ts";
import { open } from "./places.ts";

const env = (name: string, or: string): string => process.env[name] ?? or;
const ROUNDS = Number(env("ROUNDS", "800"));
/** asked: while the page asks its connection. paused: while the host stands still, so that all of it is there as it goes on. */
const MODE = env("MODE", "asked");
const END = Date.now() + Number(env("MINUTES", "40")) * 60_000;
let done = 0;
/** What the host wrote to the core, one line a write: L<letters in it>, o for other input, x for any other frame. */
const written = (): string[] => text(join(tmpdir(), "qa-5837-writes")).split("\n").filter(Boolean);
const shapes: Record<string, number> = {};
const seenShapes: string[] = [];
const opened = await open(
  "app-own-host",
  new Budget(new URL(DEFAULT_RELAY_URL).hostname, 100_000),
  { host: "", app: env("APP", "") },
  String(process.pid),
);
const { page, folder } = opened;
const rows = async (): Promise<string[]> =>
  (await terminalOf(page).locator(".term-row").allTextContents()).map((row) => row.trimEnd()).filter(Boolean);
const odd: string[] = [];
let right = 0;
const sends: Record<string, number> = {};
await shell(opened);
await page.evaluate(() => {
  const { send } = WebSocket.prototype;
  Reflect.set(window, "__sent", 0);
  WebSocket.prototype.send = function (this: WebSocket, data: string) {
    Reflect.set(window, "__sent", Number(Reflect.get(window, "__sent")) + 1);
    send.call(this, data);
  };
});
await Bun.sleep(3_000);
for (let n = 0; n < ROUNDS && Date.now() < END; n += 1) {
  done += 1;
  const file = join(folder, "ran-" + n).replaceAll("\\", "/");
  await terminalOf(page).getByRole("textbox").focus({ timeout: 10_000 });
  const writes = written().length;
  if (MODE === "paused") opened.fault.pause?.();
  const before = await page.evaluate(
    ({ line, asked }) => {
      const at = document.activeElement;
      if (!(at instanceof HTMLTextAreaElement)) throw new Error("no terminal has the keyboard");
      const sent = Number(Reflect.get(window, "__sent"));
      // The page's own sign that it may have slept: it asks the connection, and what is typed meanwhile waits.
      if (asked) window.dispatchEvent(new Event("online"));
      for (const key of [...line, "Enter"])
        if (
          at.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })) &&
          key !== "Enter"
        ) {
          at.value = key;
          at.dispatchEvent(new InputEvent("input", { data: key, inputType: "insertText", bubbles: true }));
        }
      return sent;
    },
    { line: "echo N" + n + "W >> " + file, asked: MODE === "asked" },
  );
  if (MODE === "paused") {
    await Bun.sleep(250);
    opened.fault.back();
  }
  for (const until = Date.now() + 4_000; Date.now() < until && text(file).trim() === "";) await Bun.sleep(25);
  await Bun.sleep(150);
  const many = (await page.evaluate(() => Number(Reflect.get(window, "__sent")))) - before;
  const size = many <= 8 ? "8 or fewer" : "more";
  sends[size] = (sends[size] ?? 0) + 1;
  const now = written().slice(writes);
  const letterWrites = now.filter((each) => each.startsWith("L")).length;
  shapes[letterWrites] = (shapes[letterWrites] ?? 0) + 1;
  if (seenShapes.length < 12) seenShapes.push(now.join(" "));
  if (text(file).trim() === "N" + n + "W") right += 1;
  else {
    odd.push(
      n +
        " file " +
        JSON.stringify(text(file)) +
        " sends " +
        many +
        " screen " +
        JSON.stringify((await rows()).slice(-5).join(" | ").slice(-380)),
    );
    await page.keyboard.press("Control+c");
    await Bun.sleep(600);
  }
}
console.log(
  "WAITING " + JSON.stringify({ arm: env("ARM", ""), mode: MODE, rounds: done, right, other: odd.length, sends }),
);
for (const each of odd.slice(0, 12)) console.log("ODD " + each);
console.log("WRITES of letters per line: " + JSON.stringify(shapes));
for (const each of seenShapes) console.log("SHAPE " + each);
console.log("LEFT", await opened.end());
process.exit(0);
