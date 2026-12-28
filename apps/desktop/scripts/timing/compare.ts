// Throwaway, never merged: the same recording through several builds, each forced to one CPU library, in turns, on one PC.
//   bun compare.ts <dir with one folder per build> <package dir> <repeats> [seconds]
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
const [builds = "", pack = "", repeats = "3", most = "2400"] = process.argv.slice(2);
const WAV = "7143516771877671496.wav";
console.log("processor: " + cpus()[0]?.model.trim() + ", " + cpus().length + " logical cores");
interface Row { readonly key: string; readonly wait: number; readonly decode: number; readonly encode: number; readonly text: string; readonly loaded: string }
const rows: Row[] = [];
async function once(dir: string, extra: readonly string[]): Promise<Omit<Row, "key"> | string> {
  const child = Bun.spawn([join(dir, "speech-whisper.exe"), "--model", join(pack, "model", "ggml-small-q8_0.bin"), "--vad", join(pack, "model", "ggml-silero-v5.1.2.bin"), "--lang", "ko", "--wav", join(pack, "recordings", WAV), ...extra], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const [out, log] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const wait = Number([...log.matchAll(/text_after_speech_ms=(\d+)/g)].at(-1)?.[1] ?? Number.NaN);
  if (Number.isNaN(wait)) return out.trim().split(/\r?\n/).join(" ").slice(0, 160);
  const before = log.slice(0, log.lastIndexOf("phrase_ms="));
  const last = out.trim().split(/\r?\n/).map((line) => JSON.parse(line) as { text?: string }).findLast((event) => event.text !== undefined);
  return { wait, decode: Number(/decode_ms=(\d+)/.exec(log.slice(log.lastIndexOf("phrase_ms=")))?.[1]), encode: Number([...before.matchAll(/encode=(\d+)/g)].at(-1)?.[1]), text: last?.text ?? "", loaded: /ggml-cpu-[a-z0-9._]+/.exec(log)?.[0] ?? "?" };
}
const names = readdirSync(builds);
const libraries = [...new Set(names.flatMap((name) => readdirSync(join(builds, name)).filter((file) => file.startsWith("ggml-cpu-"))))];
const wanted = process.env["LIBRARIES"]?.split(" ") ?? ["haswell", "alderlake", "cascadelake", "icelake", "zen4", "sapphirerapids"];
const cases: { key: string; dir: string; extra: string[] }[] = [];
for (const library of libraries.filter((file) => wanted.some((name) => file.includes(name))))
  for (const name of names) {
    if (!existsSync(join(builds, name, library))) continue;
    const dir = join(builds, "..", "one", name + "." + library);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const file of readdirSync(join(builds, name))) if (!file.startsWith("ggml-cpu-") || file === library) cpSync(join(builds, name, file), join(dir, file));
    for (const threads of (process.env["THREADS"] ?? "").split(" ")) cases.push({ key: library.replace(/ggml-cpu-|\.dll/g, "").padEnd(15) + " " + name.padEnd(12) + (threads === "" ? "" : " t" + threads), dir, extra: threads === "" ? [] : ["--threads", threads] });
  }
const until = performance.now() + Number(most) * 1000;
const out = new Set<string>();
for (let turn = 0; turn < Number(repeats); turn += 1)
  for (const { key, dir, extra } of cases) {
    if (out.has(key) || performance.now() > until) continue;
    // oxlint-disable-next-line no-await-in-loop -- one at a time: the times count
    const row = await once(dir, extra);
    if (typeof row === "string") { out.add(key); console.log(key + " | NOT ON THIS PROCESSOR: " + row); continue; }
    rows.push({ key, ...row });
  }
const middle = (values: readonly number[]): number => values.toSorted((a, b) => a - b)[values.length >> 1] ?? Number.NaN;
for (const { key } of cases) {
  const of = rows.filter((row) => row.key === key);
  if (of.length > 0) console.log(key + " | loaded " + of[0]?.loaded + " | wait " + of.map(({ wait }) => wait).join(" ") + " | median wait " + middle(of.map(({ wait }) => wait)) + ", encoder " + middle(of.map(({ encode }) => encode)) + ", rest " + middle(of.map(({ decode, encode }) => decode - encode)));
}
const texts = Map.groupBy(rows, ({ text }) => text);
console.log(texts.size + " different texts");
for (const [text, of] of texts) console.log("  " + text + "  <- " + [...new Set(of.map(({ key }) => key.replaceAll(/ +/g, " ")))].join("; "));
