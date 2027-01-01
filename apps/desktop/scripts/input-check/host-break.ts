/**
 * Breaks the app's line to its own host from outside: the host stands still, and for "closed" the connections between the
 * two are ended by the system as well, so the app sees its connection close. "back" lets the host go on.
 */
import type { Page } from "@playwright/test";
import { dlopen } from "bun:ffi";
import { execFileSync } from "node:child_process";
import { WINDOWS } from "../perf/app-session.ts";

const ESTABLISHED = 5;
const DELETE_TCB = 12;
const ROW_BYTES = 24;
const SUSPEND_RESUME = 0x0800;

interface TcpRow {
  readonly state: number;
  readonly localPort: number;
  readonly remotePort: number;
  /** The row as SetTcpEntry takes it. */
  readonly entry: Uint8Array;
}

const open = () => ({
  kernel: dlopen("kernel32.dll", {
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "u64" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  }).symbols,
  nt: dlopen("ntdll.dll", {
    NtSuspendProcess: { args: ["u64"], returns: "i32" },
    NtResumeProcess: { args: ["u64"], returns: "i32" },
  }).symbols,
  ip: dlopen("iphlpapi.dll", {
    GetExtendedTcpTable: { args: ["ptr", "ptr", "i32", "u32", "i32", "u32"], returns: "u32" },
    SetTcpEntry: { args: ["ptr"], returns: "u32" },
  }).symbols,
});
let opened: ReturnType<typeof open> | undefined;
const windows = (): ReturnType<typeof open> => (opened ??= open());

/** The system's table of IPv4 connections with their processes. */
function tcpRows(): readonly TcpRow[] {
  const { ip } = windows();
  const size = new Uint32Array([1 << 20]);
  const table = new Uint8Array(1 << 20);
  const code = ip.GetExtendedTcpTable(table, size, 0, 2, 5, 0);
  if (code !== 0) throw new Error("GetExtendedTcpTable answered " + code);
  const view = new DataView(table.buffer);
  return Array.from({ length: view.getUint32(0, true) }, (_, n) => {
    const at = 4 + n * ROW_BYTES;
    return {
      state: view.getUint32(at, true),
      localPort: view.getUint16(at + 8, false),
      remotePort: view.getUint16(at + 16, false),
      entry: table.slice(at, at + 20),
    };
  });
}

/** Ends both ends of the connections to the port, the app's first; says what the system answered. */
function endOnWindows(port: number): string {
  const ends = tcpRows().filter(
    (row) => row.state === ESTABLISHED && (row.localPort === port || row.remotePort === port),
  );
  const ordered = ends.toSorted((a, z) => Number(a.localPort === port) - Number(z.localPort === port));
  const answers = ordered.map((row) => {
    new DataView(row.entry.buffer).setUint32(0, DELETE_TCB, true);
    return (row.localPort === port ? "host's end " : "app's end ") + windows().ip.SetTcpEntry(row.entry);
  });
  return "SetTcpEntry: " + (answers.join(", ") || "no connection found");
}

/** Linux, for a trial of this script in a network of its own: "ss -K" needs to be root there. */
function endOnLinux(port: number): string {
  const filter = "( sport = :" + port + " or dport = :" + port + " )";
  const ended = execFileSync("ss", ["-HtK", "state", "established", filter], { encoding: "utf8" });
  return "ss -K: " + ended.split("\n").filter(Boolean).length + " ends";
}

export interface HostBreak {
  readonly silent: () => void;
  /** Says how the system ended the connections. */
  readonly closed: () => string;
  readonly back: () => void;
}

/** `port`: where the page's connection to the host goes. */
export function hostBreak(pids: () => readonly number[], port: () => number): HostBreak {
  let resume: (() => void)[] = [];
  const stand = (): void => {
    const hosts = pids();
    if (hosts.length === 0) throw new Error("the app has no host of its own to stop");
    for (const pid of hosts) {
      if (!WINDOWS) {
        process.kill(pid, "SIGSTOP");
        resume.push(() => process.kill(pid, "SIGCONT"));
        continue;
      }
      const { kernel, nt } = windows();
      const handle = kernel.OpenProcess(SUSPEND_RESUME, 0, pid);
      if (handle === 0n) throw new Error("the host's process cannot be opened");
      const answer = nt.NtSuspendProcess(handle);
      if (answer !== 0) throw new Error("NtSuspendProcess answered " + answer);
      resume.push(() => {
        const resumed = nt.NtResumeProcess(handle);
        kernel.CloseHandle(handle);
        if (resumed !== 0) throw new Error("NtResumeProcess answered " + resumed);
      });
    }
  };
  return {
    silent: stand,
    closed: () => {
      const at = port();
      stand();
      return WINDOWS ? endOnWindows(at) : endOnLinux(at);
    },
    back: () => {
      const steps = resume;
      resume = [];
      for (const step of steps) step();
    },
  };
}

/** A page's connection to a host on this computer, in ms since the epoch; 0 while it has not happened. */
export interface Link {
  readonly port: number;
  readonly openedAt: number;
  readonly closedAt: number;
  readonly heardAt: number;
}

/** Writes down each connection of the page to a host on this computer; its address is never kept. */
export function watchLinks(page: Page): () => readonly Link[] {
  const links: { port: number; openedAt: number; closedAt: number; heardAt: number }[] = [];
  page.on("websocket", (socket) => {
    if (!/^ws:\/\/(?:127\.0\.0\.1|localhost|\[::1\])[:/]/.test(socket.url())) return;
    const link = { port: Number(new URL(socket.url()).port), openedAt: Date.now(), closedAt: 0, heardAt: 0 };
    links.push(link);
    socket.on("close", () => {
      link.closedAt = Date.now();
    });
    socket.on("framereceived", () => {
      if (link.heardAt === 0) link.heardAt = Date.now();
    });
  });
  return () => links;
}
