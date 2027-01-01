// Whether a machine has room for new work: load below 1 per core, memory at least 20% free and
// disk at least 50 GB free. A value that could not be read never counts as room.
import type { HostStats } from "./host-stats.ts";

export type RoomLimits = {
  readonly loadPerCore: number;
  readonly memoryFreePct: number;
  readonly diskFreeGb: number;
};

export const ROOM_LIMITS: RoomLimits = {
  loadPerCore: 1,
  memoryFreePct: 20,
  diskFreeGb: 50,
};

export type RoomNumbers = {
  readonly machine: string;
  readonly loadPerCore: number;
  readonly memoryFreePct: number;
  readonly diskFreeGb: number;
};

export type ProposeOptions = {
  /** The machine meant for the work; this machine when left out. */
  readonly on?: string;
};

export type MachineProposal = {
  readonly on: string;
  /** `room` here, `full` here (maybe with a proposal), or `unknown` when here could not be read. */
  readonly verdict: "room" | "full" | "unknown";
  /** Why `on` is full or could not be read; empty when it has room. */
  readonly reasons: readonly string[];
  /** One connected other machine with room, most free memory first; only when `on` is full. */
  readonly proposal?: RoomNumbers;
};

export type RoomCheck = {
  readonly full: boolean;
  readonly reasons: readonly string[];
  readonly numbers: RoomNumbers;
};

const oneDecimal = (value: number): number => Math.round(value * 10) / 10;
const shown = (value: number): string => String(oneDecimal(value));

export const roomCheck = (
  machine: string,
  stats: HostStats,
  limits: RoomLimits = ROOM_LIMITS,
): RoomCheck => {
  const reasons: string[] = [];
  const load = stats.loadPerCore;
  const loadRead = Number.isFinite(load) && load >= 0;
  if (!loadRead) reasons.push("load could not be read");
  else if (load >= limits.loadPerCore)
    reasons.push(`load ${load.toFixed(1)} per core >= ${limits.loadPerCore}`);

  const total = stats.memory.totalBytes;
  const available = stats.memory.availableBytes;
  const memoryRead = total > 0 && Number.isFinite(available) && available >= 0;
  const memoryFreePct = memoryRead ? (available * 100) / total : 0;
  if (!memoryRead) reasons.push("memory could not be read");
  else if (memoryFreePct < limits.memoryFreePct)
    reasons.push(`memory ${shown(memoryFreePct)}% free < ${limits.memoryFreePct}%`);

  const diskFreeGb = stats.disk.availableBytes / 1024 ** 3;
  const diskRead = Number.isFinite(stats.disk.availableBytes) && diskFreeGb >= 0;
  if (!diskRead) reasons.push("disk could not be read");
  else if (diskFreeGb < limits.diskFreeGb)
    reasons.push(`disk ${shown(diskFreeGb)} GB free < ${limits.diskFreeGb} GB`);

  return {
    full: reasons.length > 0,
    reasons,
    numbers: {
      machine,
      loadPerCore: load,
      memoryFreePct: oneDecimal(memoryFreePct),
      diskFreeGb: oneDecimal(diskFreeGb),
    },
  };
};
