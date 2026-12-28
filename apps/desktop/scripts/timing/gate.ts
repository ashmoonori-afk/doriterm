#!/usr/bin/env bun
/**
 * Throwaway, never merged: the 120 recordings of #4754 on one Windows PC, five passes of the 24 that
 * whisper-recognition.ts picks, one at a time, at the speed they were spoken, with the number of threads the helper picks
 * for itself. The wait is the helper's own last "text_after_speech_ms", as in every measurement before; 2000 ms is within.
 *
 *   gate.exe [--passes 5] [--out results]        beside helper, model, recordings, sentences.tsv and files.json
 *   gate.exe --look                              only says what the PC is and does, in about 25 s
 *   bun gate.ts --pack <helper dir> <download dir> <package dir>      in CI: puts these together
 *
 * Exits 0 when every recording was within 2 s, 1 when one was not or did not run, 2 when the check could not start.
 */
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, totalmem, uptime } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const COUNT = 24;
const LIMIT_MS = 2_000;
const MODEL = "ggml-small-q8_0.bin";
const DETECTOR = "ggml-silero-v5.1.2.bin";

/** As whisper-recognition.ts counts them: letters and digits only. */
const characters = (text: string): string[] => [
  ...text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, ""),
];
function distance(from: readonly string[], to: readonly string[]): number {
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);
  from.forEach((letter, row) => {
    const current = [row + 1];
    to.forEach((other, column) => {
      const swapped = (previous[column] ?? 0) + (letter === other ? 0 : 1);
      current.push(Math.min(swapped, (previous[column + 1] ?? 0) + 1, (current[column] ?? 0) + 1));
    });
    previous = current;
  });
  return previous.at(-1) ?? 0;
}

interface Sentence {
  readonly name: string;
  readonly text: string;
}
/** The same 24 of the 62 sentences without Latin letters or digits. */
function chosenFrom(file: string): readonly Sentence[] {
  const plain = readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => {
      const [name = "", text = ""] = line.trimEnd().split("\t");
      return { name, text };
    })
    .filter(({ text }) => !/[0-9a-z]/i.test(text));
  const every = Math.floor(plain.length / COUNT);
  return plain.filter((_, index) => index % every === 0).slice(0, COUNT);
}
const sha256 = (path: string): string => new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");

function pack(helper: string, downloads: string, into: string): void {
  for (const each of ["helper", "model", "recordings"]) mkdirSync(join(into, each), { recursive: true });
  const programs = readdirSync(helper).filter((name) => name === "speech-whisper.exe" || name.endsWith(".dll"));
  for (const name of programs) cpSync(join(helper, name), join(into, "helper", name));
  for (const name of [MODEL, DETECTOR]) cpSync(join(downloads, name), join(into, "model", name));
  const sentences = join(import.meta.dir, "..", "whisper-sentences.tsv");
  cpSync(sentences, join(into, "sentences.tsv"));
  for (const { name } of chosenFrom(sentences)) cpSync(join(downloads, "test", name), join(into, "recordings", name));
  const files = ["helper", "model", "recordings"].flatMap((dir) =>
    readdirSync(join(into, dir)).map((name) => dir + "/" + name),
  );
  const sums = Object.fromEntries([...files, "sentences.tsv"].map((name) => [name, sha256(join(into, name))]));
  writeFileSync(join(into, "files.json"), JSON.stringify({ head: process.env["HEAD_MEASURED"], sums }, null, 1));
}

/** Milliseconds all logical cores have been busy, and all they have had. */
function clock(): { readonly busy: number; readonly all: number } {
  const times = cpus().map((core) => core.times);
  const all = times.reduce((sum, { user, nice, sys, idle, irq }) => sum + user + nice + sys + idle + irq, 0);
  return { busy: all - times.reduce((sum, { idle }) => sum + idle, 0), all };
}

