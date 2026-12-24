import { describeLeftovers } from "./leftovers-contract.ts";
import { MemoryLeftovers } from "./memory-leftovers.ts";
import { FakeWorld } from "./world.ts";

describeLeftovers("the leftovers in memory", () => {
  const leftovers = new MemoryLeftovers();
  return {
    leftovers,
    underWay: new FakeWorld(),
    leave: async (stream) => {
      leftovers.left.add(stream);
    },
    holds: async (stream) => leftovers.left.has(stream) || leftovers.aside.has(stream),
    cutShort: async (stream, afterDays) => {
      leftovers.removals.set(stream, afterDays);
      leftovers.left.delete(stream);
      leftovers.aside.add(stream);
    },
    again: () => leftovers,
  };
});
