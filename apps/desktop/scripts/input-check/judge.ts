/** What became of a command: by the file it writes, and by what the shell says on the screen (#5328). */
import { existsSync, readFileSync } from "node:fs";

export const text = (file: string): string =>
  existsSync(file)
    ? readFileSync(file)
        .toString("latin1")
        .replaceAll("\0", "")
        .replace(/^[^ -~]+/, "")
    : "";

/** How often the shell says that it knows no such command: what a cut command brings, also one that wrote no file. */
export const unknownCommands = (screen: string): number =>
  [...screen.replaceAll(/\s/g, "").matchAll(/isnotrecognizedas|commandnotfound|Nosuchfileordirectory/g)].length;

export type Verdict =
  | "right"
  | "right, and told"
  | "JOINED"
  | "CUT OFF"
  | "WRONG OUTPUT"
  | "refused and told"
  | "NOTHING RAN, NOTHING SAID";

/** "complaints": unknown commands the shell named since this one was typed. "told": a notice stands. */
export function judge(file: string, wanted: string, complaints: number, told: boolean): Verdict {
  const got = text(file).trim().split(/\r?\n/).filter(Boolean);
  if (got.some((line) => /HALF|echo/.test(line))) return "JOINED";
  if (complaints > 0 || (existsSync(file) && got.length === 0)) return "CUT OFF";
  if (got.length === 1 && got[0]?.trim() === wanted) return told ? "right, and told" : "right";
  if (got.length > 0) return "WRONG OUTPUT";
  return told ? "refused and told" : "NOTHING RAN, NOTHING SAID";
}