const FACTS = [
  "$ErrorActionPreference='SilentlyContinue'",
  "$cpu=@(Get-CimInstance Win32_Processor)",
  "$os=Get-CimInstance Win32_OperatingSystem",
  "$pc=Get-CimInstance Win32_ComputerSystem",
  "$search=Get-CimInstance Win32_Service -Filter \"Name='WSearch'\"",
  "$defender=Get-MpComputerStatus",
  "$first=@{}; Get-Process | ForEach-Object { $first[$_.Id]=$_.CPU }",
  "Start-Sleep -Seconds 10",
  "$busy=Get-Process | Where-Object { $first.ContainsKey($_.Id) } | ForEach-Object { [pscustomobject]@{ name=$_.ProcessName; seconds=[math]::Round($_.CPU-$first[$_.Id],2) } } | Where-Object { $_.seconds -ge 0.1 } | Sort-Object seconds -Descending | Select-Object -First 8",
  "$ours=Get-Process | Where-Object { $_.ProcessName -match 'doriterm|doriface|herdr|^hc$|^bun$|^node$|chrome|electron|speech-whisper|Runner.Worker' } | Group-Object ProcessName | ForEach-Object { \"$($_.Count) $($_.Name)\" }",
  "[pscustomobject]@{ processor=($cpu.Name | Select-Object -Unique) -join '; '; sockets=$cpu.Count; physicalCores=($cpu | Measure-Object NumberOfCores -Sum).Sum; logicalCores=($cpu | Measure-Object NumberOfLogicalProcessors -Sum).Sum; windows=\"$($os.Caption) $($os.BuildNumber)\"; model=\"$($pc.Manufacturer) $($pc.Model)\"; searchService=$(if ($search) { \"$($search.State), start $($search.StartMode)\" } else { 'not installed' }); searchIndexer=@(Get-Process SearchIndexer).Count; defenderRealTime=[string]$defender.RealTimeProtectionEnabled; powerPlan=((powercfg /getactivescheme) -replace '^.*\\(|\\).*$','') ; busiest=@($busy); running=@($ours) } | ConvertTo-Json -Compress -Depth 4",
].join("\n");
interface Facts {
  readonly [name: string]: unknown;
  readonly physicalCores?: number;
}
/** What PowerShell said; words it cannot use must not stop the measurement. */
function factsIn(said: string): Facts {
  try {
    return JSON.parse(/^\{.*\}/m.exec(said)?.[0] ?? "") as Facts;
  } catch {
    return { facts: "POWERSHELL SAID NOTHING USABLE", said: said.slice(0, 500) };
  }
}
/** What the PC is and does. Its load is taken over ten quiet seconds first: PowerShell itself costs some. */
async function look(): Promise<Facts> {
  const before = clock();
  await Bun.sleep(10_000);
  const after = clock();
  const encoded = Buffer.from(FACTS, "utf16le").toString("base64");
  const child = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    stdout: "pipe",
    stderr: "ignore",
  });
  const said = await new Response(child.stdout).text();
  const loadPercent = Math.round((1000 * (after.busy - before.busy)) / (after.all - before.all)) / 10;
  const memory = Math.round(freemem() / 2 ** 20) + " of " + Math.round(totalmem() / 2 ** 20) + " MB free";
  return {
    at: new Date().toISOString(),
    loadPercent,
    memory,
    upHours: Math.round(uptime() / 360) / 10,
    ...factsIn(said),
  };
}

