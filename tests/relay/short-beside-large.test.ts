import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Mesh, startMesh, TEARDOWN_MS } from "./support/mesh/mesh.ts";
import { scenario } from "./support/mesh/present.ts";

/** The line of the report: 3 MB take about 3 s, and nothing else is slow on it. */
const BYTES_PER_SECOND = 1_500_000;
const LARGE_BYTES = 3_000_000;
const SHORT_MS = 500;

/** Every line of it is another one, so a lost, doubled or misplaced piece shows. */
const LARGE_LINE = `seq -w 1 999999 | head -c ${LARGE_BYTES}`;
const large = (): string => {
  let text = "";
  for (let n = 1; text.length < LARGE_BYTES; n += 1) text += `${String(n).padStart(6, "0")}\n`;
  return text.slice(0, LARGE_BYTES);
};

let running: Mesh | undefined;
const mesh = (): Mesh => {
  if (running === undefined) throw new Error("setup failed");
  return running;
};

/** Runs a shell line on b through a's core, as `hc exec --on` does. */
async function onB(line: string) {
  const core = await mesh().core("a");
  const id = (await mesh().core("b")).hello.core.id;
  const machine = (await core.call("machine.list")).machines.find((each) => each.id === id);
  if (machine === undefined) throw new Error("a's core has no machine for b");
  return core.call("machine.exec", { on: machine.name, line });
}

scenario(
  "a short command beside a large transfer on one line (#5632)",
  ["join", "status", "bridge", "reconciler"],
  () => {
    beforeAll(async () => {
      running = await startMesh({ names: ["a", "b"] });
      await running.join("a", "b");
      await running.until("b runs a command for a", () =>
        onB("true").then(
          ({ code }) => code === 0,
          () => false,
        ),
      );
    }, 240_000);

    afterAll(async () => {
      await running?.dispose();
    }, TEARDOWN_MS);

    test("the short one is answered while the large one is under way, and the large one arrives whole", async () => {
      const line = mesh().host("a").tap?.pace(mesh().host("b").hostId, BYTES_PER_SECOND);
      if (line === undefined) throw new Error("a's line to b has no tap");
      let largeEnded = false;
      const transfer = onB(LARGE_LINE).finally(() => {
        largeEnded = true;
      });
      await line.carries(100_000);
      const started = performance.now();
      const short = await onB("true");
      const took = performance.now() - started;
      const wasUnderWay = !largeEnded;
      console.log(`#5632: the short command took ${Math.round(took)} ms`);
      const { code, stdout } = await transfer;
      expect([short.code, code]).toEqual([0, 0]);
      expect(Buffer.from(stdout, "base64").toString("latin1") === large(), "the large one arrived as it was sent").toBe(
        true,
      );
      expect(wasUnderWay, "the short one did not wait for the large one").toBe(true);
      expect(took).toBeLessThan(SHORT_MS);
    });
  },
);
