import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runMutationTool } from "./mutation-tool.ts";
import { addingAll, makeBare, namesTest, PRICE, PRICE_TEST } from "./shop.ts";

export const SPLIT_BY_HASH = "Split of the wrong changes: hash\n";

export function makeSmallChange(top: string, code: string): string[] {
  const inside = mkdtempSync(join(top, "small-"));
  const root = join(inside, "project");
  makeBare(root, { [PRICE]: code, [PRICE_TEST]: namesTest(1) });
  const patch = join(inside, "change.patch");
  writeFileSync(patch, addingAll(PRICE, code));
  return ["--root", root, "--patch", patch, "--copies", "1"];
}

export function runShardWithAndWithoutParts(change: readonly string[], shard: string, parts: string) {
  const without = runMutationTool([...change, "--shard", shard]);
  const prepared = runMutationTool([...change, "--shard", shard, "--prepared", parts]);
  return { without, prepared };
}
