import { MemoryStore } from "./memory-store.ts";
import { describeWorkStore } from "./store-contract.ts";

describeWorkStore("the store in memory", () => new MemoryStore());