interface Outcome {
  readonly waitMs: number | null;
  readonly waits: readonly number[];
  readonly phrases: readonly string[];
  readonly previews: number;
  readonly dropped: number;
  readonly loadMs: number | null;
  readonly peakMb: number | null;
  readonly backend: string;
  readonly text: string;
  readonly fault: string | null;
  readonly wallMs: number;
  readonly otherLoadPercent: number | null;
  readonly longestStallMs: number;
}
async function dictate(root: string, name: string): Promise<Outcome> {
  const args = ["--model", join(root, "model", MODEL), "--vad", join(root, "model", DETECTOR), "--lang", "ko"];
  const [before, started] = [clock(), performance.now()];
  // How late a timer of this program comes: the whole PC stood still, or gave this program no turn.
  let [beat, stall] = [started, 0];
  const timer = setInterval(() => {
    const now = performance.now();
    stall = Math.max(stall, now - beat - 100);
    beat = now;
  }, 100);
  const child = Bun.spawn(
    [join(root, "helper", "speech-whisper.exe"), ...args, "--wav", join(root, "recordings", name)],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  );
  const [out, log, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearInterval(timer);
  const [wallMs, after] = [performance.now() - started, clock()];
  const own = Number(child.resourceUsage()?.cpuTime.total ?? Number.NaN) / 1000;
  const other = (100 * (after.busy - before.busy - own)) / (after.all - before.all);
  const events = out
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      try {
        return JSON.parse(line) as { kind?: string; text?: string; final?: boolean; code?: string };
      } catch {
        return { kind: "not JSON" };
      }
    });
  const last = events.at(-2);
  const ended = code === 0 && events[0]?.kind === "start" && events.at(-1)?.kind === "end";
  const numbers = (of: string): number[] =>
    [...log.matchAll(new RegExp(of + "=(\\d+)", "g"))].map((match) => Number(match[1]));
  const waits = numbers("text_after_speech_ms");
  const good = ended && last?.kind === "result" && last.final === true && waits.length > 0;
  return {
    waitMs: good ? (waits.at(-1) ?? null) : null,
    waits,
    phrases: [...log.matchAll(/phrase_ms=(\d+) decode_ms=(\d+)/g)].map(
      ([, long, took]) => (Number(long) / 1000).toFixed(1) + "s in " + took + "ms",
    ),
    previews: numbers("preview_ms").length,
    dropped: numbers("dropped_ms").length,
    loadMs: numbers("load_ms")[0] ?? null,
    peakMb: numbers("peak_mb")[0] ?? null,
    backend: /loaded CPU backend from (.*)/.exec(log)?.[1]?.trim().split(/[\\/]/).at(-1) ?? "not said",
    text: last?.text ?? "",
    fault: good
      ? null
      : "exit " +
        code +
        ", events " +
        events.map(({ kind }) => kind).join(" ") +
        ", waits " +
        waits.length +
        ", " +
        log.slice(-400).replaceAll(/\s+/g, " "),
    wallMs: Math.round(wallMs),
    otherLoadPercent: Number.isFinite(other) ? Math.round(other * 10) / 10 : null,
    longestStallMs: Math.round(Math.max(0, stall)),
  };
}

const middle = (values: readonly number[]): number =>
  values.toSorted((a, b) => a - b)[values.length >> 1] ?? Number.NaN;

