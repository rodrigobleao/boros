import { MemoryStore } from "./memory-store.ts";
import { describeWorkStore } from "./store-contract.ts";

// A store in memory has no process that starts again: it is the same store for as long as it is held.
describeWorkStore(
  "the store in memory",
  () => new MemoryStore(),
  (store) => store,
);
