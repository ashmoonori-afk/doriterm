import type { Page } from "@playwright/test";
import { HOLD_MS } from "../src/terminal/held-input.ts";
import { expect } from "./fixtures.ts";
import type { HcSocket } from "./hc-socket.ts";

// These tests need a held key, not a measurement of the redial schedule. Advance the
// page clock only. The routed socket still has to close and the real host has to answer.
export async function holdKey(page: Page, socket: HcSocket): Promise<void> {
  await socket.drop(true);
  await page.clock.fastForward(10_500);
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting" })).toBeVisible({ timeout: 20_000 });
  await page.keyboard.type("x");
  await page.clock.fastForward(HOLD_MS);
  await expect(page.locator("[data-held-input]")).toBeVisible({ timeout: 20_000 });
}

export async function restoreLine(page: Page, socket: HcSocket): Promise<void> {
  const opened = socket.opened();
  socket.restore();
  // The next retry can be up to ten seconds away.
  await page.clock.fastForward(10_000);
  await expect.poll(socket.opened, { timeout: 20_000 }).toBeGreaterThan(opened);
  await expect(page.getByRole("status").filter({ hasText: "Reconnecting" })).toHaveCount(0, { timeout: 20_000 });
}
