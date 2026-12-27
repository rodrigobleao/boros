import { FakeWorld } from "./fakes.ts";
import { runRequest } from "./runtime-contract.ts";
import { describeUnderWay } from "./under-way-contract.ts";

describeUnderWay("the world in memory", () => {
  const world = new FakeWorld();
  // A run that goes on until something ends it.
  world.onRun = () => new Promise(() => {});
  return {
    underWay: world,
    async start({ kind, ref }) {
      const workspace = { stream: ref.stream, path: `memory://${ref.stream}` };
      if (kind === "run") {
        // Nobody waits for the run: it is under way as soon as it was asked for, or it was refused.
        const running = world.start({ ...runRequest({ path: workspace.path }), run: ref, workspace });
        running.catch(() => undefined);
        await Promise.race([running, Promise.resolve()]);
        return;
      }
      // The gates of this world run at once: what goes on is what a boros that died left under way.
      await world.runRound({
        ref,
        workspace,
        repository: "/repositories/shop.git",
        gates: [],
        environment: {},
      });
      world.left.push({ kind, ref });
    },
    again: () => world,
  };
});