async function measure(root: string, passes: number, into: string): Promise<number> {
  mkdirSync(into, { recursive: true });
  const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
  const lines = join(into, "gate-" + stamp + ".jsonl");
  const words = join(into, "gate-" + stamp + ".txt");
  const say = (text: string): void => {
    console.log(text);
    appendFileSync(words, text + "\n");
  };
  const keep = (kind: string, value: object): void => appendFileSync(lines, JSON.stringify({ kind, ...value }) + "\n");
  const { head, sums } = JSON.parse(readFileSync(join(root, "files.json"), "utf8")) as {
    head: string;
    sums: Record<string, string>;
  };
  const wrongFiles = Object.entries(sums).filter(
    ([name, sum]) => !existsSync(join(root, name)) || sha256(join(root, name)) !== sum,
  );
  if (wrongFiles.length > 0) throw new Error("not the files CI packed: " + wrongFiles.map(([name]) => name).join(", "));
  say("helper built in CI from " + head + "; all " + Object.keys(sums).length + " files are the ones CI packed");
  const before = await look();
  keep("before", before);
  say("BEFORE");
  for (const [name, value] of Object.entries(before)) say("  " + name + ": " + JSON.stringify(value));
  if (before.physicalCores !== 4)
    say("  THIS IS NOT THE GATE: it has " + before.physicalCores + " physical cores, not 4");
  const chosen = chosenFrom(join(root, "sentences.tsv"));
  if (chosen.length !== COUNT) throw new Error("the sentences give " + chosen.length + " recordings, not " + COUNT);
  const all: (Outcome & {
    readonly pass: number;
    readonly name: string;
    readonly wrong: number;
    readonly total: number;
  })[] = [];
  for (let pass = 1; pass <= passes; pass += 1)
    for (const { name, text } of chosen) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, as a person dictates: the times count
      const outcome = await dictate(root, name);
      const expected = characters(text);
      const row = {
        pass,
        name,
        ...outcome,
        wrong: distance(expected, characters(outcome.text)),
        total: expected.length,
      };
      all.push(row);
      keep("recording", row);
      const verdict = row.waitMs === null ? "NOT RUN" : row.waitMs <= LIMIT_MS ? "within" : "OVER 2 s";
      say(
        String(all.length).padStart(3) +
          "/" +
          passes * COUNT +
          " pass " +
          pass +
          " " +
          name +
          " | " +
          verdict +
          " | " +
          row.waitMs +
          " ms | " +
          row.wrong +
          "/" +
          row.total +
          " wrong | phrases " +
          row.phrases.join(", ") +
          " | " +
          row.previews +
          " drafts, " +
          row.dropped +
          " dropped | other load " +
          row.otherLoadPercent +
          "% | longest stall " +
          row.longestStallMs +
          " ms" +
          (row.fault === null ? "" : " | " + row.fault),
      );
    }
  const after = await look();
  keep("after", after);
  say("AFTER");
  for (const name of ["at", "loadPercent", "memory", "searchService", "searchIndexer", "busiest", "running"])
    say("  " + name + ": " + JSON.stringify(after[name]));
  say("CPU backend: " + [...new Set(all.map(({ backend }) => backend))].join(", "));
  const line = (title: string, rows: typeof all): void => {
    const ran = rows.flatMap(({ waitMs }) => (waitMs === null ? [] : [waitMs]));
    const within = ran.filter((ms) => ms <= LIMIT_MS).length;
    const share = rows.reduce((sum, { wrong }) => sum + wrong, 0) / rows.reduce((sum, { total }) => sum + total, 0);
    say(
      title +
        ": " +
        within +
        " of " +
        rows.length +
        " within 2 s, median " +
        middle(ran) +
        " ms, worst " +
        Math.max(...ran) +
        " ms, not run " +
        (rows.length - ran.length) +
        ", wrong characters " +
        (share * 100).toFixed(2) +
        "%",
    );
  };
  for (let pass = 1; pass <= passes; pass += 1)
    line(
      "pass " + pass,
      all.filter((row) => row.pass === pass),
    );
  line("ALL", all);
  const over = all.filter(({ waitMs }) => waitMs === null || waitMs > LIMIT_MS);
  for (const { pass, name, waitMs, phrases } of over)
    say("  missed: pass " + pass + " " + name + " " + waitMs + " ms, " + phrases.join(", "));
  say(
    over.length === 0 && passes === 5
      ? "MET: 120 of 120"
      : over.length === 0
        ? "all within, but not five passes"
        : "NOT MET",
  );
  return over.length === 0 ? 0 : 1;
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    pack: { type: "boolean" },
    passes: { type: "string", default: "5" },
    out: { type: "string", default: "results" },
    look: { type: "boolean" },
  },
});
if (values.pack === true) {
  const [helper = "", downloads = "", into = ""] = positionals.map((path) => resolve(path));
  pack(helper, downloads, into);
} else if (values.look === true) console.log(JSON.stringify(await look(), null, 1));
else
  try {
    // Compiled, the files lie beside the program.
    const root = existsSync(join(dirname(process.execPath), "files.json")) ? dirname(process.execPath) : process.cwd();
    process.exitCode = await measure(root, Number(values.passes), resolve(values.out));
  } catch (error) {
    console.error("the check could not run: " + String(error));
    process.exitCode = 2;
  }
