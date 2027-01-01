/** What is done to a terminal's line while a person types, pastes or sends a file, and what became of the input. */
import type { Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";

/** The way to break this place's connection, and to bring it back. */
export interface Fault {
  readonly away: () => void;
  readonly back: () => void;
  /** Ends the connection in the middle of what is being sent. */
  readonly cutMidway: (how?: Midway) => Promise<void>;
  /** Ends it once `landed` holds. */
  readonly cutLanded?: (how: { readonly rate?: number | undefined; readonly landed: () => boolean }) => Promise<void>;
  /** Stops the whole network in the middle of what is being sent; `back` lets it go on with nothing lost. */
  readonly stopMidway?: (how: Midway) => Promise<void>;
  /** Connections to the relay so far. */
  readonly dials?: () => number;
  readonly atCut?: () => string;
  readonly dark?: () => void;
  /** Holds every byte both ways, on the same connections, until `back`. */
  readonly pause?: () => void;
  readonly cutNext?: (chunk: number, ms: number, told: (what: string) => void) => void;
  readonly lostOut?: () => readonly string[];
  /** This run's own core: how many terminals it has, and its end by force. */
  readonly core?: {
    readonly read: () => string[];
    readonly terminals: () => string;
    readonly kill: () => void;
    readonly replace?: () => Promise<void>;
  };
  /** This run's own host: ended by force, and started again on the same state. */
  readonly host?: { readonly kill: () => void; readonly again: () => Promise<void> };
  /** Bytes let out to the relay since the line was slowed. */
  readonly passed?: () => number;
  readonly onDial?: (heard: () => void) => void;
  readonly silence?: () => void;
}

export interface Midway {
  readonly rate?: number | undefined;
  readonly midway?: number;
  /** False: it only falls silent; new connections work. */
  readonly closes?: boolean;
}

export interface Place {
  readonly page: Page;
  /** The file the terminal's recorder writes. */
  readonly file: string;
  readonly fault: Fault;
  readonly say: (line: string) => void;
}

export interface Outcome {
  readonly ok: boolean;
  readonly arrived: string;
  readonly notices: readonly string[];
  readonly note?: string;
}

/** Enough that some has arrived, far from the end. */

export const until = async (what: string, ms: number, holds: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + ms;
  // oxlint-disable-next-line no-await-in-loop -- the condition is asked again until it holds
  while (!(await holds())) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen in ${ms / 1000} s`);
    // oxlint-disable-next-line no-await-in-loop -- as above
    await Bun.sleep(25);
  }
};
export const came = (what: string, ms: number, holds: () => boolean | Promise<boolean>): Promise<boolean> =>
  until(what, ms, holds).then(
    () => true,
    () => false,
  );

/** The terminal's line ends are its own (a carriage return for Enter); a paste is compared by its text. */
export const received = (file: string): string =>
  existsSync(file) ? readFileSync(file, "latin1").replaceAll(/\r\n?/g, "\n") : "";
export const terminalOf = (page: Page) => page.locator("[data-terminal]:visible").first();

export async function type(page: Page, text: string, delay = 25): Promise<void> {
  await terminalOf(page).getByRole("textbox").focus({ timeout: 5_000 });
  await page.keyboard.type(text, { delay });
}
