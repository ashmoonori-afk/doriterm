// #3667: does a computer that dials another one again and again with the real "doriface-host connect" leave old connect processes behind?
// HOST: doriface-host, HC: herdr-core, MINUTES: how long it dials, AFTER: minutes looked at after the removal. Everything it starts is its own.
/* oxlint-disable no-await-in-loop */
import { dlopen, FFIType } from "bun:ffi";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const WINDOWS = process.platform === "win32";
const HOST = process.env["HOST"] ?? "",
  HC = process.env["HC"] ?? "";
const MINUTES = Number(process.env["MINUTES"] ?? "200"),
  AFTER = Number(process.env["AFTER"] ?? "10");
const [STILL, GOES] = [Number(process.env["STILL_S"] ?? "300"), Number(process.env["GOES_S"] ?? "60")];
const ROOT = mkdtempSync(join(process.env["LEAK_DIR"] ?? tmpdir(), "leak-"));
const say = (...what: unknown[]): void => console.log(new Date().toISOString().slice(11, 19), ...what);
const place = (name: string): { dir: string; env: NodeJS.ProcessEnv; session: string } => {
  const dir = join(ROOT, name);
  for (const each of ["", "state", "run", "home", "hoststate"])
    mkdirSync(join(dir, each), { recursive: true, mode: 0o700 });
  const session = "leak-" + name + "-" + process.pid;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HC_SESSION: session,
    HC_BIN: HC,
    DORIFACE_TELEMETRY_DISABLED: "1",
    DORIFACE_HC_AUTO_UPDATE: "0",
    DORIFACE_RELAY_TRAFFIC: "test",
    XDG_STATE_HOME: join(dir, "state"),
    ...(WINDOWS ? { LOCALAPPDATA: join(dir, "home") } : { XDG_RUNTIME_DIR: join(dir, "run"), HOME: join(dir, "home") }),
  };
  delete env["HC_SOCKET"];
  return { dir, env, session };
};
const [a, b] = [place("a"), place("b")];
const hc = (...args: string[]): string =>
  execFileSync(HC, args, { env: a.env, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
const freeze = (pid: number, still: boolean): void => {
  if (!WINDOWS) return void process.kill(pid, still ? "SIGSTOP" : "SIGCONT");
  const { symbols: kernel } = dlopen("kernel32.dll", {
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const { symbols: nt } = dlopen("ntdll.dll", {
    NtSuspendProcess: { args: [FFIType.ptr], returns: FFIType.i32 },
    NtResumeProcess: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
  const handle = kernel.OpenProcess(0x0800, 0, pid);
  const status = still ? nt.NtSuspendProcess(handle) : nt.NtResumeProcess(handle);
  if (status !== 0) throw new Error("cannot hold or let go " + pid);
  kernel.CloseHandle(handle);
};
interface One {
  pid: number;
  born: string;
  command: string;
  handles: number;
  commit: number;
}
const mark = join(a.dir, "hoststate");
/** Every process whose command line names a's state folder, and a's core: with handles and committed bytes. */
function look(): { connects: One[]; core: One[]; system: number } {
  let all: One[];
  let system = 0;
  if (WINDOWS) {
    const text = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "$p = @(Get-CimInstance Win32_Process -Filter \"Name='doriface-host.exe' or Name='herdr-core.exe'\" | ForEach-Object { @{ pid = $_.ProcessId; born = $_.CreationDate.ToString('o'); command = [string]$_.CommandLine; handles = $_.HandleCount; commit = [double]$_.PageFileUsage * 1024 } }); $m = Get-CimInstance Win32_OperatingSystem; @{ all = $p; system = ($m.TotalVirtualMemorySize - $m.FreeVirtualMemory) * 1024 } | ConvertTo-Json -Depth 4 -Compress",
      ],
      { timeout: 60_000, maxBuffer: 1 << 26 },
    ).toString();
    const read = JSON.parse(text) as { all: One[]; system: number };
    ({ all, system } = read);
  } else {
    all = readdirSync("/proc")
      .filter((d) => /^\d+$/.test(d))
      .flatMap((d) => {
        try {
          const command = readFileSync("/proc/" + d + "/cmdline", "utf8").replaceAll("\0", " ");
          if (!/doriface-host|herdr-core/.test(command)) return [];
          const stat =
            readFileSync("/proc/" + d + "/stat", "utf8")
              .split(") ")[1]
              ?.split(" ") ?? [];
          return [
            {
              pid: Number(d),
              born: stat[19] ?? "",
              command,
              handles: readdirSync("/proc/" + d + "/fd").length,
              commit: Number(/VmData:\s+(\d+)/.exec(readFileSync("/proc/" + d + "/status", "utf8"))?.[1] ?? 0) * 1024,
            },
          ];
        } catch {
          return [];
        }
      });
    system = Number(/Committed_AS:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))?.[1] ?? 0) * 1024;
  }
  return {
    connects: all.filter(
      (p) => / connect /.test(p.command) && p.command.includes(mark) && !/^\S*sh -c /.test(p.command),
    ),
    core: all.filter((p) => corePids.has(p.pid)),
    system,
  };
}
const corePids = new Set<number>();
const seen = new Map<string, number>();
const MB = 1024 * 1024;
let said = "";
const host = spawn(
  HOST,
  [
    "--listen",
    "127.0.0.1:0",
    "--hc",
    HC,
    "--session",
    b.session,
    "--state-dir",
    join(b.dir, "hoststate"),
    "--no-resume",
  ],
  { env: b.env, stdio: ["ignore", "ignore", "pipe"] },
);
host.stderr.on("data", (x: Buffer) => (said += x.toString()));
const until = async (what: string, ms: number, ok: () => boolean): Promise<void> => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end)
      throw new Error(what + " did not happen; b said: " + said.replace(/pair#\S+/g, "pair#x").slice(-500));
    await Bun.sleep(200);
  }
};
let still = false;
let code = 1;
try {
  await until("b on the relay", 90_000, () => said.includes("relay: connected"));
  const id = /host ([a-z0-9]+), fingerprint/.exec(said)?.[1] ?? "";
  let printed = "";
  const pair = spawn(HOST, ["pair", "--no-qr", "--wait-host", "60", "--state-dir", join(b.dir, "hoststate")], {
    env: b.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const s of [pair.stdout, pair.stderr]) s.on("data", (x: Buffer) => (printed += x.toString()));
  await until("a pairing link", 60_000, () => /doriface:\/\/pair#\S+\s/.test(printed));
  const link = /doriface:\/\/pair#\S+/.exec(printed)?.[0] ?? "";
  let first = "";
  const one = spawn(HOST, ["connect", link, "--state-dir", mark], { env: a.env, stdio: ["pipe", "ignore", "pipe"] });
  one.stderr.on("data", (x: Buffer) => (first += x.toString()));
  const devices = (): string =>
    execFileSync(HOST, ["devices", "list", "--state-dir", join(b.dir, "hoststate")], {
      env: b.env,
      timeout: 30_000,
    }).toString();
  await until("a paired with b", 60_000, () => !/no paired devices/i.test(devices())).catch((e: unknown) => {
    throw new Error(String(e) + " | connect said: " + first.replace(/pair#\S+/g, "pair#x").slice(-400));
  });
  // b knows a before a has written b down: a's own file decides, and the process ends by its input's end.
  await until("a wrote b down", 30_000, () =>
    readdirSync(mark).some((name) => name.endsWith(".json") && readFileSync(join(mark, name), "utf8").includes(id)),
  );
  await Bun.sleep(2_000);
  one.stdin.end();
  await Bun.sleep(2_000);
  one.kill();
  pair.kill();
  say("paired; b is", id === "" ? "?" : "known");
  hc(
    "server",
    "start",
  ); /** As in the report: the bare command, without quotes on Windows, so the paths here hold no blank. */
  const quote = (s: string): string => (WINDOWS ? s.replaceAll("/", "\\") : "'" + s + "'");
  const status = JSON.parse(hc("server", "status", "--json")) as { core?: { pid?: number }; pid?: number };
  const pid = status.pid ?? status.core?.pid;
  if (pid !== undefined) corePids.add(pid);
  say("a's core pid", pid ?? JSON.stringify(status).slice(0, 200));
  hc("machine", "add", "--name", "far", "--via", [quote(HOST), "connect", id, "--state-dir", quote(mark)].join(" "));
  const state = (): string => {
    try {
      return (
        /"far"[^}]*?"state":\s*"([^"]+)"|"state":\s*"([^"]+)"[^}]*?"far"/
          .exec(hc("machine", "ls", "--json"))
          ?.slice(1)
          .find(Boolean) ?? "?"
      );
    } catch {
      return "no answer";
    }
  };
  await until("far is connected", 90_000, () => state() === "connected");
  say("connected");
  const note = (when: string): One[] => {
    const { connects, core, system } = look();
    for (const c of connects) seen.set(c.pid + "@" + c.born, Date.now());
    const sum = (list: One[], of: (p: One) => number): number => list.reduce((n, p) => n + of(p), 0);
    say(
      "ROW " +
        JSON.stringify({
          when,
          still,
          state: state(),
          connects: connects.length,
          startedSeen: seen.size,
          coreHandles: sum(core, (p) => p.handles),
          connectHandles: sum(connects, (p) => p.handles),
          connectCommitMB: Math.round(sum(connects, (p) => p.commit) / MB),
          coreCommitMB: Math.round(sum(core, (p) => p.commit) / MB),
          systemCommitMB: Math.round(system / MB),
        }),
    );
    return connects;
  };
  note("before");
  const from = Date.now();
  let turn = from;
  while (Date.now() - from < MINUTES * 60_000) {
    if (host.exitCode !== null) throw new Error("b ended by itself");
    if (still ? Date.now() - turn >= STILL * 1_000 : Date.now() - turn >= GOES * 1_000) {
      still = !still;
      freeze(host.pid ?? 0, still);
      turn = Date.now();
    }
    const next = Date.now() + 30_000;
    note(((Date.now() - from) / 60_000).toFixed(1) + " min");
    while (Date.now() < next) {
      await Bun.sleep(5_000);
      for (const c of look().connects) seen.set(c.pid + "@" + c.born, Date.now());
    }
  }
  if (still) {
    freeze(host.pid ?? 0, false);
    still = false;
  }
  note("last");
  hc("machine", "rm", "far");
  say("removed");
  let left: One[] = [];
  for (let minute = 1; minute <= AFTER; minute += 1) {
    await Bun.sleep(60_000);
    left = note(minute + " min after the removal");
  }
  say("RESULT " + JSON.stringify({ minutes: MINUTES, startedSeen: seen.size, leftAfter: left.length }));
  code = 0;
} catch (error) {
  say("FAILED", String(error).slice(0, 900));
} finally {
  if (still) freeze(host.pid ?? 0, false);
  try {
    hc("server", "stop");
  } catch {}
  try {
    execFileSync(HC, ["server", "stop"], { env: b.env, timeout: 30_000 });
  } catch {}
  host.kill();
  await Bun.sleep(2_000);
  const rest = look().connects;
  for (const c of rest)
    try {
      process.kill(c.pid, "SIGKILL");
    } catch {}
  say("ended by the test itself:", rest.length);
  try {
    rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch (e) {
    say("folder left", String(e).slice(0, 120));
  }
}
process.exit(code);
